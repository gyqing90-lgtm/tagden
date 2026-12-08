'use strict';
/**
 * local-taxo.js — 本地物种名录（学名 → 界/门/纲/目/科/属 + 各阶元中文名）
 *
 * 为什么要有它：归档和统计都要把照片按分类层级分文件夹，旧做法是拿学名去
 * iNaturalist / GBIF 查。图上万张时这一步又慢又要联网，断网就全掉进「未分类」。
 * 用户手上有 Chinese-Latin（OneDrive 里那份 backbone 数据库，774 万行，
 * 每行自带 kingdom…genus 与中文名），本机读它比联网快几百倍，而且完全离线。
 *
 * 取数：
 *   backbone_中文.sqlite 的 taxon 表（canonicalName 有索引）：
 *     · 学名 → 一行 kingdom/phylum/class/order/family/genus
 *     · 每个阶元名再去同一张表里按 (canonicalName, taxonRank) 取中文名
 *       「凤蝶科 / 鳞翅目 / 昆虫纲 …」都是现成的，不用联网补
 *   node:sqlite 是 Node 22 内置模块，不引第三方依赖，单文件 exe 照样能用。
 *
 * 找不到数据库、没有 node:sqlite、文件损坏 —— 一律静默降级（ok:false），
 * 调用方继续走原来的联网路径，绝不让归档/统计因为本地名录崩掉。
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const RANKS = ['kingdom', 'phylum', 'class', 'order', 'family', 'genus'];
/** 数据库的候选文件名（用户那套目录里叫 backbone_中文.sqlite） */
const DB_NAMES = ['backbone_中文.sqlite', 'backbone.sqlite', 'backbone_cn.sqlite'];
/** 阶元中文名的进程内记忆（阶元总量远小于物种数，几万条足够） */
const MAX_RANK_CN = 60000;
/** 物种解析结果缓存（一次统计/归档里同一学名只查一次） */
const MAX_MEMO = 200000;

let db = null;
let dbFile = '';
let error = '';
let cfgDir = '';
let stmts = null;
let opened = false;
/** 名录是不是 OneDrive 的「仅在线」占位文件（打开会触发整包下载，几十分钟起步） */
let cloudOnly = false;
let cloudCheckedAt = 0;
const rankCn = new Map();
const memo = new Map();

/* ---------------- 找数据库 ---------------- */

/** 常见的 Chinese-Latin 位置：OneDrive 个人/工作账号、家目录、Windows 的 OneDrive */
function guessDirs() {
  const home = os.homedir();
  const out = [];
  const clouds = path.join(home, 'Library', 'CloudStorage');
  try {
    for (const name of fs.readdirSync(clouds)) {
      if (!/^OneDrive/i.test(name)) continue;
      out.push(path.join(clouds, name, 'Chinese-Latin'));
    }
  } catch {}
  out.push(path.join(home, 'Chinese-Latin'));
  out.push(path.join(home, 'OneDrive', 'Chinese-Latin'));
  const up = process.env.USERPROFILE || process.env.HOME || home;
  out.push(path.join(up, 'OneDrive', 'Chinese-Latin'));
  try {
    for (const name of fs.readdirSync(up)) {
      if (/^OneDrive/i.test(name)) out.push(path.join(up, name, 'Chinese-Latin'));
    }
  } catch {}
  return out;
}

function dbIn(dir) {
  if (!dir) return '';
  try {
    const st = fs.statSync(dir);
    if (st.isFile()) return dir;
    if (!st.isDirectory()) return '';
  } catch {
    return '';
  }
  for (const name of DB_NAMES) {
    const p = path.join(dir, name);
    try {
      if (fs.statSync(p).isFile()) return p;
    } catch {}
  }
  return '';
}

function findDb() {
  const explicit = String(process.env.TAGDEN_LOCAL_TAXO || '').trim();
  for (const d of [cfgDir, explicit]) {
    const p = dbIn(d);
    if (p) return p;
  }
  for (const d of guessDirs()) {
    const p = dbIn(d);
    if (p) return p;
  }
  return '';
}

/* ---------------- 打开 ---------------- */

function close() {
  try {
    if (db) db.close();
  } catch {}
  db = null;
  stmts = null;
  opened = false;
  dbFile = '';
  error = '';
  cloudOnly = false;
  cloudCheckedAt = 0;
  rankCn.clear();
  memo.clear();
}

/**
 * 这个文件是不是 OneDrive / 网盘的「仅在线」占位文件。
 *
 * 为什么必须查：名录 2.4 GB，OneDrive 默认「按需下载」时它只是个占位符，
 * 属性里带 OFFLINE + RECALL_ON_DATA_ACCESS。此时 `new DatabaseSync(file)` 会
 * 卡在整包下载上 —— 几十分钟、没有任何提示，用户看到的就是「归档一直不动」。
 * 与其闷头等，不如快速判定、先用联网跑完，并告诉用户怎么把它变成本地文件。
 *
 * 只在 Windows 上探测（attrib 输出的属性字母里 O=Offline）；其他平台一律 false。
 * 探测失败按「不是占位」处理 —— 宁可慢，也不能误判成不能用。
 */
