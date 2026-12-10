'use strict';
/**
 * 「先本地名录、再联网」的回归测试。
 *
 * 为什么值得单独锁住：归档几万张照片时，这一步决定了要等十几秒还是几十分钟。
 * 之前有个隐蔽 bug —— resolve() 把名字塞进队列时只带了学名、丢掉了中文名，
 * 于是只有中文名的标签（验收照片里很常见）永远查不到本地名录，全部被打去 iNat 排队。
 *
 * 这里用一份合成的 backbone 小库，不碰用户那份 2.4 GB 的真名录：
 * 跑得快，也不受 OneDrive 是否已下载影响。
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function hasSqlite() {
  try {
    require('node:sqlite');
    return true;
  } catch {
    return false;
  }
}

function makeDb(dir) {
  const { DatabaseSync } = require('node:sqlite');
  const file = path.join(dir, 'backbone_中文.sqlite');
  const db = new DatabaseSync(file);
  db.exec(
    'CREATE TABLE taxon (canonicalName TEXT, taxonRank TEXT, kingdom TEXT, phylum TEXT, class TEXT,'
      + ' "order" TEXT, family TEXT, genus TEXT, 中文名 TEXT)'
  );
  const ins = db.prepare('INSERT INTO taxon VALUES (?,?,?,?,?,?,?,?,?)');
  ins.run('Hemiptera', 'order', 'Animalia', 'Arthropoda', 'Insecta', 'Hemiptera', null, null, '半翅目');
  ins.run('Pentatomidae', 'family', 'Animalia', 'Arthropoda', 'Insecta', 'Hemiptera', 'Pentatomidae', null, '蝽科');
  ins.run('Nezara viridula', 'species', 'Animalia', 'Arthropoda', 'Insecta', 'Hemiptera', 'Pentatomidae', 'Nezara', '稻绿蝽');
  db.close();
  return file;
}

test('本地名录优先：学名与中文名都命中时完全不走网络', { skip: !hasSqlite() && '当前 Node 没有 node:sqlite' }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tagden-taxo-'));
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tagden-cache-'));
  const LOCAL = require('../lib/local-taxo');
  const TAXO = require('../lib/taxonomy');
  try {
    const dbFile = makeDb(tmp);
    LOCAL.init({ dir: dbFile });
    TAXO.init(cacheDir);

    const progress = [];
    const m = await TAXO.resolve(
      [
        { latin: 'Nezara viridula', cn: '稻绿蝽' },
        { latin: '', cn: '半翅目' },
        { latin: '', cn: '蝽科' },
      ],
      { onProgress: (p) => progress.push(p) }
    );

    assert.strictEqual(m.size, 3);
    assert.strictEqual(m.stats.local, 3, '三个名字都应该由本地名录解析');
    assert.strictEqual(m.stats.net, 0, '不该有任何联网查询');
    for (const rec of m.values()) {
      assert.strictEqual(rec.ok, true);
      assert.strictEqual(rec.src, 'local');
    }
    // 只到目的名字也要能停到目这一级
    assert.strictEqual(m.get('cn:半翅目').ranks.order.latin, 'Hemiptera');
    assert.strictEqual(m.get('cn:半翅目').ranks.family, undefined);
    assert.strictEqual(m.get('cn:蝽科').ranks.family.latin, 'Pentatomidae');

    const phases = progress.map((p) => p.phase).filter(Boolean);
    assert.ok(phases.includes('本地名录查分类'), '要报出「本地名录查分类」这一段进度');
    assert.ok(
      progress.some((p) => typeof p.total === 'number' && p.total > 0 && p.done === p.total),
      '进度要能走到 total 满格，进度条才不会卡在 0'
    );
  } finally {
    LOCAL.close();
    try {
      fs.rmSync(cacheDir, { recursive: true, force: true });
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      /* 临时目录清不掉不影响测试结论 */
    }
  }
});

test('名录没接上时安静退回，不抛错', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tagden-none-'));
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tagden-cache2-'));
  const LOCAL = require('../lib/local-taxo');
  const TAXO = require('../lib/taxonomy');
  try {
    LOCAL.init({ dir: path.join(tmp, '没有这个文件夹') });
    TAXO.init(cacheDir);
    const st = LOCAL.status();
    // 指定的目录不存在时，findDb() 还会去常见位置兜底找名录库。
    // 本机 OneDrive 里真有那份 Chinese-Latin 库时就会找到 —— 这条用例的前提（本机没有库）
    // 不成立了，跳过而不是报红：否则「装了名录库的机器」永远跑不过测试。
    if (st.ok) {
      t.skip('本机有 Chinese-Latin 名录库，兜底会找到它，这条只在没有库的机器上有意义');
      return;
    }
    assert.strictEqual(st.ok, false);
    assert.strictEqual(LOCAL.resolve('Papilio bianor', ''), null);
  } finally {
    LOCAL.close();
    try {
      fs.rmSync(cacheDir, { recursive: true, force: true });
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
});
