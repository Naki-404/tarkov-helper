// Лут карты: где лежат дорогие предметы, ключи и то, что нужно игроку для активных квестов и убежища.
// Расчёты и разметка вкладки «Лут»; карта и клики — в app.js.
import { S, idx, item, owned, bestPrice, MONEY, neededItems, sameMapIds } from './store.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => Math.round(n).toLocaleString('ru-RU');
const LIST_LIMIT = 120;
const COMMON_SPOTS = 15; // лежит в стольких местах — встретится и так, сам на карту не выводится

export const LOOT_TAGS = [['need', 'Нужное'], ['price', 'Ценное'], ['key', 'Ключи'], ['sel', 'Мои']];

// чего не хватает: предмет → для чего. Считается один раз на снимок состояния
let needMemo = { state: null, data: null, map: new Map() };
export function needMap() {
  if (needMemo.state === S.state && needMemo.data === S.data) return needMemo.map;
  const map = new Map();
  for (const x of neededItems({ quests: 'active', hideout: 'next' })) {
    if (x.key.startsWith('obj:') || MONEY.has(x.id) || owned(x.key) >= x.count) continue;
    map.set(x.id, { left: x.count - owned(x.key), fir: x.fir, why: [...new Set(x.sources)] });
  }
  needMemo = { state: S.state, data: S.data, map };
  return map;
}

const lootOf = (mapId) => idx.map.get(mapId)?.spots?.loot || { items: [], spots: [] };

// предмет → число мест на карте
function countsOf(mapId) {
  const { items, spots } = lootOf(mapId);
  const n = new Map();
  for (const s of spots) for (const i of s[3]) n.set(items[i], (n.get(items[i]) || 0) + 1);
  return n;
}
export const hasLoot = (mapId, id) => lootOf(mapId).items.includes(id);
export const spotsOf = (mapId, id) => {
  const { items, spots } = lootOf(mapId);
  const i = items.indexOf(id);
  return i < 0 ? [] : spots.filter((s) => s[3].includes(i)).map(([x, y, z]) => ({ x, y, z }));
};

// что показывать на карте: отмеченное вручную и (если включено) нужное игроку; одна метка на место
export function lootPoints(mapId, sel, withNeed) {
  const { items, spots } = lootOf(mapId);
  const need = needMap();
  const counts = countsOf(mapId);
  const show = new Set(items.map((id, i) => (sel.includes(id) || (withNeed && need.has(id) && counts.get(id) <= COMMON_SPOTS) ? i : -1)).filter((i) => i >= 0));
  if (!show.size) return [];
  const rank = (id) => (sel.includes(id) ? 1e12 : 0) + bestPrice(id);
  const out = [];
  for (const [x, y, z, ids] of spots) {
    const mine = ids.filter((i) => show.has(i)).map((i) => items[i]).sort((a, b) => rank(b) - rank(a));
    if (!mine.length) continue;
    const others = ids.filter((i) => !show.has(i)).map((i) => items[i]).sort((a, b) => bestPrice(b) - bestPrice(a));
    out.push({ position: { x, y, z }, id: mine[0], icon: item(mine[0]).i, more: mine.length - 1, need: mine.some((id) => need.has(id)), sel: mine.some((id) => sel.includes(id)),
      lines: mine.map((id) => ({ name: item(id).n, price: bestPrice(id), why: need.get(id)?.why[0] })), others: others.slice(0, 4).map((id) => item(id).n), othersMore: Math.max(0, others.length - 4) });
  }
  // отмеченное вручную — первым: оно и окажется на значке стопки
  return out.sort((a, b) => b.sel - a.sel || rank(b.id) - rank(a.id));
}

const perSlot = (it, price) => (it.z > 1 && price ? ` · ${fmt(price / it.z)} ₽ за клетку` : '');