function isCloudOnly(file) {
  if (process.platform !== 'win32' || !file) return false;
  try {
    const out = require('node:child_process').execFileSync('attrib', [file], {
      encoding: 'utf8',
      timeout: 4000,
      windowsHide: true,
    });
    const line = String(out || '').split(/\r?\n/).find((l) => l.trim());
    if (!line) return false;
    // 输出形如「A    R      C:\path\file」：属性字母都在盘符之前
    const at = line.search(/[A-Za-z]:[\\/]/);
    const flags = at > 0 ? line.slice(0, at) : line;
    return flags.includes('O');
  } catch {
    return false;
  }
}

function open() {
  opened = true;
  dbFile = findDb();
  if (!dbFile) {
    error = '没找到 backbone 数据库（可指定 Chinese-Latin 文件夹）';
    return;
  }
  let DatabaseSync;
  try {
    ({ DatabaseSync } = require('node:sqlite'));
  } catch {
    error = '当前 Node 不支持 node:sqlite（需要 22+）';
    return;
  }
  try {
    const st = fs.statSync(dbFile);
    if (!st.size) {
      error = '数据库是空的（可能在 OneDrive 上还没下载到本地）';
      return;
    }
    cloudCheckedAt = Date.now();
    if (isCloudOnly(dbFile)) {
      cloudOnly = true;
      error = '名录库还是 OneDrive 云端文件（未下载到本机），打开它要等整包下载；这次先用联网查分类。'
        + ' 想恢复离线秒查：右键 backbone_中文.sqlite →「始终保留在此设备上」，等它下载完重启本程序即可。';
      return;
    }
    db = new DatabaseSync(dbFile, { readOnly: true });
    stmts = {
      byName: db.prepare(
        'SELECT canonicalName, taxonRank, kingdom, phylum, class, "order", family, genus, 中文名'
          + ' FROM taxon WHERE canonicalName = ? LIMIT 40',
      ),
      byCn: db.prepare(
        'SELECT canonicalName, taxonRank, kingdom, phylum, class, "order", family, genus, 中文名'
          + " FROM taxon WHERE 中文名 = ? AND taxonRank IN ('species','subspecies','variety','form','genus','family','order','class','phylum','kingdom') LIMIT 60",
      ),
      rankCn: db.prepare('SELECT 中文名 FROM taxon WHERE canonicalName = ? AND taxonRank = ? LIMIT 1'),
    };
    error = '';
  } catch (err) {
    db = null;
    stmts = null;
    error = '打不开数据库：' + (err && err.message ? err.message : err);
  }
}

/**
 * 初始化。opts.dir 是用户在界面上指定的 Chinese-Latin 文件夹（可为空 = 自动找）。
 * 换目录会关掉旧的再开。
 *
 * 注意：这里**不主动打开数据库**。OneDrive 上的 2.6 GB 文件有可能还是「仅云端」，
 * 一打开就会触发整包下载 —— 等真正要解析分类（或界面查状态）时再开。
 */
function init(opts = {}) {
  const dir = String((opts && opts.dir) || '').trim();
  if (dir !== cfgDir) {
    cfgDir = dir;
    close();
  }
  return { ok: Boolean(db), dir: cfgDir, dbFile, error, size: 0 };
}

function status() {
  if (!opened) open();
  return {
    ok: Boolean(db),
    cloudOnly,
    dir: cfgDir,
    dbFile,
    error,
    size: (() => {
      try {
        return fs.statSync(dbFile).size;
      } catch {
        return 0;
      }
    })(),
  };
}

/* ---------------- 名字归一 ---------------- */

/** 首字母大写、其余小写（名录里 canonicalName 就是这么存的） */
function capWord(w) {
  const s = String(w || '');
  if (!s) return '';
  return s[0].toUpperCase() + s.slice(1).toLowerCase();
}

/**
 * 学名 → 依次尝试的写法：原名、二名法、属名。
 * 图上写的是「Papilio bianor Cramer, 1777」「Papilio (Achillides) bianor」这类，
 * 名录里只存「Papilio bianor」，所以要削成二名法再查。
 */
