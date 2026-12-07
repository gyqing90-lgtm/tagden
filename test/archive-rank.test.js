'use strict';
/**
 * 「鉴定到哪个级别就归到哪个文件夹」的回归测试。
 *
 * 只测纯函数：identifiedRank 判断标签停在哪一级，pathSegments 按这一级截断。
 * 不碰网络、不碰磁盘。
 */

const test = require('node:test');
const assert = require('node:assert');

const TAXO = require('../lib/taxonomy');

function rec(ranks) {
  return { ok: true, src: 'test', ranks };
}

// 一只蝶：界门纲目科属齐全，标签是种名
const SPECIES = rec({
  kingdom: { latin: 'Animalia', cn: '动物界' },
  phylum: { latin: 'Arthropoda', cn: '节肢动物门' },
  class: { latin: 'Insecta', cn: '昆虫纲' },
  order: { latin: 'Lepidoptera', cn: '鳞翅目' },
  family: { latin: 'Papilionidae', cn: '凤蝶科' },
  genus: { latin: 'Papilio', cn: '凤蝶属' },
});

// 只鉴定到目的图：界门纲目，没有科属
const ORDER = rec({
  kingdom: { latin: 'Animalia', cn: '动物界' },
  phylum: { latin: 'Arthropoda', cn: '节肢动物门' },
  class: { latin: 'Insecta', cn: '昆虫纲' },
  order: { latin: 'Hemiptera', cn: '半翅目' },
});

// 只鉴定到科的图
const FAMILY = rec({
  kingdom: { latin: 'Animalia', cn: '动物界' },
  phylum: { latin: 'Arthropoda', cn: '节肢动物门' },
  class: { latin: 'Insecta', cn: '昆虫纲' },
  order: { latin: 'Hemiptera', cn: '半翅目' },
  family: { latin: 'Pentatomidae', cn: '蝽科' },
});

test('种名标签：不停在任何阶元，目录到属为止', () => {
  assert.strictEqual(TAXO.identifiedRank(SPECIES, '金斑喙凤蝶', 'Papilio bianor'), '');
  const segs = TAXO.pathSegments(SPECIES);
  assert.deepStrictEqual(segs, [
    '动物界 Animalia',
    '节肢动物门 Arthropoda',
    '昆虫纲 Insecta',
    '鳞翅目 Lepidoptera',
    '凤蝶科 Papilionidae',
    '凤蝶属 Papilio',
  ]);
});

test('只到目：中文名对得上就停在目', () => {
  assert.strictEqual(TAXO.identifiedRank(ORDER, '半翅目', 'Hemiptera'), 'order');
  const segs = TAXO.pathSegments(ORDER, 'order');
  assert.strictEqual(segs.length, 4);
  assert.strictEqual(segs[3], '半翅目 Hemiptera');
});

test('只到目：只有学名也认', () => {
  assert.strictEqual(TAXO.identifiedRank(ORDER, '', 'Hemiptera'), 'order');
});

test('只到科：停在科，不再往下钻', () => {
  assert.strictEqual(TAXO.identifiedRank(FAMILY, '蝽科', 'Pentatomidae'), 'family');
  const segs = TAXO.pathSegments(FAMILY, 'family');
  assert.strictEqual(segs.length, 5);
  assert.strictEqual(segs[4], '蝽科 Pentatomidae');
});

test('只到属：停在属，不会拼出「属/属」', () => {
  const onlyGenus = rec({
    kingdom: { latin: 'Animalia', cn: '动物界' },
    phylum: { latin: 'Arthropoda', cn: '节肢动物门' },
    class: { latin: 'Insecta', cn: '昆虫纲' },
    order: { latin: 'Lepidoptera', cn: '鳞翅目' },
    family: { latin: 'Papilionidae', cn: '凤蝶科' },
    genus: { latin: 'Papilio', cn: '凤蝶属' },
  });
  assert.strictEqual(TAXO.identifiedRank(onlyGenus, '凤蝶属', 'Papilio'), 'genus');
  const segs = TAXO.pathSegments(onlyGenus, 'genus');
  assert.strictEqual(segs[segs.length - 1], '凤蝶属 Papilio');
});

test('大小写与空格不影响判定', () => {
  assert.strictEqual(TAXO.identifiedRank(ORDER, ' 半翅目 ', ' hemiptera '), 'order');
});

test('查不到分类：没有目录分段，交给调用方放「未分类」', () => {
  assert.strictEqual(TAXO.identifiedRank(null, '半翅目', ''), '');
  assert.deepStrictEqual(TAXO.pathSegments(null), []);
  assert.deepStrictEqual(TAXO.pathSegments({ ok: false, ranks: {} }), []);
});