// вкладка «Лут»: список предметов карты
export function lootListHtml(mapId, { tag, q, sel, withNeed }) {
  const need = needMap();
  const counts = countsOf(mapId);
  const all = [...counts.keys()];
  const by = { need: (id) => need.has(id), price: (id) => bestPrice(id) >= 50000, key: (id) => (item(id).ty || []).includes('keys'), sel: (id) => sel.includes(id) };
  const text = q.trim().toLowerCase();
  // поиск идёт по всем предметам карты, а не только по выбранной группе
  const list = all.filter((id) => (text ? `${item(id).n} ${item(id).s}`.toLowerCase().includes(text) : by[tag](id))).sort((a, b) => bestPrice(b) - bestPrice(a));
  const tabs = LOOT_TAGS.map(([k, l]) => `<button data-ltag="${k}" class="${!text && tag === k ? 'on' : ''}">${l}<em>${all.filter(by[k]).length}</em></button>`).join('');
  const rows = list.slice(0, LIST_LIMIT).map((id) => {
    const it = item(id), n = need.get(id), price = bestPrice(id), on = sel.includes(id);
    return `<div class="lrow" data-loot="${id}"><img src="${esc(it.i || '')}" alt="" loading="lazy">
      <div class="lr-t"><b>${esc(it.n)}</b><span>${price ? `${fmt(price)} ₽` : 'без цены'} · мест: ${counts.get(id)}${n && !on && counts.get(id) > COMMON_SPOTS ? ', лежит почти везде' : ''}</span>${n ? `<small>${esc(n.why[0])}${n.why.length > 1 ? ` и ещё ${n.why.length - 1}` : ''}</small>` : ''}</div>
      <button class="ibtn${on ? ' on' : ''}" data-lsel="${id}" aria-pressed="${on}" title="${on ? 'Убрать с карты' : 'Показать на карте'}"><i class="ic ic-target"></i></button></div>`;
  }).join('');
  const empty = !S.data.maps.some((m) => m.spots) ? '<b>Данные о луте загружаются</b>Обнови базу в настройках, если список не появится'
    : !all.length ? '<b>Для этой карты данных о луте нет</b>'
      : text ? '<b>Не найдено</b>Такой предмет не лежит на этой карте россыпью'
        : { need: '<b>Ничего нужного россыпью</b>Для активных квестов и следующих уровней убежища здесь ничего не лежит', sel: '<b>Ничего не отмечено</b>Нажми на прицел у предмета, и его места появятся на карте' }[tag] || '<b>Пусто</b>';
  return `<label class="switch lneed" title="Предметы для активных квестов и следующих уровней убежища. То, что лежит почти везде, на карту само не выводится — отметь прицелом"><input type="checkbox" id="lootNeed" ${withNeed ? 'checked' : ''}><span></span>Нужное — сразу на карте</label>
    <div class="ltabs">${tabs}</div>${rows || `<div class="empty">${empty}</div>`}${list.length > LIST_LIMIT ? `<div class="note">Показаны первые ${LIST_LIMIT} из ${list.length}, уточни поиск</div>` : ''}`;
}

// карточка предмета: цена, зачем нужен, где лежит. wiki — ответ вики для предмета, mapKey — ключ текущей карты
export function lootCardHtml(mapId, id, { sel, wiki, mapKey, maps }) {
  const it = item(id), n = needMap().get(id), on = sel.includes(id);
  const spots = spotsOf(mapId, id).length;
  const place = wiki?.maps?.[mapKey];
  const here = sameMapIds(mapId);
  const seen = new Set();
  const other = maps.filter((m) => !here.has(m.id) && hasLoot(m.id, id) && !seen.has(m.name) && seen.add(m.name)).slice(0, 8);
  const price = bestPrice(id);
  const wikiHtml = !it.w ? '' : !wiki ? '<div class="note">Загружаю описание мест с вики…</div>'
    : place && (place.texts.length || place.images.length)
      ? `<div class="grp static">Где искать · вики, англ.</div>
        ${place.images.length ? `<div class="lshots">${place.images.map((im, i) => `<button data-lshot="${i}" title="${esc(im.caption || 'Фото места')}"><img src="${esc(im.thumb)}" alt="" loading="lazy"></button>`).join('')}</div>` : ''}
        ${place.texts.length ? `<ul class="lplaces">${place.texts.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}`
      : `<div class="note">${wiki.error ? 'Вики сейчас недоступна' : 'На вики мест на этой карте не описано'}</div>`;
  return `<button class="lback" data-lback><i class="ic ic-chev"></i>Весь лут карты</button>
    <div class="lcard"><img src="${esc(it.i || '')}" alt=""><div><b>${esc(it.n)}</b>
      <span>${it.p ? `Барахолка ${fmt(it.p)} ₽` : 'На барахолке нет цены'}${perSlot(it, price)}</span>${it.b?.p ? `<span>${esc(it.b.t)} ${fmt(it.b.p)} ₽</span>` : ''}</div></div>
    ${n ? `<div class="lwhy"><b>Нужно ещё ${n.left}${n.fir ? ', найденным в рейде' : ''}</b>${n.why.slice(0, 4).map((w) => `<span>${esc(w)}</span>`).join('')}</div>` : ''}
    <div class="btnrow">${spots ? `<button class="btn sm accent" data-lfit="${id}">Места на карте: ${spots}</button><button class="btn sm" data-lsel="${id}">${on ? 'Убрать отметку' : 'Отметить'}</button>` : '<span class="note">На этой карте россыпью не лежит</span>'}</div>
    ${wikiHtml}
    ${wiki?.general?.length ? `<div class="grp static">Ещё бывает в</div><div class="note">${esc(wiki.general.join(', '))}</div>` : ''}
    ${other.length ? `<div class="grp static">На других картах</div><div class="lmaps">${other.map((m) => `<button class="qlink" data-lmap="${m.id}">${esc(m.name)}</button>`).join('')}</div>` : ''}`;
}
