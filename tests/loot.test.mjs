import test from 'node:test';
import assert from 'node:assert/strict';
import { S, indexData } from '../src/renderer/store.js';
import { lootPoints, needMap, lootListHtml, spotsOf } from '../src/renderer/loot.js';

const many = Array.from({ length: 20 }, (_, i) => [i, 0, 0, [1]]);
S.data = {
  traders: [], hideout: [{ id: 'h', name: 'Верстак', levels: [{ level: 1, itemRequirements: [{ item: 'rare', count: 2 }, { item: 'common', count: 1 }], stationLevelRequirements: [] }] }],
  tasks: [], items: { rare: { n: 'Редкий <b>', s: 'R', p: 10, ty: [] }, common: { n: 'Гвозди', s: 'G', p: 10, ty: [] }, gold: { n: 'Золото', s: 'Au', p: 9e4, ty: [] } },
  maps: [{ id: 'm', name: 'Таможня', normalizedName: 'customs', spots: { loot: { items: ['rare', 'common', 'gold'], spots: [[5, 1, 5, [0, 2]], ...many] } } }],
};
S.state = { status: {}, profile: { owned: {}, hideout: {}, objectives: {}, counters: {} } };
indexData();

test('на карту само выводится нужное, кроме того, что лежит везде', () => {
  assert.deepEqual([...needMap().keys()], ['rare', 'common']);
  const pts = lootPoints('m', [], true);
  assert.deepEqual(pts.map((p) => [p.id, p.need, p.sel]), [['rare', true, false]]);
  assert.deepEqual(pts[0].others, ['Золото']);
  assert.equal(lootPoints('m', [], false).length, 0);
});

test('отмеченное вручную показывается всегда и стоит первым', () => {
  assert.equal(lootPoints('m', ['common'], true).length, 21);
  assert.equal(lootPoints('m', ['gold'], true)[0].id, 'gold');
  assert.equal(spotsOf('m', 'common').length, 20);
});

test('собранное из нужного уходит', () => {
  S.state = { ...S.state, profile: { ...S.state.profile, owned: { rare: 2 } } };
  assert.deepEqual([...needMap().keys()], ['common']);
});

test('названия предметов экранируются, поиск идёт по всем предметам карты', () => {
  const html = lootListHtml('m', { tag: 'sel', q: 'редк', sel: [], withNeed: true });
  assert.ok(html.includes('Редкий &lt;b&gt;') && !html.includes('Редкий <b>'));
});