function nameVariants(latin) {
  const out = [];
  const raw = String(latin || '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[,_;].*$/, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!raw) return out;
  const words = raw.split(' ').filter((w) => /^[A-Za-z][A-Za-z-]*$/.test(w));
  if (!words.length) return out;
  const full = capWord(words[0]) + (words[1] ? ' ' + words[1].toLowerCase() : '');
  if (full) out.push(full);
  if (words.length >= 3) out.push(capWord(words[0]) + ' ' + words[1].toLowerCase());
  if (words[0]) out.push(capWord(words[0]));
  return [...new Set(out)];
}

/* ---------------- 行 → ranks ---------------- */

function cnOfRank(rank, latin) {
  const key = `${rank}:${String(latin).toLowerCase()}`;
  if (rankCn.has(key)) return rankCn.get(key);
  let cn = '';
  try {
    const row = stmts.rankCn.get(latin, rank);
    if (row && row['中文名']) cn = String(row['中文名']).trim();
  } catch {}
  if (rankCn.size < MAX_RANK_CN) rankCn.set(key, cn);
  return cn;
}

/** 从候选行里挑信息最全的一行（优先种级、阶元齐全） */
function pickRow(rows) {
  let best = null;
  let bestScore = -1;
  for (const r of rows || []) {
    let score = 0;
    for (const k of RANKS) if (r && r[k]) score += 1;
    if (r && r['中文名']) score += 2;
    const rank = String((r && r.taxonRank) || '').toLowerCase();
    if (rank === 'species' || rank === 'subspecies' || rank === 'variety' || rank === 'form') score += 2;
    else if (rank === 'genus') score += 1;
    if (score > bestScore) {
      best = r;
      bestScore = score;
    }
  }
  return best;
}

function ranksOf(row) {
  if (!row) return null;
  const ranks = {};
  for (const r of RANKS) {
    const latin = String(row[r] || '').trim();
    if (!latin) continue;
    ranks[r] = { latin, cn: cnOfRank(r, latin) };
  }
  // 只到「目」也算有用：只鉴定到目/科的图，就归进目/科文件夹
  if (!ranks.genus && !ranks.family && !ranks.order) return null;
  return ranks;
}

/* ---------------- 对外：解析 ---------------- */

function byLatin(latin) {
  for (const name of nameVariants(latin)) {
    let rows = [];
    try {
      rows = stmts.byName.all(name);
    } catch {
      rows = [];
    }
    const ranks = ranksOf(pickRow(rows));
    if (ranks) return ranks;
  }
  return null;
}

/**
 * 只有中文名时：名录里同一个中文名可能挂多个属（重名），
 * 只有当所有候选都落在同一个「最细可用阶元」里才认，否则宁可不认交给联网。
 * 只到目/科的行没有属，这时按科、再按目判断 —— 否则「半翅目」这种高阶名永远查不到。
 */
function byCn(cn) {
  const want = String(cn || '').trim();
  if (!want) return null;
  let rows = [];
  try {
    rows = stmts.byCn.all(want);
  } catch {
    return null;
  }
  if (!rows.length) return null;
  const keyOf = (r) => {
    for (const k of ['genus', 'family', 'order']) {
      const v = r && r[k];
      if (v) return `${k}:${String(v).toLowerCase()}`;
    }
    return '';
  };
  const keys = new Set(rows.map(keyOf));
  if (keys.size !== 1) return null;
  const only = [...keys][0];
  if (!only) return null;
  return ranksOf(pickRow(rows.filter((r) => keyOf(r) === only)));
}

/**
 * 解析一个名字。latin 优先，没有学名才用中文名。
 * 命中返回 { kingdom:{latin,cn}, …, genus:{latin,cn} }；没命中返回 null。
 * 永远不会抛错。
 */
function resolve(latin, cn) {
  if (!opened) open();
  // 上次判定是「云端占位」→ 每 5 分钟再看一眼：用户可能中途点了「始终保留在此设备上」，
  // 一旦文件落到本地，这次归档就能立刻用上离线名录，不用重启程序。
  if (!db && cloudOnly && Date.now() - cloudCheckedAt > 5 * 60 * 1000) {
    close();
    open();
  }
  if (!db || !stmts) return null;
  const l = String(latin || '').trim();
  const c = String(cn || '').trim();
  if (!l && !c) return null;
  const key = l ? `l:${l.toLowerCase()}` : `c:${c}`;
  if (memo.has(key)) return memo.get(key);
  let out = null;
  try {
    out = l ? byLatin(l) : byCn(c);
    // 只有中文名命中、或者学名没命中时，再拿中文名兜一次（名录中文名覆盖 137 万条）
    if (!out && c) out = byCn(c);
  } catch {
    out = null;
  }
  if (memo.size < MAX_MEMO) memo.set(key, out);
  return out;
}

module.exports = {
  init,
  status,
  // 只找位置、不开库：诊断包要报「名录装在哪、多大」，但不能因此把 OneDrive 上
  // 「仅云端」的 2.6 GB 拉下来，所以给一个不 open 的入口
  locate: () => {
    const file = findDb();
    return { dbFile: file, dir: file ? path.dirname(file) : '' };
  },
  resolve,
  close,
  // 纯函数，导出只为回归测试
  nameVariants,
  RANKS,
};
