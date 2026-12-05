'use strict';

/* Pl@ntNet 每日额度按 UTC 0 点重置（北京时间 08:00）。
   早先按本地 0 点算，会把「已用完」的封锁白白延长 8 小时 ——
   0:00–8:00 之间撞一次 429，当天 8 点就该恢复却要等到本地次日 0 点。 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { plantnetResetAt } = require('../lib/adapters');

const utc = (y, m, d, h = 0, mi = 0, s = 0) => Date.UTC(y, m - 1, d, h, mi, s);

test('重置点落在下一个 UTC 0 点', () => {
  // 北京时间 2026-12-05 21:30 = UTC 13:30，下一次重置是 UTC 12-06 00:00
  const now = utc(2026, 12, 5, 13, 30);
  assert.equal(plantnetResetAt(now), utc(2026, 12, 6, 0, 0));
  // 北京时间 2026-12-06 01:30 = UTC 12-05 17:30，仍算到 UTC 12-06 00:00（北京 08:00）
  assert.equal(plantnetResetAt(utc(2026, 12, 5, 17, 30)), utc(2026, 12, 6, 0, 0));
});

test('刚过 UTC 0 点不会算回当天，而是次日', () => {
  assert.equal(plantnetResetAt(utc(2026, 12, 6, 0, 0, 0)), utc(2026, 12, 7, 0, 0));
  assert.equal(plantnetResetAt(utc(2026, 12, 6, 0, 0, 1)), utc(2026, 12, 7, 0, 0));
});

test('UTC 23:59:59 只差 1 秒', () => {
  const now = utc(2026, 12, 5, 23, 59, 59);
  assert.equal(plantnetResetAt(now) - now, 1000);
});

test('跨月跨年也对', () => {
  assert.equal(plantnetResetAt(utc(2026, 12, 31, 8, 0)), utc(2027, 1, 1, 0, 0));
  assert.equal(plantnetResetAt(utc(2026, 2, 28, 20, 0)), utc(2026, 3, 1, 0, 0));
});

test('结果永远晚于当下且是整 UTC 午夜', () => {
  const samples = [
    utc(2026, 1, 1, 0, 0),
    utc(2026, 6, 15, 11, 59, 59),
    utc(2026, 11, 25, 3, 18),
    utc(2027, 3, 9, 23, 30),
  ];
  for (const now of samples) {
    const at = plantnetResetAt(now);
    assert.ok(at > now, `${new Date(now).toISOString()} 应该算到未来`);
    assert.ok(at - now <= 24 * 3600 * 1000);
    const d = new Date(at);
    assert.equal(d.getUTCHours(), 0);
    assert.equal(d.getUTCMinutes(), 0);
    assert.equal(d.getUTCSeconds(), 0);
    assert.equal(d.getUTCMilliseconds(), 0);
  }
});
