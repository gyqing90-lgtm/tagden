'use strict';

/* 快瞳「国内版没开通」时回的是 HTTP 200 + body.status=402。
   早先只查 HTTP 状态，会把没开通判成开通，每张图都被业务码挡回来。 */

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

let probeReply = 'not-offered'; // domesticBirdType 的空 body 探测回什么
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
  if (p === '/s/api/getAccessToken') return json({ code: 0, status: 200, data: { access_token: 'TOK' + ++tokenN, expires_in: 604800 } });
  if (p === '/s/api/domesticBirdType') {
    const type = String(req.headers['content-type'] || '');
    if (type.includes('multipart')) {
      // 真识别：默认也回 402，模拟「探测判通了、真调还是没开通」
      return json({ code: 3002, status: 402, message: '尚未开通产品权限，请联系客服申请' });
    }
    return json(probeReply === 'not-offered' ? { code: 402, status: 402, message: '尚未开通产品权限，请联系客服申请' } : { code: 400, status: 400, message: '缺少图片参数' });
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

const newSites = () => new Sites({ sites: { kuaitong: { accessKey: 'ak', accessSecret: 'sk' } }, sessions: {} });
const img = { buffer: Buffer.from('fake-jpeg'), mime: 'image/jpeg', filename: 'a.jpg' };

test('探测拿到业务码 402 时，直接走全球版接口', async () => {
  probeReply = 'not-offered';
  hits.length = 0;
  const s = newSites();
  assert.equal(await s.kuaitongPath(), 'birdGlobalType');
  assert.deepEqual(hits, ['/s/api/getAccessToken', '/s/api/domesticBirdType']);
});

test('识别结果能解析出来（国内版没开通也不影响）', async () => {
  probeReply = 'not-offered';
  const s = newSites();
  const items = await s.identifyKuaitong(img);
  assert.equal(items[0].latin, 'Motacilla alba');
  assert.equal(items[0].cn, '白鹡鸰');
  assert.equal(items[0].score, 92);
});

test('探测误判成「已开通」时，识别撞到业务 402 会自动切全球版重试', async () => {
  probeReply = 'ok-but-identify-402';
  hits.length = 0;
  const s = newSites();
  assert.equal(await s.kuaitongPath(), 'domesticBirdType');
  const items = await s.identifyKuaitong(img);
  assert.equal(items[0].latin, 'Motacilla alba');
  assert.ok(hits.includes('/s/api/birdGlobalType'), '应该补调全球版');
  assert.equal(s.ktPath, 'birdGlobalType', '切换结果要记住，后面不再撞国内版');
});
