'use strict';

/* 快瞳默认只走全球版（birdGlobalType）。
   早先是先探一次国内版（domesticBirdType）再回退，等于每张图前白跑一次；
   国内版没开通时还可能被业务码 402 挡回来。现在默认直接全球版，
   国内版只在显式配置 sites.kuaitong.scope = 'domestic' 时才用。 */

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const hits = [];
let tokenN = 0;

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const p = url.pathname;
  hits.push(p);
  const json = (o) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(o));
  };
  if (p === '/s/api/getAccessToken') {
    return json({ code: 0, status: 200, data: { access_token: 'TOK' + ++tokenN, expires_in: 604800 } });
  }
  // 国内版：这个账号本来就没开通，只要有人打过来就是 200 + body.status=402
  if (p === '/s/api/domesticBirdType') {
    return json({ code: 3002, status: 402, message: '尚未开通产品权限，请联系客服申请' });
  }
  if (p === '/s/api/birdGlobalType') {
    return json({
      code: 0,
      status: 200,
      message: 'success',
      data: { pet: [{ identification: [{ chinese_name: '白鹡鸰', english_name: 'White Wagtail', scientific_name: 'Motacilla alba', confidence: 0.92 }] }] },
    });
  }
  res.writeHead(404);
  res.end('nope');
});

let Sites;
let base;

test.before(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  process.env.BIOID_KT_BASE = base;
  ({ Sites } = require('../lib/adapters'));
});

test.after(() => server.close());

const newSites = (extra = {}) =>
  new Sites({ sites: { kuaitong: { accessKey: 'ak', accessSecret: 'sk', ...extra } }, sessions: {} });
const img = { buffer: Buffer.from('fake-jpeg'), mime: 'image/jpeg', filename: 'a.jpg' };

test('默认就是全球版，不探测国内版', async () => {
  hits.length = 0;
  const s = newSites();
  assert.equal(await s.kuaitongPath(), 'birdGlobalType');
  assert.deepEqual(hits, [], '选路径不该发任何请求');
});

test('识别只打全球版，一次都不发国内版', async () => {
  hits.length = 0;
  const s = newSites();
  const items = await s.identifyKuaitong(img);
  assert.equal(items[0].latin, 'Motacilla alba');
  assert.equal(items[0].cn, '白鹡鸰');
  assert.equal(items[0].score, 92);
  assert.deepEqual(hits, ['/s/api/getAccessToken', '/s/api/birdGlobalType']);
  assert.ok(!hits.includes('/s/api/domesticBirdType'), '不该再发给国内版');
});

test('显式配 scope=domestic 才走国内版；没开通时退回全球版兜底一次', async () => {
  hits.length = 0;
  const s = newSites({ scope: 'domestic' });
  assert.equal(await s.kuaitongPath(), 'domesticBirdType');
  const items = await s.identifyKuaitong(img);
  assert.equal(items[0].latin, 'Motacilla alba');
  assert.ok(hits.includes('/s/api/domesticBirdType'), '配了国内版就该先走国内版');
  assert.ok(hits.includes('/s/api/birdGlobalType'), '业务 402 要退回全球版');
  assert.equal(s.ktPath, 'birdGlobalType', '切换结果要记住，后面不再撞国内版');
});
