'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildMaps, makeTranslator, wantedItems } = require('../src/main/tarkovdata');
const { parseItemPage } = require('../src/main/wiki');

const p = (x) => ({ x, y: 1, z: 2 });
const raw = {
  lootContainers: { s1: { normalizedName: 'safe', name: 's1 Name' }, g1: { normalizedName: 'ground-cache', name: 'g1 Name' } },
  stationaryWeapons: {}, mobs: {},
  maps: { m: { id: 'm', name: 'm Name', nameId: 'bigmap', normalizedName: 'customs', extracts: [{ name: 'E', faction: 'pmc', switch: 'sw', switches: ['sw'], position: p(1) }],
    lootContainers: [{ lootContainer: 's1', position: p(1) }, { lootContainer: 'g1', position: p(2) }, { lootContainer: 'нет такого', position: p(3) }],
    lootLoose: [{ position: p(5), items: ['cheap', 'need', 'gold', 'gold', 'key'] }, { position: p(6), items: ['cheap'] }, { position: null, items: ['gold'] }],
    hazards: [{ hazardType: 'minefield', outline: [p(0), p(1), p(2)] }, { hazardType: 'sniper', position: p(9) }],
    switches: [{ id: 'sw', name: 'sw Name', position: p(4) }] } },
};
const items = { cheap: { p: 100, ty: [] }, need: { p: 100, ty: [] }, gold: { p: 90000, ty: [] }, key: { p: 10, ty: ['keys'] } };

test('слои карты: контейнеры по видам, важный лут, мины, рубильники', () => {
  const [m] = buildMaps(structuredClone(raw), makeTranslator({ 's1 Name': 'Сейф', 'g1 Name': 'Закопанный ящик', 'sw Name': 'Рубильник' }), {}, items, new Set(['need']));
  assert.deepEqual(m.spots.containers, { safe: { Сейф: [[1, 1, 2]] }, stash: { 'Закопанный ящик': [[2, 1, 2]] } });
  assert.deepEqual(m.spots.loot, { items: ['need', 'gold', 'key'], spots: [[5, 1, 2, [0, 1, 2]]] });
  assert.equal(m.spots.mines.length, 1);
  assert.deepEqual(m.spots.snipers, [[9, 1, 2]]);
  assert.equal(m.spots.switches[0].name, 'Рубильник');
  assert.deepEqual(m.extracts[0].switches, ['sw']);
});

test('нужные предметы: квесты и убежище, но не «любой из шестидесяти»', () => {
  const o = (items_) => ({ type: 'giveItem', items: items_ });
  const w = wantedItems([{ objectives: [o(['a']), o(['x1', 'x2', 'x3', 'x4'])] }], [{ levels: [{ itemRequirements: [{ item: 'h' }] }] }]);
  assert.deepEqual([...w], ['a', 'h']);
});

test('вики: места предмета разложены по картам, карта-обводка отброшена', () => {
  const img = (n) => `<li class="gallerybox"><a href="https://static.wikia.nocookie.net/escapefromtarkov_gamepedia/images/a/${n}/revision/latest?cb=1" class="mw-file-description image"><img src="https://static.wikia.nocookie.net/escapefromtarkov_gamepedia/images/a/${n}/revision/latest/scale-to-width-down/300?cb=1"></a><div class="gallerytext">Подпись</div></li>`;
  const html = `<h2><span class="mw-headline" id="Key_Location">Key Location</span></h2><ul><li>In Jackets</li></ul>
    <h3><span id="Customs">Customs</span></h3><ul><li>On the <b>desk</b></li></ul><ul class="gallery">${img('Desk.png')}${img('Desk_Map.png')}</ul>
    <h3><span id="Streets_of_Tarkov">Streets</span></h3><ul><li>In the bank</li></ul><h2><span id="Trading">Trading</span></h2><ul><li>лишнее</li></ul>`;
  const r = parseItemPage(html);
  assert.deepEqual(r.general, ['In Jackets']);
  assert.deepEqual(r.maps.customs.texts, ['On the desk']);
  assert.deepEqual(r.maps.customs.images.map((i) => i.full.includes('Desk.png')), [true]);
  assert.deepEqual(r.maps.streets.texts, ['In the bank']);
});
