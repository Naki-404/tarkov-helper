import { TarkovMap, ICON, SPOT_ICON, SPOT_COLOR, questPin, glyphIcon } from './map.js';
import { needMap, hasLoot, spotsOf, lootPoints, lootListHtml, lootCardHtml } from './loot.js';
import {
  S, idx, idOf, MONEY, ST_LABEL, RAID_LABEL, indexData, item, trader, statusOf, statusInfo, isTracked, objCount, objProgress, objDone, taskPct,
  mapByLogId, defFor, selectableMaps, sameMapIds, taskOnMap, objOnMap, objHere, mapNames, hasMapPoints, byTrader, objText, objItems, prereqChain,
  raidGroups, bringList, bestPrice, built, owned, maxLevel, stationState, neededItems,
} from './store.js';

const api = window.api;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => (n == null ? '—' : Math.round(n).toLocaleString('ru-RU'));
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const VIEWS = ['raid', 'dossier', 'base', 'stash', 'summary'];

// ---------------------------------------------------------------- состояние интерфейса
const ui = {
  view: 'raid', raidMap: null, follow: true, brief: 'bring', fold: [], collapsed: ['anywhere', 'avail'],
  qStatus: 'active', qTrader: '', qMap: '', qSearch: '', qKappa: false, qLk: false, qSort: 'trader', qSel: null,
  station: null, iQuest: 'active', iHide: 'next', iFir: false, iHideDone: true, iSearch: '', compact: false,
  lootTag: 'need', lootSel: [], lootNeed: true,
};
try { Object.assign(ui, JSON.parse(localStorage.getItem('ui2') || '{}')); } catch {}
const saveUi = debounce(() => { try { localStorage.setItem('ui2', JSON.stringify(ui)); } catch {} }, 200);
const openTasks = new Set(); // раскрытые задачи в панели рейда

const tmap = new TarkovMap($('#map'), api);
tmap.onError = (msg) => toast(msg);
tmap.shotsFor = (taskId) => shotsOn(taskId, ui.raidMap);
// выходы и переходы: фото и требования со страницы карты на вики (сопоставление по английскому названию)
const mapWiki = new Map();
const normName = (s) => String(s || '').toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
tmap.exitMedia = (item) => {
  const w = mapWiki.get(loadedMapId);
  if (!w || !item.en) return null;
  const n = normName(item.en);
  const all = [...(w.extracts || []), ...(w.transits || [])];
  const hit = all.find((x) => normName(x.name) === n) || all.find((x) => { const k = normName(x.name); return k && (k.includes(n) || n.includes(k)); });
  return hit ? { images: hit.images.map((im) => ({ ...im, caption: hit.name })), requirements: hit.requirements, notes: hit.notes } : null;
};
tmap.onExitClick = (item, kind) => {
  const media = tmap.exitMedia(item, kind);
  if (media?.images?.length) openGallery(media.images.map((im) => ({ ...im, caption: kind === 'transit' ? item.description : item.name })));
};
// кнопки этажей — этаж на всю карту; на схеме этаж одного здания выбирается ещё и кликом по нему
tmap.onBuildings = (n) => updateFloorUi(n);
function updateFloorUi(nBuildings) {
  const floors = tmap.floors();
  const byClick = nBuildings > 0 && tmap.style === 'svg';
  setHtml($('#floorSeg'), floors.length ? '<button data-floor="">Все этажи</button>' + floors.map((f) => `<button data-floor="${esc(f)}">${esc(floorName(f))}</button>`).join('') : '');
  $('#floorSeg').dataset.tip = byClick ? 'Этаж всей карты. Этаж одного здания — клик по нему, правый клик — этажом ниже' : 'Этаж всей карты';
  syncFloorButtons();
}
function syncFloorButtons() { $$('#floorSeg button').forEach((x) => x.classList.toggle('on', x.dataset.floor === (tmap.floor || ''))); }
tmap.onFloor = syncFloorButtons;
let loadedMapId = null;
let pointsSig = '';
let locksSig = '';
let lootSig = '';
let pendingFocus = null; // показать точку, как только карта для неё нарисована
const redrawAll = () => { pointsSig = locksSig = lootSig = ''; };

function toast(text) {
  const el = document.createElement('div');
  el.className = 'toast'; el.textContent = text;
  $('#toasts').appendChild(el);
  while ($('#toasts').children.length > 3) $('#toasts').firstChild.remove();
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 300); }, 4200);
}
function setHtml(el, html) { if (el._html !== html) { el.innerHTML = html; el._html = html; } }

// ---------------------------------------------------------------- навигация и рендер
function setView(v) {
  if (!VIEWS.includes(v)) v = 'raid';
  ui.view = v; saveUi();
  $$('#ws button').forEach((b) => b.classList.toggle('on', b.dataset.view === v));
  $$('.view').forEach((s) => s.classList.toggle('on', s.id === 'view-' + v));
  render();
  if (v === 'raid') setTimeout(() => tmap.map?.invalidateSize(), 30);
}
$$('#ws button').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));

// Окно скрыто (трей, свёрнуто) — ничего не рисуем; через минуту выгружаем карту, чтобы не держать память.
let dirtyWhileHidden = false;
let unloadTimer = null;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    unloadTimer = setTimeout(() => {
      tmap.destroy(); loadedMapId = null; redrawAll();
      $('#peekImg').removeAttribute('src'); $('#lbImg').removeAttribute('src');
    }, 60000);
  } else {
    clearTimeout(unloadTimer);
    if (dirtyWhileHidden || !loadedMapId) { dirtyWhileHidden = false; render(); }
  }
});

let queued = false;
function render() {
  if (document.hidden) { dirtyWhileHidden = true; return; }
  if (queued) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    renderBar();
    $('#boot').classList.toggle('hidden', !!(S.data && S.state));
    if (!S.data || !S.state) return;
    if (ui.view === 'raid' || ui.compact) renderRaid();
    if (ui.compact) return;
    if (ui.view === 'dossier') renderDossier();
    if (ui.view === 'base') renderBase();
    if (ui.view === 'stash') renderStash();
    if (ui.view === 'summary') renderSummary();
    if (!$('#settings').classList.contains('hidden')) renderSettings();
  });
}

document.addEventListener('keydown', (e) => {
  const typing = /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName);
  if (!$('#lightbox').classList.contains('hidden')) {
    if (e.key === 'Escape') closeLightbox();
    if (e.key === 'ArrowLeft') lbStep(-1);
    if (e.key === 'ArrowRight') lbStep(1);
    return;
  }
  if (e.ctrlKey && /^Digit[1-5]$/.test(e.code)) { e.preventDefault(); setView(VIEWS[Number(e.code.slice(5)) - 1]); return; }
  if (e.ctrlKey && e.code === 'KeyK') { e.preventDefault(); openPalette(); return; }
  if (e.ctrlKey && e.code === 'KeyF') { e.preventDefault(); if (ui.view === 'stash') $('#iSearch').focus(); else { setView('dossier'); setTimeout(() => $('#qSearch').focus(), 30); } return; }
  if (e.key === 'Escape') {
    if (!$('#palette').classList.contains('hidden')) { closePalette(true); return; }
    if (!$('#layerPanel').classList.contains('hidden')) { $('#layerPanel').classList.add('hidden'); return; }
    if (!$('#onboard').classList.contains('hidden')) { closeOnboarding(); return; }
    if (!$('#settings').classList.contains('hidden')) { $('#settings').classList.add('hidden'); return; }
    if (typing) { document.activeElement.blur(); return; }
    tmap.map?.closePopup();
  }
  // в досье: стрелки вверх/вниз — по списку
  if (ui.view === 'dossier' && !typing && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
    e.preventDefault();
    const ids = $$('#qList .qrow').map((r) => r.dataset.task);
    const i = ids.indexOf(ui.qSel);
    const n = ids[Math.max(0, Math.min(ids.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
    if (n) { selectQuest(n); $(`#qList .qrow[data-task="${n}"]`)?.scrollIntoView({ block: 'nearest' }); }
  }
});

// ---------------------------------------------------------------- командная строка
function renderBar() {
  const s = S.state;
  const led = $('#led');
  led.className = 'led';
  if (!s) { $('#tlMain').textContent = 'запуск'; return; }
  const live = s.live;
  if (!live.logsOk) {
    led.classList.add('err');
    $('#tlMain').textContent = 'нет логов';
    $('#tlSub').textContent = 'укажи папку Logs в настройках';
  } else {
    const mode = live.mode || s.profile.mode;
    const m = mapByLogId(live.map);
    $('#tlMain').textContent = raidClock(live, m) || RAID_LABEL[live.raidState] || 'в меню';
    $('#tlSub').textContent = [mode === 'pve' ? 'PvE' : mode ? 'PvP' : '', live.raidState !== 'idle' && live.raidState !== 'offline' ? m?.name : '', live.raidState === 'inraid' && live.side ? (live.side === 'scav' ? 'за Дикого' : 'за ЧВК') : '', s.profile.effectiveLevel ? `ур. ${s.profile.effectiveLevel}` : ''].filter(Boolean).join(' · ');
    led.classList.add(live.raidState === 'inraid' ? 'live' : live.raidState === 'loading' || live.raidState === 'matching' ? 'busy' : live.raidState === 'offline' ? 'off' : 'ok');
  }
  $('#btnPin').classList.toggle('on', !!s.settings.alwaysOnTop);
  $('#btnClick').classList.toggle('on', !!s.clickThrough);
  $('#btnCompact').classList.toggle('on', ui.compact);
  document.body.classList.toggle('clickthrough', !!s.clickThrough);
  $('#clickBanner').classList.toggle('hidden', !s.clickThrough);
  if (S.data) {
    let a = 0;
    for (const t of S.data.tasks) if (statusOf(t.id) === 'active') a++;
    $('#wsQuestBadge').textContent = a || '';
  }
}
// таймер рейда по времени из логов. ЧВК — сколько осталось; Дикий заходит в уже идущий рейд, поэтому для него — сколько прошло
function raidClock(live, m) {
  if (live.raidState !== 'inraid' || !live.raidStart) return '';
  const passed = Math.max(0, Date.now() - live.raidStart) / 1000;
  const left = live.side !== 'scav' && m?.raidDuration ? m.raidDuration * 60 - passed : null;
  const v = Math.floor(left == null ? passed : Math.max(0, left));
  return `${left == null ? 'в рейде' : 'осталось'} ${Math.floor(v / 60)}:${String(v % 60).padStart(2, '0')}`;
}
setInterval(() => {
  const live = S.state?.live;
  if (document.hidden || live?.raidState !== 'inraid' || !live.logsOk) return;
  const t = raidClock(live, mapByLogId(live.map));
  if (t) $('#tlMain').textContent = t;
}, 1000);
$('#telemetry').addEventListener('click', () => { if (S.state?.live?.logsOk) setView('summary'); else openSettings(); });
$('#btnMin').addEventListener('click', () => api.win('min'));
$('#btnMax').addEventListener('click', () => api.win('max'));
$('#btnClose').addEventListener('click', () => api.win('hide'));
$('#btnPin').addEventListener('click', () => api.win('pin'));
$('#btnClick').addEventListener('click', () => api.win('clickThrough'));
$('#btnCompact').addEventListener('click', () => api.win('compact'));
$('#btnSettings').addEventListener('click', () => openSettings());
$('#btnHelp').addEventListener('click', () => showOnboarding());
$('#omniBtn').addEventListener('click', () => openPalette());

// ---------------------------------------------------------------- подсказки (вместо системных title)
const tip = document.createElement('div');
tip.className = 'uitip hidden';
document.body.appendChild(tip);
let tipEl = null;
document.addEventListener('mouseover', (e) => {
  const el = e.target.closest('[title],[data-tip]');
  if (el && el.hasAttribute('title')) { el.dataset.tip = el.getAttribute('title'); el.removeAttribute('title'); }
  if (!el || !el.dataset.tip || el.closest('.leaflet-container')) { tip.classList.add('hidden'); tipEl = null; return; }
  if (tipEl === el) return;
  tipEl = el;
  tip.textContent = el.dataset.tip;
  tip.classList.remove('hidden');
  const r0 = el.getBoundingClientRect();
  const w = tip.offsetWidth, h = tip.offsetHeight;
  let x = r0.left + r0.width / 2 - w / 2; x = Math.max(6, Math.min(innerWidth - w - 6, x));
  let y = r0.bottom + 8; if (y + h > innerHeight - 6) y = r0.top - h - 8;
  tip.style.left = x + 'px'; tip.style.top = y + 'px';
});
document.addEventListener('mousedown', () => tip.classList.add('hidden'));

// «сквозь окно»: над верхней панелью окно снова ловит мышь, чтобы можно было нажать кнопки
let ctHover = false;
document.addEventListener('mousemove', (e) => {
  if (!S.state?.clickThrough) { ctHover = false; return; }
  const over = !!e.target.closest?.('header.bar');
  if (over !== ctHover) { ctHover = over; api.win(over ? 'ctHover-on' : 'ctHover-off'); }
});
// курсор ушёл за край окна или окно потеряло фокус — снова пропускаем клики в игру
const ctRelease = () => { if (ctHover) { ctHover = false; api.win('ctHover-off'); } };
document.addEventListener('mouseleave', ctRelease);
window.addEventListener('blur', ctRelease);

// ---------------------------------------------------------------- скриншоты с вики
const wikiWanted = new Set();
function wantWiki(ids) {
  const need = ids.filter((id) => !S.wiki.has(id) && !wikiWanted.has(id) && idx.task.get(id)?.wikiLink);
  if (!need.length) return;
  need.forEach((id) => wikiWanted.add(id));
  setTimeout(() => need.forEach((id) => wikiWanted.delete(id)), 90000); // не скачалось — попробуем ещё раз
  api.prefetchWiki(need).then((list) => { for (const d of list || []) S.wiki.set(d.id, d); if (list?.length) render(); });
}
const renderSoon = debounce(() => render(), 120);
api.onWiki((d) => { if (d?.id) { S.wiki.set(d.id, d); wikiWanted.delete(d.id); renderSoon(); } });
const shots = (taskId) => S.wiki.get(taskId)?.images || [];
// ключ карты без вариантов (Эпицентр / Эпицентр 21+, Завод / Ночной Завод) — как MAP_KEYS в main/wiki.js
const MAP_KEY = { bigmap: 'customs', woods: 'woods', shoreline: 'shoreline', interchange: 'interchange', rezervbase: 'reserve', lighthouse: 'lighthouse', factory4_day: 'factory', factory4_night: 'factory',
  laboratory: 'labs', laboratory_dark: 'labs', tarkovstreets: 'streets', sandbox: 'ground-zero', sandbox_high: 'ground-zero', sandbox_start: 'ground-zero', labyrinth: 'labyrinth', terminal: 'terminal', icebreaker: 'icebreaker' };
const keyOfMap = (mapId) => MAP_KEY[(idx.map.get(mapId)?.nameId || '').toLowerCase()] || null;
const keyName = (key) => (S.data.maps.find((m) => keyOfMap(m.id) === key)?.name || key).replace(/\s*21\+$/, '');
const taskMapKeys = (t) => new Set([...(t.map ? [t.map] : []), ...t.objectives.flatMap((o) => o.maps || [])].map(keyOfMap).filter(Boolean));
// фото квеста для конкретной карты: если условия на разных картах — только снимки этой карты (и без привязки)
function shotsOn(taskId, mapId) {
  const all = shots(taskId);
  const t = idx.task.get(taskId);
  if (!t || !mapId) return all;
  const keys = taskMapKeys(t);
  if (keys.size < 2) return all;
  const k = keyOfMap(mapId);
  return all.filter((im) => !im.map || !keys.has(im.map) || im.map === k);
}
function camBtn(taskId, mapId) {
  const n = shotsOn(taskId, mapId).length;
  return `<button class="ibtn cam${n ? '' : ' none'}" data-act="shots" data-id="${taskId}" data-map="${mapId || ''}" data-peek="${taskId}" title="Скриншоты места (${n})"><i class="ic ic-cam"></i>${n > 1 ? `<b>${n}</b>` : ''}</button>`;
}

// превью при наведении
const peek = $('#peek');
document.addEventListener('mouseover', (e) => {
  const el = e.target.closest('[data-peek],[data-peekimg]');
  if (!el) { peek.classList.add('hidden'); return; }
  const img = el.dataset.peekimg ? { thumb: el.dataset.peekimg, caption: el.dataset.peekcap } : shotsOn(el.dataset.peek, el.dataset.map)[Number(el.dataset.i || 0)];
  if (!img) return;
  $('#peekImg').src = img.thumb;
  $('#peekCap').textContent = img.caption || '';
  peek.classList.remove('hidden');
  const r = el.getBoundingClientRect();
  const w = 400, h = 270;
  let x = r.left - w - 12; if (x < 8) x = r.right + 12;
  if (x + w > innerWidth - 8) x = Math.max(8, innerWidth - w - 8);
  let y = r.top - 40; if (y + h > innerHeight - 8) y = innerHeight - h - 8;
  peek.style.left = x + 'px'; peek.style.top = Math.max(50, y) + 'px';
});
document.addEventListener('mouseleave', () => peek.classList.add('hidden'));

// просмотр во весь экран: фото места квеста или фото выхода
let lb = { list: [], i: 0 };
function openLightbox(taskId, i = 0, mapId = null) {
  const list = shotsOn(taskId, mapId);
  if (!list.length) { toast(S.wiki.has(taskId) ? 'На вики нет фото места для этого квеста — только карта' : 'Фото ещё загружаются с вики'); return; }
  openGallery(list, i);
}
function openGallery(list, i = 0) {
  if (!list?.length) return;
  lb = { list, i };
  peek.classList.add('hidden');
  showLb();
  $('#lightbox').classList.remove('hidden');
}
function showLb() {
  const img = lb.list[lb.i];
  $('#lbImg').src = img.full;
  $('#lbCap').textContent = `${img.caption || ''}   ${lb.i + 1} / ${lb.list.length}`;
  $('#lbPrev').classList.toggle('hidden', lb.list.length < 2);
  $('#lbNext').classList.toggle('hidden', lb.list.length < 2);
}
function lbStep(d) { const n = lb.list.length; if (n) { lb.i = (lb.i + d + n) % n; showLb(); } }
function closeLightbox() { $('#lightbox').classList.add('hidden'); }
$('#lbPrev').addEventListener('click', () => lbStep(-1));
$('#lbNext').addEventListener('click', () => lbStep(1));
$('#lbClose').addEventListener('click', closeLightbox);
$('#lightbox').addEventListener('click', (e) => { if (e.target.id === 'lightbox') closeLightbox(); });

// ---------------------------------------------------------------- условия квеста (общие для всех экранов)
function objRow(t, o, ids) {
  const d = objDone(t, o);
  const c = objCount(o);
  const done = statusOf(t.id) === 'complete';
  const itemIds = objItems(o);
  const here = ids ? objHere(o, ids) : true;
  const go = hasMapPoints(o) ? `<button class="ogo${here ? '' : ' far'}" data-act="focus" data-task="${t.id}" data-obj="${o.id}" title="Показать на карте"><i class="ic ic-target" style="width:12px;height:12px"></i>${here ? 'карта' : 'др. карта'}</button>` : '';
  const counter = c ? `<span class="ocount${d ? ' full' : ''}"><button data-act="cnt" data-obj="${o.id}" data-d="-1" title="−1">−</button><b>${objProgress(t, o)}/${c}</b><button data-act="cnt" data-obj="${o.id}" data-d="1" data-max="${c}" title="+1">+</button></span>` : '';
  const check = done ? '<div class="ocheck locked" title="Квест выполнен"></div>'
    : `<div class="ocheck" data-act="obj" data-obj="${o.id}" data-done="${d ? 1 : 0}" title="${d ? 'Снять отметку' : 'Отметить выполненным'}"></div>`;
  return `<div class="obj${d ? ' done' : ''}">${check}<div class="otext">${esc(objText(o))}${o.optional ? ' <span class="oopt">(необязательно)</span>' : ''}${o.foundInRaid ? ' <span class="tag fir" title="Найдено в рейде">FiR</span>' : ''}
    ${itemIds.length && !d ? `<div class="oitems">${itemIds.slice(0, 4).map((id) => { const it = item(id); return `<span class="oitem" title="${esc(it.n)}"><img src="${esc(it.i || '')}" alt="" loading="lazy">${esc(it.s || it.n)}</span>`; }).join('')}${(o.itemsCount || itemIds.length) > 4 ? `<span class="oitem more">+${(o.itemsCount || itemIds.length) - 4}</span>` : ''}</div>` : ''}
    </div>${counter}${go}</div>`;
}

// делегирование кликов по всему окну
document.addEventListener('click', async (e) => {
  const ext = e.target.closest('[data-ext]');
  if (ext) { e.preventDefault(); api.openExternal(ext.getAttribute('href')); return; }
  const g = e.target.closest('.grp[data-group]');
  if (g) { const k = g.dataset.group; ui.collapsed = ui.collapsed.includes(k) ? ui.collapsed.filter((x) => x !== k) : [...ui.collapsed, k]; saveUi(); render(); return; }
  const el = e.target.closest('[data-act]');
  if (!el || el.closest('.leaflet-popup')) return;
  const { act } = el.dataset;
  if (act === 'expand') { const id = el.dataset.task; openTasks.has(id) ? openTasks.delete(id) : openTasks.add(id); render(); return; }
  e.stopPropagation();
  if (act === 'track') { const on = !isTracked(el.dataset.task); await api.setTracked(el.dataset.task, on); if (on) toast('Закреплено: квест вверху задач, метки на карте со светлым ободком'); }
  if (act === 'obj') await api.toggleObjective(el.dataset.obj, el.dataset.done !== '1');
  if (act === 'cnt') {
    const cur = S.state.profile.counters?.[el.dataset.obj] || 0;
    const next = Math.max(0, Math.min(Number(el.dataset.max) || Infinity, cur + Number(el.dataset.d)));
    (S.state.profile.counters ||= {})[el.dataset.obj] = next; // сразу и локально: быстрые клики не теряются, пока main отвечает
    await api.setCounter(el.dataset.obj, next);
  }
  if (act === 'status') { await api.setManual(el.dataset.task, el.dataset.st || null); if (el.dataset.st === 'complete') toast('Квест отмечен выполненным'); }
  if (act === 'chain') { const list = prereqChain(el.dataset.task); await api.setManualMany(list, 'complete'); toast(list.length ? `Отмечено выполненными: ${list.length}` : 'Предыдущих невыполненных квестов нет'); }
  if (act === 'focus') focusObjective(el.dataset.task, el.dataset.obj);
  if (act === 'shots') openLightbox(el.dataset.id, Number(el.dataset.i || 0), el.dataset.map || null);
  if (act === 'dossier') { ui.qSel = el.dataset.task; ui.qStatus = 'all'; saveUi(); setView('dossier'); }
  if (act === 'own') {
    const n = el.dataset.set != null ? Number(el.dataset.set) : Math.max(0, owned(el.dataset.id) + Number(el.dataset.d));
    (S.state.profile.owned ||= {})[el.dataset.id] = n;
    await api.setOwned(el.dataset.id, n);
  }
  if (act === 'hlvl') await api.setHideout(el.dataset.station, Number(el.dataset.lvl));
});

// ---------------------------------------------------------------- РЕЙД
function ensureRaidMap() {
  if (ui.raidMap && defFor(idx.map.get(ui.raidMap))) return;
  const fromLog = mapByLogId(S.state?.live?.map);
  ui.raidMap = (fromLog && defFor(fromLog) ? fromLog.id : null) || selectableMaps().find((m) => m.normalizedName === 'customs')?.id || selectableMaps()[0]?.id;
}
const groupKey = (id) => [...sameMapIds(id)].sort().join();

function renderMapStrip(counts) {
  const liveMap = mapByLogId(S.state.live.map);
  const liveKey = liveMap && S.state.live.raidState !== 'offline' ? groupKey(liveMap.id) : null;
  // одна кнопка на группу карт (Эпицентр / 21+ и т.п. — вместе)
  const seen = new Set();
  const list = selectableMaps().filter((m) => { const k = groupKey(m.id); if (seen.has(k)) return false; seen.add(k); return true; });
  const cur = groupKey(ui.raidMap);
  setHtml($('#mapStrip'), list.map((m) => {
    const k = groupKey(m.id);
    const n = counts.get(k) || 0;
    return `<button class="mapchip${k === cur ? ' on' : ''}" data-map="${m.id}" title="${esc(m.name)}${n ? ` — активных квестов: ${n}` : ''}">${k === liveKey ? '<span class="live">● LIVE</span>' : ''}${esc(m.name)}${n ? `<em>${n}</em>` : ''}</button>`;
  }).join(''));
}
$('#mapStrip').addEventListener('click', (e) => { const b = e.target.closest('[data-map]'); if (b) changeRaidMap(b.dataset.map); });
function changeRaidMap(id) { if (groupKey(id) === groupKey(ui.raidMap)) return; ui.raidMap = id; ui.follow = false; saveUi(); render(); }
$('#compactMap').addEventListener('change', (e) => { ui.raidMap = e.target.value; ui.follow = false; saveUi(); render(); });

// названия этажей из tarkov.dev — по-русски (значение для карты остаётся оригинальным)
const FLOORS = { 'Ground Floor': '1 этаж', 'Second Floor': '2 этаж', 'Third Floor': '3 этаж', '2nd Floor': '2 этаж', '3rd Floor': '3 этаж', '4th Floor': '4 этаж', '5th Floor': '5 этаж',
  Underground: 'Подвал', Basement: 'Подвал', Tunnels: 'Тоннели', Bunkers: 'Бункеры', Garage: 'Гараж', 'Second Level': '2 уровень', Technical: 'Техуровень' };
const floorName = (f) => FLOORS[f] || f;

function renderRaid() {
  ensureRaidMap();
  const m = idx.map.get(ui.raidMap);
  const def = defFor(m);
  const ids = sameMapIds(ui.raidMap);
  $('#mapFollow').checked = ui.follow;

  // сколько активных квестов на каждой карте — для полосы карт
  const counts = new Map();
  for (const t of S.data.tasks) {
    if (statusOf(t.id) !== 'active') continue;
    new Set([...t._maps].map(groupKey)).forEach((k) => counts.set(k, (counts.get(k) || 0) + 1));
  }
  if (!ui.compact) renderMapStrip(counts);
  const sel = $('#compactMap');
  const opts = selectableMaps().map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join('');
  if (sel._o !== opts) { sel.innerHTML = opts; sel._o = opts; }
  sel.value = ui.raidMap;

  // складные панели
  for (const id of ['dockLeft', 'dockRight']) {
    const folded = ui.fold.includes(id) && !ui.compact;
    $('#' + id).classList.toggle('hidden', folded);
    $(`[data-unfold="${id}"]`).classList.toggle('hidden', !folded);
  }
  document.body.classList.toggle('no-right', ui.fold.includes('dockRight'));
  document.body.classList.toggle('no-left', ui.fold.includes('dockLeft'));

  if (loadedMapId !== ui.raidMap && !ui.compact) {
    loadedMapId = ui.raidMap;
    redrawAll();
    if (ui.lootItem && !hasLoot(ui.raidMap, ui.lootItem)) ui.lootItem = null;
    tmap.style = localStorage.getItem('mapStyle') || 'svg';
    tmap.load(def, m);
    updateFloorUi(0);
    if (m && !mapWiki.has(m.id)) api.getMapWiki(m.id).then((w) => { if (w) { mapWiki.set(m.id, w); render(); } });
    $('#styleSeg').classList.toggle('hidden', !tmap.hasStyles());
    $$('#styleSeg button').forEach((b) => b.classList.toggle('on', b.dataset.style === tmap.style));
    const pos = S.state.live.position;
    if (pos && ids.has(mapByLogId(pos.map)?.id)) tmap.setPlayer(pos, trail);
    tmap.drawMarks(marksHere());
    $('#layerPanel').classList.add('hidden');
  }
  $('#mapEmpty').classList.toggle('hidden', !!def);
  if (!def) $('#mapEmpty').innerHTML = '<div><b>Для этой карты нет схемы</b>Выбери другую локацию</div>';

  const g = raidGroups(ui.raidMap);
  const here = [...g.tracked.filter((t) => taskOnMap(t, ui.raidMap)), ...g.onMap];
  const number = new Map(here.map((t, i) => [t.id, i + 1]));
  wantWiki([...g.tracked, ...here, ...g.anywhere.slice(0, 10)].map((t) => t.id));

  if (!ui.compact) {
    const points = [];
    const addPoints = (t, extra) => {
      for (const o of t.objectives) {
        const base = { objectiveId: o.id, taskId: t.id, title: t.name, sub: trader(t.trader).name, text: objText(o), type: o.type, ...objIcon(o), ...extra(o) };
        for (const z of o.zones || []) if (ids.has(z.map) && z.position) points.push({ ...base, kind: 'zone', position: z.position, outline: z.outline, top: z.top, bottom: z.bottom });
        for (const l of o.possibleLocations || []) if (ids.has(l.map)) for (const p of l.positions) points.push({ ...base, kind: 'item', position: p });
      }
    };
    for (const t of here) addPoints(t, (o) => ({ done: objDone(t, o), n: number.get(t.id), tracked: isTracked(t.id) }));
    for (const t of g.avail) addPoints(t, () => ({ avail: true, n: '', sub: `${trader(t.trader).name} · можно взять` }));
    const sig = points.map((p) => `${p.objectiveId}${p.done ? 1 : 0}${p.n}${p.tracked ? 't' : ''}${p.avail ? 'a' : ''}`).join('|');
    if (sig !== pointsSig) { pointsSig = sig; tmap.drawQuests(points); }
    const needKeys = new Set();
    for (const t of here) {
      for (const nk of t.neededKeys || []) if (ids.has(nk.map)) nk.keys.forEach((k) => needKeys.add(idOf(k)));
      for (const o of t.objectives) if (objOnMap(o, ids)) for (const alt of o.requiredKeys || []) (Array.isArray(alt) ? alt : [alt]).forEach((k) => needKeys.add(idOf(k)));
    }
    const ls = ui.raidMap + [...needKeys].sort().join();
    if (ls !== locksSig) { locksSig = ls; tmap.drawLocks(m?.locks, (id) => ({ name: item(id).n, short: item(id).s, icon: item(id).i, need: needKeys.has(id) })); }
    const lsig = [ui.raidMap, ui.lootNeed, ...ui.lootSel, ...(ui.lootNeed ? needMap().keys() : [])].join();
    if (lsig !== lootSig) { lootSig = lsig; tmap.drawLoot(lootPoints(ui.raidMap, ui.lootSel, ui.lootNeed)); }
    if (pendingFocus && def) { const f = pendingFocus; pendingFocus = null; setTimeout(f, 140); } // после fitBounds новой карты
  }
  syncMode();

  // брифинг
  $('#briefMap').textContent = m?.name || '—';
  const info = [];
  if (m?.raidDuration) info.push(`${m.raidDuration} мин`);
  if (m?.players) info.push(`${m.players} игроков`);
  const bosses = (m?.bosses || []).filter((b) => b.name && b.spawnChance > 0 && !/^(bear|usec|чвк)$/i.test(b.name)).map((b) => `${b.name} ${Math.round(b.spawnChance * 100)}%`);
  if (bosses.length) info.push(bosses.slice(0, 2).join(', '));
  $('#briefInfo').textContent = info.join(' · ');
  $$('#briefTabs button').forEach((b) => b.classList.toggle('on', b.dataset.brief === ui.brief));
  const bring = bringHtml(bringList(here, ids));
  $('#bringCount').textContent = bring.count || '';
  $('#lootSearchBox').classList.toggle('hidden', ui.brief !== 'loot' || !!ui.lootItem);
  setHtml($('#briefBody'), ui.brief === 'loot' ? lootHtml() : ui.brief === 'exits' ? exitsHtml(m) : bring.html);

  // задачи
  $('#taskInfo').textContent = `${m?.name || ''} · на карте ${here.length}${g.tracked.length ? ` · закреплено ${g.tracked.length}` : ''}`;
  const group = (key, title, list, opt = {}) => {
    if (!list.length) return '';
    const col = ui.collapsed.includes(key);
    return `<div class="grp${col ? ' collapsed' : ''}" data-group="${key}"><span class="chev"></span>${title} · ${list.length}</div>`
      + (col ? '' : list.map((t) => taskRow(t, { n: number.get(t.id), ids, ...opt })).join(''));
  };
  let html = group('tracked', 'Закреплённые', g.tracked) + group('here', 'На этой карте', g.onMap)
    + group('anywhere', 'На любой локации', g.anywhere) + group('avail', 'Можно взять здесь', g.avail, { avail: true });
  if (!here.length && !g.tracked.length) html = '<div class="empty"><b>На этой карте активных задач нет</b>Возьми квест в игре — он появится здесь сам. Звезда закрепит любой квест наверху.</div>' + html;
  setHtml($('#taskBody'), html);
}

// что изображено на метке условия: сам предмет (найти, заложить, отметить маркером), иначе — только значок действия
function objIcon(o) {
  if (o.questItem?.iconLink) return { icon: o.questItem.iconLink, iconName: o.questItem.name };
  const id = objItems(o)[0];
  const it = id ? item(id) : null;
  return it?.i ? { icon: it.i, iconName: it.n } : {};
}

function taskRow(t, opt) {
  const tr = trader(t.trader);
  const st = statusOf(t.id);
  const objs = t.objectives.filter((o) => !o.optional);
  const done = objs.filter((o) => objDone(t, o)).length;
  const tracked = isTracked(t.id);
  const isOpen = openTasks.has(t.id);
  let body = '';
  if (!opt.avail) {
    const undone = t.objectives.filter((o) => !objDone(t, o) && !o.optional).sort((a, b) => objHere(b, opt.ids) - objHere(a, opt.ids));
    const list = isOpen ? t.objectives : undone.slice(0, 3);
    body = `<div class="task-b">${list.map((o) => objRow(t, o, opt.ids)).join('')}${!isOpen && undone.length > 3 ? `<div class="task-more" data-act="expand" data-task="${t.id}">ещё ${undone.length - 3}…</div>` : ''}</div>`;
  }
  const maps = mapNames(t);
  return `<div class="task${tracked ? ' tracked' : ''}${opt.avail ? ' avail' : ''}" data-task="${t.id}">
    <div class="task-h" data-act="expand" data-task="${t.id}" title="${isOpen ? 'Свернуть' : 'Все условия'}">
      <span class="tnum${opt.n ? '' : ' none'}">${opt.n || '·'}</span>
      <div class="task-t"><div class="task-n">${esc(t.name)}</div><div class="task-m"><img src="${esc(tr.imageLink)}" alt="" loading="lazy">${esc(tr.name)} · ${esc(maps.slice(0, 2).join(', ') || 'любая карта')}${t.minPlayerLevel > 1 ? ` · ур. ${t.minPlayerLevel}` : ''}</div></div>
      ${st === 'active' && objs.length ? `<span class="task-p">${done}/${objs.length}</span>` : ''}
      ${camBtn(t.id, ui.raidMap)}
      <button class="ibtn star${tracked ? ' on' : ''}" data-act="track" data-task="${t.id}" title="${tracked ? 'Открепить' : 'Закрепить наверху'}">${tracked ? '<i class="ic ic-star"></i>' : '<i class="ic ic-star-o"></i>'}</button>
      <button class="ibtn" data-act="dossier" data-task="${t.id}" title="Открыть в досье"><i class="ic ic-dossier"></i></button>
    </div>${body}</div>`;
}

function bringHtml(groups) {
  const titles = { keys: 'Ключи', plant: 'Спрятать / отметить', use: 'Использовать', wear: 'Надеть / оружие', find: 'Найти на карте', fir: 'Найти в рейде для сдачи' };
  let html = '', count = 0;
  for (const [g, map] of Object.entries(groups)) {
    if (!map.size) continue;
    html += `<div class="grp static">${titles[g]}</div>`;
    for (const v of map.values()) {
      const it = item(v.id);
      count++;
      html += `<div class="bring"><img src="${esc(it.i || '')}" alt="" loading="lazy"><div class="bn"><b>${esc(it.n)}${v.alts > 0 ? ` <span class="tag">или ещё ${v.alts}</span>` : ''}</b><span>${esc([...v.why].join(', '))}</span></div><div class="bc">×${v.count}</div></div>`;
    }
  }
  return { html: html || '<div class="empty"><b>Ничего особенного</b>Ключи, маркеры, закладки и снаряжение для задач на этой карте появятся здесь.</div>', count };
}

function exitsHtml(m) {
  if (!m) return '';
  const by = (f) => (m.extracts || []).filter((e) => e.faction === f);
  const row = (e, color, note) => {
    const media = tmap.exitMedia(e);
    const img = media?.images?.[0];
    const req = [note, media?.requirements].filter(Boolean).join(' · ');
    return `<div class="exit" data-focus='${esc(JSON.stringify(e.position))}' ${img ? `data-peekimg="${esc(img.thumb)}" data-peekcap="${esc(e.name)}"` : ''} title="Показать на карте"><i style="background:${color}"></i><span>${esc(e.name)}${req ? `<small class="exit-req">${esc(req)}</small>` : ''}</span>${img ? '<i class="ic ic-cam exit-cam"></i>' : ''}</div>`;
  };
  const needSwitch = (e) => {
    const names = [...new Set((e.switches || []).map((id) => m.spots?.switches.find((s) => s.id === id)?.name).filter(Boolean))];
    return names.length ? `включить: ${names.join(', ')}` : e.switch ? 'нужен рубильник' : '';
  };
  const sec = (title, list, color, note) => (list.length ? `<div class="grp static">${title} · ${list.length}</div>` + list.map((e) => row(e, color, note?.(e))).join('') : '');
  return sec('ЧВК', by('pmc'), 'var(--ok)', needSwitch) + sec('Общие', by('shared'), 'var(--shared)', needSwitch)
    + sec('Дикие', by('scav'), 'var(--scav)', needSwitch) + sec('Переходы', (m.transits || []).map((e) => ({ ...e, name: e.description })), 'var(--text)') || '<div class="empty">Нет данных о выходах</div>';
}
$('#briefBody').addEventListener('click', (e) => { if (ui.brief === 'loot') { lootClick(e); return; } const r = e.target.closest('[data-focus]'); if (r) tmap.focusPoint(JSON.parse(r.dataset.focus)); });
$$('#briefTabs button').forEach((b) => b.addEventListener('click', () => { ui.brief = b.dataset.brief; saveUi(); render(); }));
$$('[data-fold]').forEach((b) => b.addEventListener('click', () => { ui.fold = [...new Set([...ui.fold, b.dataset.fold])]; saveUi(); render(); setTimeout(() => tmap.map?.invalidateSize(), 30); }));
$$('[data-unfold]').forEach((b) => b.addEventListener('click', () => { ui.fold = ui.fold.filter((x) => x !== b.dataset.unfold); saveUi(); render(); }));
$('#taskBody').addEventListener('mouseover', (e) => tmap.highlightTask(e.target.closest('.task')?.dataset.task || null));
$('#taskBody').addEventListener('mouseleave', () => tmap.highlightTask(null));
$('#mapFollow').addEventListener('change', (e) => {
  ui.follow = e.target.checked; saveUi();
  if (ui.follow) { const m = mapByLogId(S.state?.live?.map); if (m && defFor(m)) ui.raidMap = m.id; render(); }
});
$('#floorSeg').addEventListener('click', (e) => {
  const b = e.target.closest('[data-floor]'); if (!b) return;
  tmap.setFloor(b.dataset.floor);
});
$$('#styleSeg button').forEach((b) => b.addEventListener('click', () => {
  localStorage.setItem('mapStyle', b.dataset.style);
  tmap.setStyle(b.dataset.style);
  updateFloorUi(tmap.buildings.length);
  $$('#styleSeg button').forEach((x) => x.classList.toggle('on', x === b));
}));
// ---------- слои карты: частые — кнопками над картой, все — в панели «Все слои» ----------
// [ключ, название, включён по умолчанию, цвет, подсказка]
const LAYERS = [
  ['Задания', [['quests', 'Задачи', 1, 'var(--accent)', 'Точки активных квестов'], ['avail', 'Можно взять', 0, 'var(--dim)', 'Точки квестов, которые можно взять']]],
  ['Выходы', [['pmc', 'Выходы ЧВК', 1, 'var(--ok)'], ['scav', 'Выходы Диких', 0, 'var(--scav)'], ['transits', 'Переходы', 1, 'var(--text)', 'Переходы на другие карты'], ['switches', 'Рубильники', 0, SPOT_COLOR.switches, 'Рубильники и что они открывают']]],
  ['Угрозы', [['bosses', 'Боссы', 1, 'var(--bad)', 'Где появляются боссы и с каким шансом'], ['spawnPmc', 'Спавн ЧВК', 0, 'var(--ok)'], ['spawnScav', 'Спавн Диких', 0, 'var(--scav)'], ['snipers', 'Снайперы', 0, SPOT_COLOR.snipers], ['mines', 'Мины', 0, SPOT_COLOR.mines, 'Минные поля']]],
  ['Лут', [['loot', 'Предметы', 1, SPOT_COLOR.loot, 'Нужные и отмеченные предметы, список во вкладке «Лут»'], ['c-stash', 'Схроны', 0, SPOT_COLOR['c-stash'], 'Закопанные ящики и бочки'], ['c-safe', 'Сейфы и кассы', 0, SPOT_COLOR['c-safe']], ['c-weapon', 'Оружие и патроны', 0, SPOT_COLOR['c-weapon']],
    ['c-tech', 'Техника', 0, SPOT_COLOR['c-tech'], 'Системные блоки, инструменты, техснабжение'], ['c-med', 'Медицина', 0, SPOT_COLOR['c-med']], ['c-bag', 'Сумки', 0, SPOT_COLOR['c-bag'], 'Спортивные сумки и чемоданы'], ['c-clothes', 'Куртки и ящики', 0, SPOT_COLOR['c-clothes'], 'Здесь чаще всего лежат ключи'], ['c-body', 'Тела', 0, SPOT_COLOR['c-body']], ['c-crate', 'Прочие ящики', 0, SPOT_COLOR['c-crate']]]],
  ['Прочее', [['locks', 'Двери', 0, 'var(--warn)', 'Все запертые двери'], ['guns', 'Пулемёты и АГС', 0, SPOT_COLOR.guns], ['btr', 'Остановки БТР', 0, SPOT_COLOR.btr], ['marks', 'Свои метки', 1, SPOT_COLOR.marks, 'Правый клик по карте ставит метку'], ['labels', 'Названия', 1, 'var(--text)', 'Названия мест и выходов']]],
];
const ALL_LAYERS = LAYERS.flatMap(([, l]) => l);
const QUICK = ['quests', 'pmc', 'scav', 'loot', 'c-stash', 'bosses'];
for (const [k, , def] of ALL_LAYERS) { const saved = localStorage.getItem('layer-' + k); tmap.layersOn[k] = saved != null ? saved === '1' : !!def; }
const layerBtn = ([k, name, , color, hint], count) => `<button class="chip${tmap.layersOn[k] ? ' on' : ''}${count === 0 ? ' zero' : ''}" data-layer="${k}" style="--c:${color}" aria-pressed="${tmap.layersOn[k]}"${hint ? ` title="${esc(hint)}"` : ''}>${name}${count ? `<em>${count}</em>` : ''}</button>`;
$('#layerChips').innerHTML = QUICK.map((k) => layerBtn(ALL_LAYERS.find((l) => l[0] === k))).join('');
function setLayer(k, on) {
  tmap.setLayer(k, on);
  localStorage.setItem('layer-' + k, on ? '1' : '0');
  $$(`[data-layer="${k}"]`).forEach((b) => { b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
}
function layerCount(k) {
  const m = idx.map.get(ui.raidMap);
  if (!m) return null;
  if (k === 'pmc' || k === 'scav') return (m.extracts || []).filter((e) => e.faction === k || e.faction === 'shared').length;
  if (k === 'transits' || k === 'locks') return (m[k] || []).length;
  if (k === 'bosses') return new Set((m.bosses || []).filter((b) => b.name && b.spawnChance > 0).map((b) => b.name)).size;
  if (k === 'marks') return marksHere().length || null;
  if (k === 'loot') return lootPoints(ui.raidMap, ui.lootSel, ui.lootNeed).length;
  return tmap.spotCount(k);
}
function drawLayerPanel() {
  $('#layerPanel').innerHTML = LAYERS.map(([title, list]) => `<div class="lp-g"><h5>${title}</h5><div class="chips">${list.map((l) => layerBtn(l, layerCount(l[0]))).join('')}</div></div>`).join('')
    + '<div class="btnrow"><button class="btn sm" data-lall="default">По умолчанию</button><button class="btn sm" data-lall="off">Скрыть всё</button></div>';
}
$('#btnLayers').addEventListener('click', () => { const p = $('#layerPanel'); if (p.classList.contains('hidden')) drawLayerPanel(); p.classList.toggle('hidden'); });
document.addEventListener('mousedown', (e) => { if (!e.target.closest('#layerPanel, .hud-layers')) $('#layerPanel').classList.add('hidden'); });
for (const box of ['#layerChips', '#layerPanel']) $(box).addEventListener('click', (e) => {
  const all = e.target.closest('[data-lall]')?.dataset.lall;
  if (all) { for (const [k, , def] of ALL_LAYERS) setLayer(k, all === 'default' && !!def); return; }
  const b = e.target.closest('[data-layer]');
  if (b) setLayer(b.dataset.layer, !tmap.layersOn[b.dataset.layer]);
});

// ---------- PvP / PvE: цены, квесты и лут разные ----------
function syncMode() { $$('#modeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.mode === S.state?.dataInfo?.mode)); $('#modeSeg').dataset.tip = S.state?.settings?.gameMode === 'auto' ? 'База квестов, цен и лута. Сейчас режим берётся из логов игры' : 'База квестов, цен и лута. Режим выбран вручную, «Авто» — в настройках'; }
$('#modeSeg').addEventListener('click', async (e) => {
  const want = e.target.closest('[data-mode]')?.dataset.mode;
  if (!want || want === S.state?.dataInfo?.mode) return;
  // выбран тот же режим, что в логах, — возвращаемся к автоматическому
  const fromLogs = S.state.live.mode || S.state.profile.mode;
  toast(`Загружаю базу ${want === 'pve' ? 'PvE' : 'PvP'}…`);
  await api.setSettings({ gameMode: want === fromLogs ? 'auto' : want });
});

// ---------- вкладка «Лут» ----------
const itemWiki = new Map();
let lootQ = '';
function lootHtml() {
  if (!ui.lootItem) return lootListHtml(ui.raidMap, { tag: ui.lootTag, q: lootQ, sel: ui.lootSel, withNeed: ui.lootNeed });
  wantItemWiki(ui.lootItem);
  return lootCardHtml(ui.raidMap, ui.lootItem, { sel: ui.lootSel, wiki: itemWiki.get(ui.lootItem), mapKey: keyOfMap(ui.raidMap), maps: selectableMaps() });
}
function openLoot(id) {
  ui.brief = 'loot'; ui.lootItem = id;
  ui.fold = ui.fold.filter((x) => x !== 'dockLeft');
  saveUi(); render();
  $('#briefBody').scrollTop = 0;
  if (itemWiki.get(id)?.error) itemWiki.delete(id); // открыли заново — пробуем ещё раз
}
// описание мест: запрашивается, когда карточка на экране (в том числе открытая с прошлого запуска)
const itemWikiAsked = new Set();
function wantItemWiki(id) {
  if (itemWiki.has(id) || itemWikiAsked.has(id)) return;
  itemWikiAsked.add(id);
  api.getItemWiki(id).catch(() => ({ general: [], maps: {}, error: true })).then((w) => { itemWikiAsked.delete(id); itemWiki.set(id, w || { general: [], maps: {} }); render(); });
}
function selectLoot(id, on) {
  ui.lootSel = on ? [...new Set([...ui.lootSel, id])] : ui.lootSel.filter((x) => x !== id);
  if (on && !tmap.layersOn.loot) setLayer('loot', true);
  saveUi(); render();
}
function lootClick(e) {
  const d = (k) => e.target.closest(`[data-${k}]`)?.dataset[k];
  let v;
  if ((v = d('lsel'))) { selectLoot(v, !ui.lootSel.includes(v)); return; }
  if ((v = d('ltag'))) { ui.lootTag = v; lootQ = $('#lootSearch').value = ''; saveUi(); render(); return; }
  if (d('lback') != null) { ui.lootItem = null; saveUi(); render(); return; }
  if ((v = d('lfit'))) { if (!ui.lootSel.includes(v)) selectLoot(v, true); else if (!tmap.layersOn.loot) setLayer('loot', true); tmap.fitPoints(spotsOf(ui.raidMap, v)); return; }
  if ((v = d('lshot'))) { openGallery(itemWiki.get(ui.lootItem)?.maps?.[keyOfMap(ui.raidMap)]?.images.map((im) => ({ ...im, caption: im.caption || item(ui.lootItem).n })), Number(v)); return; }
  if ((v = d('lmap'))) { changeRaidMap(v); return; }
  if ((v = d('loot'))) openLoot(v);
}
$('#briefBody').addEventListener('change', (e) => { if (e.target.id === 'lootNeed') { ui.lootNeed = e.target.checked; saveUi(); render(); } });
$('#lootSearch').addEventListener('input', debounce((e) => { lootQ = e.target.value; render(); }, 120));
tmap.onLootClick = openLoot;

// ---------- свои метки: правый клик по карте ----------
let marks = {};
try { marks = JSON.parse(localStorage.getItem('marks') || '{}') || {}; } catch {}
const marksHere = () => marks[groupKey(ui.raidMap)] || [];
function saveMarks(list) {
  marks[groupKey(ui.raidMap)] = list;
  try { localStorage.setItem('marks', JSON.stringify(marks)); } catch {}
  tmap.drawMarks(list);
}
tmap.onContext = (p) => tmap.askMark(p);

// позиции этого рейда по скриншотам — тонкий след на карте
let trail = [], trailRaid = null;
$('#btnFit').addEventListener('click', () => tmap.fit());
// ряд слоёв может перенестись на вторую строку — левая панель встаёт под него
new ResizeObserver(([e]) => document.documentElement.style.setProperty('--hud-h', Math.round(e.contentRect.height) + 'px')).observe($('.hud-layers'));
// легенда: те же разметка и стили, что у значков на карте
const legendHtml = () => {
  const row = (icon, text) => `<div class="lgr"><i class="box">${icon}</i><span>${text}</span></div>`;
  // примеры — на настоящих картинках этой карты: маркер, первый ключ, первый босс с портретом
  const m = idx.map.get(ui.raidMap);
  const marker = item('5991b51486f77447b112d44f').i;
  const keyIcon = item((m?.locks || []).find((l) => item(l.key).i)?.key).i;
  const boss = (m?.bosses || []).find((b) => b.portrait && b.spawnChance > 0);
  const face = ICON.boss + (boss ? `<img src="${esc(boss.portrait)}" alt="">` : '');
  const acts = [['findQuestItem', 'найти'], ['plantItem', 'заложить'], ['mark', 'отметить'], ['visit', 'найти место'], ['shoot', 'убить']];
  return `<h4>Значки на карте</h4><div class="lg-grid">
    ${row(questPin('active', 3, 'mark', marker), 'Задание с предметом: в кружке — сам предмет, в углу — что с ним сделать, цифра — номер квеста в списке')}
    ${row(questPin('active', 2, 'visit'), 'Задание без предмета: в кружке — что сделать. Остриё — точное место')}
    ${row(questPin('tracked', 1, 'findQuestItem'), 'Закреплённый квест — светлый ободок, его название видно всегда')}
    ${row(questPin('done', 4, 'plantItem'), 'Условие уже выполнено')}
    ${row(questPin('avail', null, 'visit'), 'Квест можно взять — его место на этой карте')}
    ${row('<span class="lg-zone"></span>', 'Зона, где засчитывается условие')}
    <div class="lgr span2"><span class="lg-acts">${acts.map(([t, w]) => `<span>${glyphIcon(t)}${w}</span>`).join('')}</span></div>
    ${row(`<div class="mk-key need">${keyIcon ? `<img src="${esc(keyIcon)}" alt="">` : ''}<span class="mk-kl">${ICON.lock}</span></div>`, 'Дверь: картинка ключа от неё. Янтарная — ключ нужен для квеста')}
    ${row(`<div class="mk-boss main" style="position:static;transform:none"><span class="mk-bf">${face}</span></div>`, 'Босс: портрет, имя и шанс. Маленькие портреты — другие места появления')}
    ${row(`<div class="mk-x pmc">${ICON.exit}</div>`, 'Выход ЧВК, название рядом')}
    ${row(`<div class="mk-x scav">${ICON.exit}</div>`, 'Выход Диких')}
    ${row(`<div class="mk-x shared">${ICON.exit}</div>`, 'Общий выход')}
    ${row(`<div class="mk-tr">${ICON.transit}</div>`, 'Переход на другую карту')}
    ${row(`<div class="mk-sp pmc">${ICON.spawn}</div>`, 'Спавн ЧВК (Диких — песочный)')}
    ${row('<span class="lg-floor"></span>', 'Выбранный этаж, остальные приглушены')}
    ${row(`<div class="mk-loot need"><img src="${esc(item('59faff1d86f7746c51718c9c').i || '')}" alt=""></div>`, 'Здесь появляется предмет. Янтарная рамка — он нужен для квеста или убежища')}
    ${['c-stash', 'switches', 'snipers', 'marks'].map((k) => row(`<div class="${k === 'marks' ? 'mk-m' : 'mk-i'}" style="--c:${SPOT_COLOR[k]}">${SPOT_ICON[k]}</div>`, { 'c-stash': 'Схрон', switches: 'Рубильник', snipers: 'Снайпер', marks: 'Твоя метка' }[k])).join('')}
  </div><div class="lg-foot">Приблизь карту — у меток появятся названия квестов. Клик по метке — карточка квеста, клик по зданию — этаж выше, правый клик — ниже. Правый клик по карте ставит свою метку (внутри здания — с Shift).</div>`;
};
$('#btnLegend').addEventListener('click', () => {
  const lg = $('#legend');
  if (lg.classList.contains('hidden')) lg.innerHTML = legendHtml();
  lg.classList.toggle('hidden');
});
document.addEventListener('mousedown', (e) => { if (!e.target.closest('#legend, #btnLegend')) $('#legend').classList.add('hidden'); });
$('#btnMe').addEventListener('click', () => {
  if (tmap.me) tmap.focusPoint(tmap.me);
  else toast(S.state?.settings?.screenshotsEnabled ? 'Сделай скриншот в игре (Print Screen) — позиция появится на карте' : 'Включи «Позиция по скриншотам» в настройках');
});

function focusObjective(taskId, objId) {
  const t = idx.task.get(taskId);
  const o = t?.objectives.find((x) => x.id === objId);
  if (!o) return;
  const pts = [...(o.zones || []).map((z) => z.map), ...(o.possibleLocations || []).map((l) => l.map)];
  if (!pts.some((id) => sameMapIds(ui.raidMap).has(id))) {
    const target = pts.map((id) => idx.map.get(id)).find((m) => m && defFor(m));
    if (target) { ui.raidMap = target.id; ui.follow = false; saveUi(); toast(`Карта: ${target.name} (следование за игрой выключено)`); }
  }
  if (!['active', 'available'].includes(statusOf(taskId))) toast('Квест не активен — на карте показываются точки активных квестов');
  pendingFocus = () => {
    if (!tmap.focusObjective(objId)) {
      const here = sameMapIds(ui.raidMap);
      const p = (o.zones || []).find((z) => here.has(z.map))?.position || (o.possibleLocations || []).find((l) => here.has(l.map))?.positions?.[0];
      if (p) tmap.focusPoint(p);
    }
  };
  if (ui.compact) api.win('compact');
  if (ui.view !== 'raid') setView('raid'); else render();
}

tmap.onPopupAction = async (d) => {
  // «сделано» и по галочке, и по полному счётчику — состояние берём с самой кнопки
  if (d.act === 'toggleObj') { await api.toggleObjective(d.id, d.done !== '1'); tmap.map?.closePopup(); }
  if (d.act === 'markAdd') {
    const text = $('#markText')?.value.trim() || '';
    saveMarks([...marksHere(), { id: `${Date.now()}`, x: Number(d.x), z: Number(d.z), text: text.slice(0, 60) }]);
    if (!tmap.layersOn.marks) setLayer('marks', true);
    tmap.map?.closePopup();
  }
  if (d.act === 'markDel') { tmap.map?.closePopup(); saveMarks(marksHere().filter((x) => x.id !== d.id)); }
  if (d.act === 'openTask') { ui.qSel = d.id; ui.qStatus = 'all'; saveUi(); setView('dossier'); }
  if (d.act === 'shots') openLightbox(d.id, 0, ui.raidMap);
};

// ---------------------------------------------------------------- данные с вики: подсказки, сюжетные главы, ивенты
let extras = { hints: {}, quests: [] };
api.getExtras?.().then((x) => { if (x) { extras = x; render(); } });
api.onExtras?.((x) => { if (x) { extras = x; render(); } });
const hintsOf = (id) => extras.hints?.[id] || null;
function hintsHtml(t) {
  const h = hintsOf(t.id);
  if (!h) return '';
  const pve = S.state?.dataInfo?.mode === 'pve' ? (h.pve || []) : [];
  const list = [...(h.requirements || []).map((x) => 'Требование: ' + x), ...(h.details || []), ...pve.map((x) => 'PvE: ' + x)];
  return list.length ? `<div class="dt-sec"><div class="panel-title">Подсказки с вики</div><ul class="hints">${list.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : '';
}
// отметки шагов сюжета: в логи игры они не пишутся, храним у себя
let storyDone = {};
try { storyDone = JSON.parse(localStorage.getItem('story-done') || '{}'); } catch {}
const saveStory = () => { try { localStorage.setItem('story-done', JSON.stringify(storyDone)); } catch {} };
const storyPct = (q) => { const o = q.objectives.filter((x) => !x.optional); return o.length ? o.filter((x) => storyDone[q.id + ':' + x.id]).length / o.length : 0; };
function renderStoryDetail(q) {
  if (!q) { setHtml($('#qDetail'), '<div class="dt-empty"><div><span class="glyph big"></span><br><br>Выбери главу в списке</div></div>'); return; }
  const done = (o) => !!storyDone[q.id + ':' + o.id];
  const objs = q.objectives.map((o) => `<div class="obj${done(o) ? ' done' : ''}"><div class="ocheck" data-act="sobj" data-q="${esc(q.id)}" data-o="${esc(o.id)}" title="${done(o) ? 'Снять отметку' : 'Отметить выполненным'}"></div>
    <div class="otext">${esc(o.text)}${o.optional ? ' <span class="oopt">(необязательно)</span>' : ''}${o.count > 1 ? ` <span class="oopt">×${o.count}</span>` : ''}${(o.details || []).map((d) => `<span class="ohint">${esc(d)}</span>`).join('')}</div></div>`).join('');
  const kind = q.category === 'story' ? 'Сюжетная глава' : `Ивент${q.eventName ? ' · ' + q.eventName : ''}`;
  setHtml($('#qDetail'), `
    <div class="dt-head"><span class="glyph big"></span>
      <div class="dt-title"><h2>${esc(q.name)}</h2>
        <div class="dt-meta">${esc(kind)}${q.maps?.length ? ' · ' + esc(q.maps.join(', ')) : ''} <span class="tag story">${q.category === 'story' ? 'сюжет' : 'ивент'}</span></div>
        <div class="dt-actions">${q.wikiUrl ? `<a class="btn sm" href="${esc(q.wikiUrl)}" data-ext style="display:inline-flex;align-items:center"><i class="ic ic-book"></i>Вики</a>` : ''}</div>
        <div class="note">Шаги отмечаются вручную: в логах игры сюжетных глав нет. Текст — с английской вики.</div>
      </div></div>
    <div class="dt-sec"><div class="panel-title">Шаги · ${Math.round(storyPct(q) * 100)}%</div><div class="dt-obj">${objs}</div></div>
    ${q.guide ? `<div class="dt-sec"><div class="panel-title">Как пройти</div><div class="guide">${esc(q.guide)}</div></div>` : ''}
    ${q.rewards?.xp || q.rewards?.items?.length ? `<div class="dt-sec"><div class="panel-title">Награда</div><div class="rewards">${q.rewards.xp ? `<span class="tag">${fmt(q.rewards.xp)} опыта</span>` : ''}${(q.rewards.items || []).map((x) => `<span class="tag">${esc(x)}</span>`).join('')}</div></div>` : ''}
    <div class="attrib">Источник: ${esc(extras.source || 'Escape from Tarkov Wiki')}</div>`);
}
$('#qDetail').addEventListener('click', (e) => {
  const c = e.target.closest('[data-act="sobj"]');
  if (!c) return;
  const k = c.dataset.q + ':' + c.dataset.o;
  if (storyDone[k]) delete storyDone[k]; else storyDone[k] = 1;
  saveStory(); render();
});

// карточка квеста на карте: квест целиком — это условие выделено, остальные ниже, подсказки с вики
tmap.questCard = (p) => {
  const t = idx.task.get(p.taskId);
  if (!t) return null;
  const tr = trader(t.trader);
  const objs = t.objectives.map((o) => {
    const cls = o.id === p.objectiveId ? ' here' : objDone(t, o) ? ' done' : '';
    return `<div class="qc-o${cls}"><i></i><div>${esc(objText(o))}${objCount(o) ? ` · ${objProgress(t, o)}/${objCount(o)}` : ''}</div></div>`;
  }).join('');
  const h = hintsOf(t.id);
  const hints = (h?.details || []).slice(0, 3).map((d) => `<div class="qc-o"><i></i><div><small>${esc(d)}</small></div></div>`).join('');
  const shotsN = shotsOn(t.id, ui.raidMap).length;
  return `<div class="qc"><div class="qc-h"><img src="${esc(tr.imageLink)}" alt=""><div class="qc-t"><b>${esc(t.name)}</b><span>${esc(tr.name)}${t.minPlayerLevel > 1 ? ` · ур. ${t.minPlayerLevel}` : ''} · ${esc(ST_LABEL[statusOf(t.id)] || '')}</span></div></div>
    <div class="qc-objs">${objs}${hints}</div>
    <div class="btnrow">${p.avail ? '<span class="tag st-available">можно взять</span>' : `<button class="btn sm accent" data-act="toggleObj" data-done="${p.done ? 1 : 0}" data-id="${esc(p.objectiveId)}">${p.done ? 'Снять отметку' : 'Выполнено'}</button>`}
      ${shotsN ? `<button class="btn sm" data-act="shots" data-id="${esc(t.id)}">Фото места · ${shotsN}</button>` : ''}
      <button class="btn sm" data-act="openTask" data-id="${esc(t.id)}">В досье</button></div></div>`;
};

// ---------------------------------------------------------------- ДОСЬЕ
const STATUSES = [['active', 'Активные'], ['tracked', 'Закреплённые'], ['available', 'Можно взять'], ['locked', 'Закрытые'], ['complete', 'Выполненные'], ['all', 'Все квесты'], ['story', 'Сюжет и ивенты']];
const stOk = (t) => ui.qStatus === 'all' || (ui.qStatus === 'tracked' ? isTracked(t.id) : statusOf(t.id) === ui.qStatus);
function renderDossier() {
  const q = ui.qSearch.trim().toLowerCase();
  if (document.activeElement !== $('#qSearch')) $('#qSearch').value = ui.qSearch;
  $('#qKappa').checked = ui.qKappa; $('#qLk').checked = ui.qLk; $('#qSort').value = ui.qSort;
  const mapOpts = '<option value="">Все карты</option>' + selectableMaps().map((m) => `<option value="${m.id}">${esc(m.name)}</option>`).join('');
  if ($('#qMap')._o !== mapOpts) { $('#qMap').innerHTML = mapOpts; $('#qMap')._o = mapOpts; }
  $('#qMap').value = ui.qMap;

  const base = S.data.tasks.filter((t) => (!ui.qMap || taskOnMap(t, ui.qMap)) && (!ui.qKappa || t.kappaRequired) && (!ui.qLk || t.lightkeeperRequired) && (!q || t._hay.includes(q)));
  const sc = {};
  for (const t of base) {
    const s = statusOf(t.id); sc[s] = (sc[s] || 0) + 1; sc.all = (sc.all || 0) + 1;
    if (isTracked(t.id)) sc.tracked = (sc.tracked || 0) + 1;
  }
  sc.story = (extras.quests || []).filter((x) => !q || x.name.toLowerCase().includes(q)).length;
  setHtml($('#qStatusList'), STATUSES.map(([k, l]) => `<button class="fitem${ui.qStatus === k ? ' on' : ''}" data-st="${k}"><span>${l}</span><em>${sc[k] || 0}</em></button>`).join(''));
  const tc = new Map();
  for (const t of base) if (stOk(t)) tc.set(t.trader, (tc.get(t.trader) || 0) + 1);
  const trs = S.data.traders.filter((t) => S.data.tasks.some((x) => x.trader === t.id));
  setHtml($('#qTraderList'), `<button class="fitem${!ui.qTrader ? ' on' : ''}" data-tr=""><span>Все торговцы</span></button>` +
    trs.map((t) => `<button class="fitem${ui.qTrader === t.id ? ' on' : ''}${tc.get(t.id) ? '' : ' zero'}" data-tr="${t.id}"><img src="${esc(t.imageLink)}" alt="" loading="lazy"><span>${esc(t.name)}</span><em>${tc.get(t.id) || 0}</em></button>`).join(''));

  // сюжетные главы и ивенты — свой список (данные вики, отметки вручную)
  if (ui.qStatus === 'story') {
    const sq = (extras.quests || []).filter((x) => !q || x.name.toLowerCase().includes(q));
    $('#qListTitle').textContent = 'Сюжет и ивенты';
    $('#qListCount').textContent = `${sq.length}`;
    if (!sq.some((x) => x.id === ui.qSel)) ui.qSel = sq[0]?.id || null;
    setHtml($('#qList'), sq.map((x) => {
      const pct = Math.round(storyPct(x) * 100);
      return `<div class="qrow${ui.qSel === x.id ? ' on' : ''}" data-task="${esc(x.id)}"><span class="glyph"></span>
      <div class="qr-t"><div class="qr-n">${esc(x.name)}</div><div class="qr-m">${x.category === 'story' ? 'Сюжетная глава' : 'Ивент'}${x.maps?.length ? ' · ' + esc(x.maps[0]) : ''}</div></div>
      ${pct ? `<span class="qr-p${pct === 100 ? ' full' : ''}">${pct}%</span>` : ''}</div>`;
    }).join('') || '<div class="empty"><b>Пусто</b>Данные вики ещё не загружены</div>');
    renderStoryDetail(sq.find((x) => x.id === ui.qSel));
    return;
  }
  const sorters = {
    trader: (a, b) => byTrader(a, b) || (a.minPlayerLevel || 0) - (b.minPlayerLevel || 0),
    level: (a, b) => (a.minPlayerLevel || 0) - (b.minPlayerLevel || 0) || byTrader(a, b),
    map: (a, b) => (mapNames(a)[0] || 'я').localeCompare(mapNames(b)[0] || 'я', 'ru') || byTrader(a, b),
    progress: (a, b) => taskPct(b) - taskPct(a) || byTrader(a, b),
  };
  const list = base.filter((t) => stOk(t) && (!ui.qTrader || t.trader === ui.qTrader)).sort(sorters[ui.qSort] || sorters.trader);
  $('#qListTitle').textContent = (STATUSES.find(([k]) => k === ui.qStatus) || [null, 'Квесты'])[1];
  $('#qListCount').textContent = `${list.length}`;
  if (!ui.qSel || !idx.task.get(ui.qSel)) ui.qSel = list[0]?.id || null;
  const shown = list.slice(0, 400);
  setHtml($('#qList'), shown.length ? shown.map((t) => {
    const st = statusOf(t.id);
    const pct = Math.round(taskPct(t) * 100);
    return `<div class="qrow${ui.qSel === t.id ? ' on' : ''}" data-task="${t.id}"><img src="${esc(trader(t.trader).imageLink)}" alt="" loading="lazy">
      <div class="qr-t"><div class="qr-n">${isTracked(t.id) ? '<span class="star-on"><i class="ic ic-star"></i></span> ' : ''}${esc(t.name)}</div><div class="qr-m"><i class="dot ${st}"></i>${esc(trader(t.trader).name)} · ${esc(mapNames(t)[0] || 'любая карта')}${t.minPlayerLevel > 1 ? ` · ур. ${t.minPlayerLevel}` : ''}</div></div>
      ${st === 'active' && t.objectives.length ? `<span class="qr-p${pct === 100 ? ' full' : ''}" title="Условий выполнено: ${pct}%">${t.objectives.filter((o) => !o.optional && objDone(t, o)).length}/${t.objectives.filter((o) => !o.optional).length}</span>` : ''}</div>`;
  }).join('') : `<div class="empty"><b>Пусто</b>${ui.qStatus === 'active' ? 'Активные квесты появляются сами, когда берёшь их в игре. Взятые до установки — отметь «Уже взят» во вкладке «Можно взять».' : 'Измени фильтры или поиск'}</div>`);
  renderQuestDetail(idx.task.get(ui.qSel));
}
function selectQuest(id) { ui.qSel = id; saveUi(); render(); }
$('#qList').addEventListener('click', (e) => { const r = e.target.closest('.qrow'); if (r) selectQuest(r.dataset.task); });
$('#qStatusList').addEventListener('click', (e) => { const b = e.target.closest('[data-st]'); if (b) { ui.qStatus = b.dataset.st; ui.qSel = null; saveUi(); render(); } });
$('#qTraderList').addEventListener('click', (e) => { const b = e.target.closest('[data-tr]'); if (b) { ui.qTrader = b.dataset.tr; ui.qSel = null; saveUi(); render(); } });
$('#qMap').addEventListener('change', (e) => { ui.qMap = e.target.value; ui.qSel = null; saveUi(); render(); });
$('#qSort').addEventListener('change', (e) => { ui.qSort = e.target.value; saveUi(); render(); });
$('#qKappa').addEventListener('change', (e) => { ui.qKappa = e.target.checked; saveUi(); render(); });
$('#qLk').addEventListener('change', (e) => { ui.qLk = e.target.checked; saveUi(); render(); });
$('#qSearch').addEventListener('input', debounce((e) => { ui.qSearch = e.target.value; ui.qSel = null; render(); }, 120));

const wikiAsked = new Set();
function renderQuestDetail(t) {
  if (!t) { setHtml($('#qDetail'), '<div class="dt-empty"><div><span class="glyph big"></span><br><br>Выбери квест в списке</div></div>'); return; }
  if (!S.wiki.has(t.id) && t.wikiLink && !wikiAsked.has(t.id)) {
    wikiAsked.add(t.id);
    api.getWiki(t.id).then((d) => { if (d) { S.wiki.set(t.id, d); render(); } });
  }
  const st = statusOf(t.id);
  const info = statusInfo(t.id);
  const tr = trader(t.trader);
  const tracked = isTracked(t.id);
  const w = S.wiki.get(t.id);
  const maps = mapNames(t);
  const tags = [
    `<span class="tag st-${st}">${ST_LABEL[st]}</span>`,
    t.factionName && t.factionName !== 'Any' ? `<span class="tag${info.otherFaction ? ' bad' : ''}">${esc(t.factionName)}</span>` : '',
    t.kappaRequired ? '<span class="tag kappa">Каппа</span>' : '', t.lightkeeperRequired ? '<span class="tag lk">Смотритель</span>' : '',
    info.levelLocked ? `<span class="tag bad">нужен ур. ${t.minPlayerLevel}</span>` : '',
  ].join('');
  const prev = (t.taskRequirements || []).map((r) => idx.task.get(idOf(r.task))).filter(Boolean);
  const next = (idx.next.get(t.id) || []).map((id) => idx.task.get(id)).filter(Boolean);
  const qlink = (x) => `<button class="qlink" data-sel="${x.id}"><i class="${statusOf(x.id)}"></i>${esc(x.name)}</button>`;
  const rew = [];
  if (t.experience) rew.push(`<span class="tag">${fmt(t.experience)} опыта</span>`);
  for (const r of t.finishRewards?.items || []) { const it = item(r.item); rew.push(`<span class="oitem"><img src="${esc(it.i || '')}" alt="" loading="lazy">${esc(it.s || it.n)} ×${fmt(r.count)}</span>`); }
  const src = info.src === 'log' ? 'статус — по логам игры' : info.src === 'manual' ? 'статус отмечен вручную' : info.src === 'implied' ? 'выполнен по цепочке' : '';
  const multi = taskMapKeys(t).size > 1; // условия на разных картах — подписываем, с какой карты снимок
  const gallery = w?.images?.length
    ? `<div class="gallery">${w.images.map((im, i) => `<div class="shot" data-act="shots" data-id="${t.id}" data-i="${i}" title="${esc(im.caption)}"><img src="${esc(im.thumb)}" alt="" loading="lazy"><span>${multi && im.map ? `<b>${esc(keyName(im.map))}</b> · ` : ''}${esc(im.caption)}</span></div>`).join('')}</div>`
    : `<div class="note">${!t.wikiLink ? 'У квеста нет страницы на вики.' : w ? 'На вики для этого квеста есть только карта — фото самого места нет. Точка уже отмечена на нашей карте.' : 'Загружаю фото места с вики…'}</div>`;
  setHtml($('#qDetail'), `
    <div class="dt-head"><img class="portrait" src="${esc(tr.imageLink)}" alt="">
      <div class="dt-title"><h2>${esc(t.name)}</h2>
        <div class="dt-meta">${esc(tr.name)} · ${esc(maps.join(', ') || 'любая карта')}${t.minPlayerLevel > 1 ? ` · с ${t.minPlayerLevel} ур.` : ''} ${tags}</div>
        <div class="dt-actions">
          ${st !== 'complete' && st !== 'failed' ? `<button class="btn sm${tracked ? ' accent' : ''}" data-act="track" data-task="${t.id}">${tracked ? '<i class="ic ic-star"></i>Закреплён' : '<i class="ic ic-star-o"></i>Закрепить'}</button>` : ''}
          ${st !== 'active' && st !== 'complete' ? `<button class="btn sm" data-act="status" data-st="active" data-task="${t.id}" title="Если квест уже взят, но этого нет в логах">Уже взят</button>` : ''}
          ${st !== 'complete' ? `<button class="btn sm" data-act="status" data-st="complete" data-task="${t.id}">Выполнен</button>` : ''}
          ${st === 'locked' || st === 'available' ? `<button class="btn sm" data-act="chain" data-task="${t.id}">Предыдущие выполнены</button>` : ''}
          ${info.src === 'manual' ? `<button class="btn sm" data-act="status" data-st="" data-task="${t.id}">Отменить отметку</button>` : ''}
          ${t.wikiLink ? `<a class="btn sm" href="${esc(t.wikiLink)}" data-ext style="display:inline-flex;align-items:center">Вики ↗</a>` : ''}
        </div>
        ${src ? `<div class="note">${src}</div>` : ''}
      </div></div>
    <div class="dt-sec"><div class="panel-title">Условия</div><div class="dt-obj">${t.objectives.map((o) => objRow(t, o, null)).join('')}</div></div>
    ${hintsHtml(t)}
    <div class="dt-sec"><div class="panel-title">Фото места</div>${gallery}
      ${w?.guide ? `<div class="guide" style="margin-top:8px">${esc(w.guide)}</div>` : ''}
      ${w?.images?.length || w?.guide ? '<div class="attrib">Источник: Escape from Tarkov Wiki (escapefromtarkov.fandom.com), CC BY-SA</div>' : ''}</div>
    ${prev.length || next.length ? `<div class="dt-sec"><div class="panel-title">Цепочка</div>
      ${prev.length ? `<div class="chain"><span class="note" style="margin:0">после:</span>${prev.map(qlink).join('')}</div>` : ''}
      ${next.length ? `<div class="chain" style="margin-top:6px"><span class="note" style="margin:0">открывает:</span>${next.map(qlink).join('')}</div>` : ''}</div>` : ''}
    ${rew.length ? `<div class="dt-sec"><div class="panel-title">Награда</div><div class="rewards">${rew.join('')}</div></div>` : ''}
  `);
}
$('#qDetail').addEventListener('click', (e) => { const b = e.target.closest('[data-sel]'); if (b) { ui.qSel = b.dataset.sel; ui.qStatus = 'all'; saveUi(); render(); } });

// ---------------------------------------------------------------- УБЕЖИЩЕ
function skillName(id) { return S.data.skills?.find((s) => s.id === id)?.name || id; }
function fmtTime(sec) { const h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60); return h ? `${h} ч${m ? ' ' + m + ' мин' : ''}` : `${m} мин`; }
function renderBase() {
  const order = { ready: 0, open: 1, blocked: 2, max: 3 };
  const withState = S.data.hideout.map((s) => ({ s, st: stationState(s) })).sort((a, b) => order[a.st.state] - order[b.st.state] || a.s.name.localeCompare(b.s.name, 'ru'));
  if (!ui.station || !idx.station.get(ui.station)) ui.station = withState[0]?.s.id;
  setHtml($('#baseTiles'), withState.map(({ s, st }) => {
    const max = maxLevel(s);
    // клик по делению: отметить построенный уровень (повторный клик по текущему — на уровень ниже)
    const pips = Array.from({ length: max + 1 }, (_, i) => `<button class="pip${i === 0 ? ' zero' : ''}${i <= st.lvl && i > 0 ? ' on' : ''}" data-act="hlvl" data-station="${s.id}" data-lvl="${i === st.lvl && i > 0 ? i - 1 : i}" title="${i === 0 ? 'Не построено' : `Построен уровень ${i}`}">${i}</button>`).join('');
    const sub = st.state === 'max' ? 'максимум' : st.state === 'blocked' ? `ур. ${st.lvl + 1}: нужен другой модуль` : `ур. ${st.lvl + 1}: предметы ${st.have}/${st.total}`;
    return `<div class="tile ${st.state}${ui.station === s.id ? ' on' : ''}" data-station="${s.id}"><div class="tile-top"><img src="${esc(s.imageLink || '')}" alt="" loading="lazy"><span class="tile-name">${esc(s.name)}</span><i class="tile-state"></i></div>
      <div class="pips">${pips}</div><div class="tile-sub">${sub}</div></div>`;
  }).join(''));
  const s = idx.station.get(ui.station);
  if (!s) return;
  const lvl = built(s.id);
  const lv = s.levels.map((l) => {
    const isDone = l.level <= lvl, isNext = l.level === lvl + 1;
    const lines = [];
    for (const r of l.stationLevelRequirements) { const ok = built(r.station) >= r.level; lines.push(`<div class="req ${isDone ? '' : ok ? 'ok' : 'no'}">${ok ? '✓' : '•'} ${esc(idx.station.get(r.station)?.name || '?')} — ур. ${r.level}</div>`); }
    for (const r of l.traderRequirements) lines.push(`<div class="req">• ${esc(trader(r.trader).name)} — ${r.requirementType === 'reputation' ? 'репутация' : 'уровень'} ${r.value}</div>`);
    for (const r of l.skillRequirements) lines.push(`<div class="req">• Умение ${esc(skillName(r.name))} — ${r.level}</div>`);
    if (l.constructionTime) lines.push(`<div class="req">Строится ${fmtTime(l.constructionTime)}</div>`);
    const items = l.itemRequirements.map((r) => {
      const it = item(r.item), h = owned(r.item), money = MONEY.has(r.item);
      return `<div class="ritem${!money && h >= r.count ? ' have' : ''}" title="${esc(it.n)}"><img src="${esc(it.i || '')}" alt="" loading="lazy"><div class="rn"><b>${esc(it.s || it.n)}</b>${money ? fmt(r.count) : `${h}/${r.count}`}${r.fir ? ' <span class="tag fir">FiR</span>' : ''}</div>
        ${money || isDone ? '' : `<div class="step"><button data-act="own" data-id="${r.item}" data-d="1">+</button><button data-act="own" data-id="${r.item}" data-d="-1">−</button></div>`}</div>`;
    }).join('');
    return `<div class="lvl${isDone ? ' done' : ''}${isNext ? ' next' : ''}"><div class="lvl-h"><b>Уровень ${l.level}</b><span>${isDone ? 'построен' : isNext ? 'следующий' : ''}</span>
      ${isNext ? `<button class="btn sm accent" data-act="hlvl" data-station="${s.id}" data-lvl="${l.level}">Построил</button>` : ''}</div>${lines.join('')}${isDone ? '' : `<div class="reqitems">${items}</div>`}</div>`;
  }).join('');
  setHtml($('#baseDetail'), `<div class="dt-head"><img class="portrait" src="${esc(s.imageLink || '')}" alt="" style="object-fit:contain;padding:6px">
    <div class="dt-title"><h2>${esc(s.name)}</h2><div class="dt-meta">построено: ${lvl} из ${maxLevel(s)}</div></div></div><div class="lvls">${lv}</div>`);
}
$('#baseTiles').addEventListener('click', (e) => { if (e.target.closest('[data-act]')) return; const t = e.target.closest('[data-station]'); if (t) { ui.station = t.dataset.station; saveUi(); render(); } });

// ---------------------------------------------------------------- СКЛАД
let itemIndex = null;
// одинаковые источники — одной строкой с количеством («Квест — закладка ×3»)
const srcList = (list) => { const m = new Map(); for (const s of list) m.set(s, (m.get(s) || 0) + 1); return [...m].map(([s, n]) => (n > 1 ? `${s} ×${n}` : s)); };
const priceCell = (it) => `${it.p ? `барахолка <b>${fmt(it.p)}</b>` : ''}${it.b?.p ? `<br>${esc(it.b.t)} <b>${fmt(it.b.p)}</b>` : ''}`;
function renderStash() {
  $$('#iQuestSeg button').forEach((b) => b.classList.toggle('on', b.dataset.iq === ui.iQuest));
  $$('#iHideSeg button').forEach((b) => b.classList.toggle('on', b.dataset.ih === ui.iHide));
  $('#iFir').checked = ui.iFir; $('#iHideDone').checked = ui.iHideDone;
  if (document.activeElement !== $('#iSearch')) $('#iSearch').value = ui.iSearch;
  const q = ui.iSearch.trim().toLowerCase();
  let list = neededItems({ quests: ui.iQuest, hideout: ui.iHide });
  const all = list.length;
  let left = 0, cost = 0, firLeft = 0;
  for (const x of list) {
    if (x.key.startsWith('obj:') || MONEY.has(x.id)) continue;
    const miss = Math.max(0, x.count - owned(x.key));
    if (miss) { left++; cost += miss * (item(x.id).p || 0); if (x.fir) firLeft++; }
  }
  if (ui.iFir) list = list.filter((x) => x.fir);
  if (ui.iHideDone) list = list.filter((x) => x.key.startsWith('obj:') || MONEY.has(x.id) || owned(x.key) < x.count);
  if (q) list = list.filter((x) => (x.label || item(x.id).n).toLowerCase().includes(q) || (item(x.id).s || '').toLowerCase().includes(q));
  list.sort((a, b) => (MONEY.has(a.id) - MONEY.has(b.id)) || b.sources.length - a.sources.length || b.count - a.count);
  $('#stashCaption').textContent = 'Отмечай «+», когда кладёшь предмет в схрон. Счётчики общие с «Убежищем».';
  setHtml($('#stashSummary'), [
    `<div class="stat"><b>${all}</b><span>позиций нужно</span></div>`,
    `<div class="stat"><b>${left}</b><span>ещё не собрано</span></div>`,
    `<div class="stat"><b>${firLeft}</b><span>из них найти в рейде (FiR)</span></div>`,
    `<div class="stat"><b>${fmt(cost)} ₽</b><span>докупить всё на барахолке</span></div>`,
  ].join(''));
  const rows = list.slice(0, 300).map((x) => {
    const it = item(x.id), money = MONEY.has(x.id), grp = x.key.startsWith('obj:');
    const have = grp ? null : owned(x.key);
    const src = srcList(x.sources);
    const cnt = grp ? `<div class="cnt"><b>×${x.count}</b></div>` : money ? `<div class="cnt"><b>${fmt(x.count)}</b></div>`
      : `<div class="cnt"><button data-act="own" data-id="${x.key}" data-d="-1">−</button><b>${have}<small>/${x.count}</small></b><button data-act="own" data-id="${x.key}" data-d="1">+</button><button data-act="own" data-id="${x.key}" data-set="${x.count}" title="Собрано всё">✓</button></div>`;
    return `<div class="tr${have != null && !money && have >= x.count ? ' have' : ''}"><img src="${esc(it.i || '')}" alt="" loading="lazy">
      <div class="nm"><b title="${esc(x.label || it.n)}">${esc(x.label || it.n)}</b>${x.fir ? '<span class="tag fir">FiR</span>' : ''}</div>${cnt}
      <div class="src" title="${esc(src.join('\n'))}">${esc(src.slice(0, 3).join(' · '))}${src.length > 3 ? ` · ещё ${src.length - 3}` : ''}</div>
      <div class="pr">${priceCell(it)}</div></div>`;
  });
  let extra = '';
  if (q.length >= 2 && list.length < 6) {
    if (!itemIndex) itemIndex = Object.entries(S.data.items).map(([id, it]) => [id, `${it.n} ${it.s}`.toLowerCase(), it]);
    const more = itemIndex.filter(([id, hay]) => hay.includes(q) && !list.some((x) => x.id === id)).slice(0, 20);
    if (more.length) extra = '<div class="tr th"><span></span><span>Сейчас не нужны</span><span></span><span>Ещё понадобится</span><span>Цена, ₽</span></div>' + more.map(([id, , it]) => {
      const used = S.data.tasks.filter((t) => statusOf(t.id) !== 'complete' && t.objectives.some((o) => objItems(o).includes(id))).map((t) => t.name);
      return `<div class="tr"><img src="${esc(it.i || '')}" alt="" loading="lazy"><div class="nm"><b>${esc(it.n)}</b></div><div></div><div class="src">${esc(used.slice(0, 3).join(', ') || 'можно продавать')}</div><div class="pr">${priceCell(it)}</div></div>`;
    }).join('');
  }
  setHtml($('#stashTable'), (rows.length ? '<div class="tr th"><span></span><span>Предмет</span><span>Собрано</span><span>Для чего</span><span>Цена, ₽</span></div>' + rows.join('')
    : `<div class="empty"><b>${q ? 'Ничего не найдено' : 'Всё собрано'}</b>${q ? '' : 'Или нет активных квестов — включи «все невыполненные».'}</div>`) + extra);
}
$$('#iQuestSeg button').forEach((b) => b.addEventListener('click', () => { ui.iQuest = b.dataset.iq; saveUi(); render(); }));
$$('#iHideSeg button').forEach((b) => b.addEventListener('click', () => { ui.iHide = b.dataset.ih; saveUi(); render(); }));
$('#iFir').addEventListener('change', (e) => { ui.iFir = e.target.checked; saveUi(); render(); });
$('#iHideDone').addEventListener('change', (e) => { ui.iHideDone = e.target.checked; saveUi(); render(); });
$('#iSearch').addEventListener('input', debounce((e) => { ui.iSearch = e.target.value; render(); }, 150));

// ---------------------------------------------------------------- СВОДКА
function renderSummary() {
  const p = S.state.profile;
  const cnt = { active: 0, available: 0, complete: 0 };
  let kA = 0, kD = 0, lA = 0, lD = 0;
  for (const t of S.data.tasks) {
    const s = statusOf(t.id);
    if (s in cnt) cnt[s]++;
    if (t.kappaRequired) { kA++; if (s === 'complete') kD++; }
    if (t.lightkeeperRequired) { lA++; if (s === 'complete') lD++; }
  }
  const all = S.data.tasks.length;
  const kpi = (label, v, note, lead) => `<div class="kpi${lead ? ' lead' : ''}"><span>${label}</span><b>${v}</b><em>${note}</em></div>`;
  const of = (d, n) => `${d}<small> / ${n}</small>`;
  setHtml($('#kpis'), [
    kpi('Активных квестов', cnt.active, `ещё ${cnt.available} можно взять`, true),
    kpi('Выполнено', of(cnt.complete, all), `${Math.round((cnt.complete / Math.max(1, all)) * 100)}% всех квестов`),
    kpi('Уровень', p.effectiveLevel, p.manualLevel ? 'указан вручную' : 'оценка по квестам'),
    kpi('Каппа', of(kD, kA), `осталось ${kA - kD}`),
    lA ? kpi('Смотритель', of(lD, lA), `осталось ${lA - lD}`) : '',
  ].join(''));
  $('#pProfile').textContent = p.id === 'default' ? 'ещё не найден в логах' : '…' + p.id.slice(-8);
  $('#pMode').textContent = `${p.mode === 'pve' ? 'PvE' : p.mode ? 'PvP' : '—'} · ${p.faction ? p.faction.toUpperCase() : 'фракция не определена'}`;
  if (document.activeElement !== $('#pLevel')) $('#pLevel').value = p.manualLevel || '';
  $('#pEstLevel').textContent = p.estimatedLevel;
  const dt = (ts) => new Date(ts).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  $('#pWipe').textContent = p.wipeIgnored && !p.manualWipe ? 'всех логов (вайп не учитывается)' : p.wipeTs ? `${dt(p.wipeTs)} · ${p.manualWipe && p.manualWipe >= p.detectedWipe ? 'вручную' : 'найден в логах'}` : 'начала логов';
  $('#btnWipeIgnore').classList.toggle('hidden', !(p.detectedWipe && !p.wipeIgnored && !(p.manualWipe >= p.detectedWipe)));
  $('#btnWipeAuto').classList.toggle('hidden', !p.manualWipe && !p.wipeIgnored);
  $('#pLogCount').textContent = p.logEventTotal > p.logEventCount ? `${p.logEventCount} (до вайпа ещё ${p.logEventTotal - p.logEventCount})` : p.logEventCount;
  $('#pUnresolved').textContent = S.state.unresolvedCount;
  $('#pData').textContent = S.state.dataInfo ? `${S.state.dataInfo.mode === 'pve' ? 'PvE' : 'PvP'} · ${dt(S.state.dataInfo.fetchedAt)}` : '—';
  setHtml($('#pTraders'), S.data.traders.map((t) => {
    let a = 0, d = 0;
    for (const x of S.data.tasks) if (x.trader === t.id) { a++; if (statusOf(x.id) === 'complete') d++; }
    return a ? `<div class="trow" data-trader="${t.id}" title="Квесты торговца"><img src="${esc(t.imageLink)}" alt="" loading="lazy"><span>${esc(t.name)}</span><div class="tbar"><i style="width:${Math.round((d / a) * 100)}%"></i></div><em>${d}/${a}</em></div>` : '';
  }).join(''));
  setHtml($('#journal'), S.events.length ? S.events.map((e) => `<div class="jrow"><time>${new Date(e.ts).toLocaleString('ru-RU')}</time><span>${esc(e.text)}</span></div>`).join('')
    : '<div class="empty">Пока пусто. Здесь появятся загрузки карт, рейды и квесты из логов.</div>');
}
$('#pTraders').addEventListener('click', (e) => { const t = e.target.closest('[data-trader]'); if (t) { ui.qTrader = t.dataset.trader; ui.qStatus = 'all'; ui.qSel = null; saveUi(); setView('dossier'); } });
$('#pLevel').addEventListener('change', (e) => api.setLevel(Number(e.target.value) || 0));
$('#pLevelAuto').addEventListener('click', () => api.setLevel(0));
$('#btnWipeNow').addEventListener('click', async () => { await api.setWipe(Date.now()); toast('Прогресс считается с этого момента. Взятые раньше квесты отметь «Уже взят».'); });
$('#btnWipeAuto').addEventListener('click', async () => { await api.setWipe(0); await api.setWipeIgnore(false); toast('Вайп снова определяется автоматически'); });
$('#btnWipeIgnore').addEventListener('click', async () => { await api.setWipeIgnore(true); toast('Учитываются все логи — найденный вайп проигнорирован'); });
$('#btnRescan').addEventListener('click', async () => { const b = $('#btnRescan'); b.disabled = true; b.textContent = 'Сканирую…'; await api.rescan(); b.disabled = false; b.textContent = 'Пересканировать логи'; });
$('#btnRefresh').addEventListener('click', () => { toast('Обновляю базу tarkov.dev…'); api.refreshData(); });
$('#btnReset').addEventListener('click', () => api.resetProfile());

// ---------------------------------------------------------------- НАСТРОЙКИ
const HK = [['hkToggle', 'toggle'], ['hkClick', 'clickThrough'], ['hkMap', 'map'], ['hkQuests', 'quests'], ['hkCompact', 'compact'], ['hkPrice', 'price']];
function openSettings() { $('#settings').classList.remove('hidden'); renderSettings(); }
$('#settingsClose').addEventListener('click', () => $('#settings').classList.add('hidden'));
$('#settings').addEventListener('click', (e) => { if (e.target.id === 'settings') $('#settings').classList.add('hidden'); });
function renderSettings() {
  const s = S.state.settings;
  $('#sLogsDir').textContent = S.state.live.logsDir || 'не найдена';
  $('#sLogsDir').classList.toggle('bad', !S.state.live.logsOk);
  $('#sLogsStatus').textContent = S.state.live.logsStatus || '';
  $('#sShots').checked = !!s.screenshotsEnabled;
  $('#sShotsDir').textContent = s.screenshotsDir || 'Документы\\Escape from Tarkov\\Screenshots (по умолчанию)';
  $('#sLang').value = s.lang; $('#sMode').value = s.gameMode;
  if (document.activeElement !== $('#sOpacity')) $('#sOpacity').value = s.opacity;
  if (document.activeElement !== $('#sScale')) $('#sScale').value = s.uiScale || 1;
  $('#sOpacityVal').textContent = Math.round(s.opacity * 100) + '%';
  $('#sScaleVal').textContent = Math.round((s.uiScale || 1) * 100) + '%';
  const di = S.state.dataInfo;
  $('#sDataInfo').textContent = di ? `${di.tasks} квестов · ${di.mode === 'pve' ? 'PvE' : 'PvP'} · ${new Date(di.fetchedAt).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}` : '—';
  $('#sTop').checked = !!s.alwaysOnTop; $('#sNotify').checked = !!s.notify; $('#sLite').checked = s.lite !== false;
  for (const [id, k] of HK) if (document.activeElement !== $('#' + id)) $('#' + id).value = s.hotkeys[k] || '';
}
$('#sLogsBrowse').addEventListener('click', async () => { const p = await api.browseFolder('Папка Logs игры'); if (p) api.setSettings({ logsDir: p }); });
$('#sLogsAuto').addEventListener('click', async () => { const d = await api.detectLogs(); toast(d ? 'Папка логов найдена' : 'Не нашёл автоматически — выбери папку вручную'); });
$('#sShots').addEventListener('change', (e) => api.setSettings({ screenshotsEnabled: e.target.checked }));
$('#sShotsBrowse').addEventListener('click', async () => { const p = await api.browseFolder('Папка скриншотов'); if (p) api.setSettings({ screenshotsDir: p }); });
$('#sLang').addEventListener('change', (e) => { toast('Загружаю данные…'); api.setSettings({ lang: e.target.value }); });
$('#sMode').addEventListener('change', (e) => { toast('Загружаю данные…'); api.setSettings({ gameMode: e.target.value }); });
const saveOpacity = debounce((v) => api.setSettings({ opacity: v }), 60);
$('#sOpacity').addEventListener('input', (e) => { $('#sOpacityVal').textContent = Math.round(e.target.value * 100) + '%'; saveOpacity(Number(e.target.value)); });
$('#sScale').addEventListener('input', (e) => { $('#sScaleVal').textContent = Math.round(e.target.value * 100) + '%'; });
$('#sScale').addEventListener('change', (e) => api.setSettings({ uiScale: Number(e.target.value) }));
$('#sTop').addEventListener('change', (e) => api.setSettings({ alwaysOnTop: e.target.checked }));
$('#sNotify').addEventListener('change', (e) => api.setSettings({ notify: e.target.checked }));
$('#sLite').addEventListener('change', async (e) => { await api.setSettings({ lite: e.target.checked }); $('#sLiteRestart').classList.remove('hidden'); });
$('#sRelaunch').addEventListener('click', () => api.relaunch());
$$('.hk').forEach((inp) => inp.addEventListener('keydown', (e) => {
  e.preventDefault();
  if (e.key === 'Escape') { inp.blur(); return; }
  if (e.key === 'Backspace' || e.key === 'Delete') { inp.value = ''; return; }
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
  const parts = [];
  if (e.ctrlKey) parts.push('Ctrl'); if (e.altKey) parts.push('Alt'); if (e.shiftKey) parts.push('Shift');
  // имена клавиш — как в акселераторах Electron: Up вместо ArrowUp, Plus вместо +, num5 вместо Numpad5
  let key = e.key.length === 1 ? e.key.toUpperCase() : e.key.replace(/^Arrow/, '');
  if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
  if (/^Numpad\d$/.test(e.code)) key = 'num' + e.code.slice(6);
  if (key === ' ') key = 'Space';
  if (key === '+') key = 'Plus';
  if (key === 'Enter') key = 'Return';
  if (!parts.length && !/^F\d+$/.test(key)) { toast('Добавь Ctrl, Alt или Shift — одиночная клавиша мешала бы в игре'); return; }
  parts.push(key);
  inp.value = parts.join('+');
}));
$('#sHkSave').addEventListener('click', async () => {
  const r = await api.setSettings({ hotkeys: Object.fromEntries(HK.map(([id, k]) => [k, $('#' + id).value])) });
  toast(r.failed?.length ? 'Не удалось назначить: ' + r.failed.join(', ') + ' — занято другой программой?' : 'Горячие клавиши применены');
});
$('#sHelp').addEventListener('click', () => { $('#settings').classList.add('hidden'); showOnboarding(); });
const refreshBase = () => { toast('Обновляю базу квестов tarkov.dev — новые квесты появятся, удалённые исчезнут'); api.refreshData(); };
$('#sRefresh').addEventListener('click', refreshBase);
$('#qRefresh').addEventListener('click', refreshBase);
$('#sClearWiki').addEventListener('click', async () => { await api.clearWiki(); S.wiki.clear(); wikiWanted.clear(); wikiAsked.clear(); mapWiki.clear(); itemWiki.clear(); loadedMapId = null; toast('Фото с вики будут скачаны заново'); render(); });
$('#sRescan').addEventListener('click', async () => { toast('Пересканирую логи…'); await api.rescan(); });
$('#sResetAll').addEventListener('click', () => api.resetAll());

// ---------------------------------------------------------------- ПОИСК ПО ВСЕМУ (Ctrl+K)
let palItems = [], palSel = 0;
let palPrice = null; // открыт горячей клавишей: только предметы и цены; { wasHidden } — окно было скрыто
function openPalette(price = null) { palPrice = price; $('#palInput').placeholder = price ? 'Предмет: цена и нужен ли он…' : 'Квест, предмет, карта, модуль убежища…'; $('#palette').classList.remove('hidden'); $('#palInput').value = ''; palSearch(''); setTimeout(() => $('#palInput').focus(), 10); }
// Esc после горячей клавиши прячет окно, если оно было скрыто, — сразу обратно в игру
function closePalette(cancel) { $('#palette').classList.add('hidden'); if (cancel && palPrice?.wasHidden) api.win('hide'); palPrice = null; }
function priceLine(id, it) {
  const n = needMap().get(id), price = bestPrice(id);
  return [it.p ? `барахолка ${fmt(it.p)} ₽` : '', it.b?.p ? `${it.b.t} ${fmt(it.b.p)} ₽` : '', it.z > 1 && price ? `${fmt(price / it.z)} ₽ за клетку` : '', n ? `нужно ещё ${n.left}: ${n.why[0]}` : ''].filter(Boolean).join(' · ') || 'цены нет';
}
function palSearch(q) {
  q = q.trim().toLowerCase();
  const out = [];
  if (S.data) {
    if (q) {
      if (!palPrice) for (const t of S.data.tasks) if (t.name.toLowerCase().includes(q)) out.push({ k: 'квест', img: trader(t.trader).imageLink, name: t.name, sub: `${trader(t.trader).name} · ${ST_LABEL[statusOf(t.id)]}`, go: () => { ui.qSel = t.id; ui.qStatus = 'all'; ui.qSearch = ''; saveUi(); setView('dossier'); } });
      if (!palPrice) for (const m of selectableMaps()) if (m.name.toLowerCase().includes(q)) out.push({ k: 'карта', name: m.name, sub: 'открыть в «Рейде»', go: () => { ui.raidMap = m.id; ui.follow = false; saveUi(); setView('raid'); } });
      if (!palPrice) for (const s of S.data.hideout) if (s.name.toLowerCase().includes(q)) out.push({ k: 'убежище', img: s.imageLink, name: s.name, sub: `построено ${built(s.id)} из ${maxLevel(s)}`, go: () => { ui.station = s.id; saveUi(); setView('base'); } });
      if (!itemIndex) itemIndex = Object.entries(S.data.items).map(([id, it]) => [id, `${it.n} ${it.s}`.toLowerCase(), it]);
      // сначала точное короткое имя и начало слова: «gpu» — видеокарта, а не всё, где встретились эти буквы
      const rank = (hay, it) => ((it.s || '').toLowerCase() === q ? 0 : hay.startsWith(q) ? 1 : 2);
      const hits = itemIndex.filter(([, hay]) => hay.includes(q)).sort((a, b) => rank(a[1], a[2]) - rank(b[1], b[2]) || bestPrice(b[0]) - bestPrice(a[0]));
      for (const [id, , it] of hits.slice(0, 60)) out.push({ k: needMap().has(id) ? 'нужен' : 'предмет', img: it.i, name: it.n, sub: priceLine(id, it), go: () => { ui.iSearch = it.n; ui.iQuest = 'open'; saveUi(); setView('stash'); } });
    } else if (!palPrice) {
      out.push(...[['Рейд', 'raid'], ['Досье квестов', 'dossier'], ['Убежище', 'base'], ['Склад', 'stash'], ['Сводка', 'summary']].map(([n, v]) => ({ k: 'раздел', name: n, sub: '', go: () => setView(v) })));
      out.push({ k: 'действие', name: 'Настройки', sub: '', go: openSettings });
      out.push({ k: 'действие', name: 'Компактная панель поверх игры', sub: '', go: () => api.win('compact') });
    }
  }
  palItems = out.slice(0, 60); palSel = 0;
  drawPal();
}
function drawPal() {
  $('#palList').innerHTML = palItems.length ? palItems.map((x, i) => `<div class="prow${i === palSel ? ' on' : ''}" data-i="${i}"><span class="pk">${x.k}</span>${x.img ? `<img src="${esc(x.img)}" alt="" loading="lazy">` : ''}<span class="pn">${esc(x.name)}</span><small>${esc(x.sub)}</small></div>`).join('')
    : `<div class="empty">${palPrice && !$('#palInput').value.trim() ? 'Начни вводить название предмета' : 'Ничего не найдено'}</div>`;
  $('#palList .prow.on')?.scrollIntoView({ block: 'nearest' });
}
$('#palInput').addEventListener('input', debounce((e) => palSearch(e.target.value), 80));
$('#palInput').addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); palSel = Math.min(palItems.length - 1, palSel + 1); drawPal(); }
  if (e.key === 'ArrowUp') { e.preventDefault(); palSel = Math.max(0, palSel - 1); drawPal(); }
  if (e.key === 'Enter' && palItems[palSel]) { const go = palItems[palSel].go; closePalette(); go(); }
});
$('#palList').addEventListener('click', (e) => { const r = e.target.closest('[data-i]'); if (r) { const go = palItems[Number(r.dataset.i)].go; closePalette(); go(); } });
$('#palette').addEventListener('click', (e) => { if (e.target.id === 'palette') closePalette(true); });
api.onSearch((x) => { closeLightbox(); $('#settings').classList.add('hidden'); openPalette(x || {}); });

// ---------------------------------------------------------------- первый запуск
function showOnboarding() {
  const s = S.state;
  const hk = s?.settings?.hotkeys || {};
  $('#obLogs').innerHTML = s?.live?.logsOk ? `<b class="ok">✓ Логи игры найдены</b><div class="path">${esc(s.live.logsDir)}</div>`
    : '<b class="err">✗ Папка логов не найдена</b><span>Укажи её в настройках: обычно <code>…\\Escape from Tarkov\\build\\Logs</code></span>';
  $('#obKeys').innerHTML = [['toggle', 'показать / скрыть'], ['clickThrough', 'клики сквозь окно'], ['compact', 'компактная панель'], ['map', 'карта'], ['price', 'цена предмета']]
    .map(([k, l]) => `<div><kbd>${esc(hk[k] || '—')}</kbd>${l}</div>`).join('');
  $('#onboard').classList.remove('hidden');
}
function closeOnboarding() { $('#onboard').classList.add('hidden'); try { localStorage.setItem('onboarded', '3'); } catch {} }
$('#obClose').addEventListener('click', closeOnboarding);
$('#obLevel').addEventListener('click', () => { closeOnboarding(); setView('summary'); setTimeout(() => $('#pLevel').focus(), 50); });
$('#obBase').addEventListener('click', () => { closeOnboarding(); setView('base'); });
$('#obSettings').addEventListener('click', () => { closeOnboarding(); openSettings(); });

// ---------------------------------------------------------------- связь с main
function setCompact(on) {
  ui.compact = on;
  document.body.classList.toggle('compact', on);
  if (on) tmap.destroy(); // в компактной панели карты нет — не держим её в памяти; при выходе она строится заново
  loadedMapId = null;
  render();
  setTimeout(() => tmap.map?.invalidateSize(), 60);
}
api.onState((s) => {
  const prev = S.state?.live?.map;
  S.state = s;
  if (ui.follow && s.live.map && s.live.map !== prev) { const m = mapByLogId(s.live.map); if (m && defFor(m)) ui.raidMap = m.id; }
  if (ui.follow && s.live.side && s.live.side !== lastSide) { if (lastSide !== null || s.live.raidState === 'inraid') applySide(s.live.side); lastSide = s.live.side; }
  render();
});
// рейд за Дикого — выходы и спавны Диких, за ЧВК — ЧВК (если включено «следовать за игрой»)
let lastSide = null;
function applySide(side) {
  const want = side === 'scav' ? { pmc: false, scav: true, spawnScav: true, spawnPmc: false } : { pmc: true, scav: false, spawnPmc: true, spawnScav: false };
  for (const [k, on] of Object.entries(want)) setLayer(k, on);
  toast(side === 'scav' ? 'Рейд за Дикого — показаны выходы и спавны Диких' : 'Рейд за ЧВК — показаны выходы и спавны ЧВК');
}
api.onData((d) => {
  S.data = d; itemIndex = null; indexData();
  redrawAll();
  const m = idx.map.get(loadedMapId);
  if (m && tmap.def && defFor(m)?.key === tmap.def.key) { tmap.mapData = m; tmap.drawStatic(); } else loadedMapId = null;
  render();
});
api.onDataError((msg) => { if (S.data) return; $('#boot').classList.remove('hidden'); $('#bootText').innerHTML = `<b>Не удалось загрузить базу tarkov.dev</b>${esc(msg)}<br>Проверь интернет — приложение повторит попытку.`; });
api.onEvent((e) => { S.events.unshift(e); if (S.events.length > 200) S.events.length = 200; if (ui.view === 'summary') render(); });
api.onToast((t) => toast(t));
api.onMapChanged((logId) => { if (!ui.follow) return; const m = mapByLogId(logId); if (m && defFor(m)) { ui.raidMap = m.id; render(); } });
api.onPosition((p) => { const m = mapByLogId(p.map); if (!p.map || (m && sameMapIds(ui.raidMap).has(m.id))) {
  const raid = `${S.state?.live?.raidStart || ''}${p.map}`;
  if (trailRaid !== raid) { trail = []; trailRaid = raid; }
  trail = [...trail, p].slice(-60);
  tmap.setPlayer(p, trail); tmap.focusPoint(p);
} });
api.onShowTab((t) => setView({ map: 'raid', quests: 'dossier', progress: 'summary', hideout: 'base', items: 'stash', events: 'summary' }[t] || t));
api.onCompact((on) => setCompact(on));
// отладочные снимки (только при запуске из исходников)
api.onDebugSide((x) => {
  if (x === 'onboard') { showOnboarding(); return; }
  closeOnboarding();
  if (x === 'palette') openPalette();
  if (x === 'settings') openSettings();
  if (x === 'legend') $('#btnLegend').click();
  if (x === 'qpop') setTimeout(() => { const l = [...tmap.questMarkers.values()][0]?.[0]; if (l) { tmap.map.setView(l.getLatLng(), tmap.map.getZoom() + 1, { animate: false }); l.openPopup(); } }, 1500);
  if (x === 'story') { ui.qStatus = 'story'; ui.qSel = null; render(); }
  if (x === 'sbottom') { openSettings(); const sc = [...$('#settings').querySelectorAll('*')].find((e) => e.scrollHeight > e.clientHeight + 20 && getComputedStyle(e).overflowY !== 'visible'); if (sc) sc.scrollTop = 1e5; }
  if (x === 'spawns') for (const k of ['spawnPmc', 'spawnScav']) setLayer(k, true);
  if (x?.startsWith('on:')) x.slice(3).split('+').forEach((k) => setLayer(k, true));
  if (x?.startsWith('off:')) x.slice(4).split('+').forEach((k) => setLayer(k, false));
  if (x === 'layers') $('#btnLayers').click();
  if (x === 'loot') { ui.brief = 'loot'; ui.lootItem = null; ui.lootTag = 'price'; render(); }
  if (x?.startsWith('lootitem:')) { const id = x.slice(9); openLoot(id); setTimeout(() => $('#briefBody [data-lfit]')?.click(), 800); }
  if (x?.startsWith('price:')) { openPalette({}); $('#palInput').value = x.slice(6); palSearch(x.slice(6)); }
  if (x === 'mark') { const c = tmap.map.getCenter(); tmap.askMark({ x: c.lng, z: c.lat }); $('#markText').value = 'Проверка <b>'; $('.pop-mark [data-act="markAdd"]').click(); setTimeout(() => console.log('marks', JSON.stringify(marksHere()), tmap.groups.marks.getLayers().length, tmap.map.hasLayer(tmap.groups.marks), tmap.groups.marks.getLayers()[0]?.getElement()?.outerHTML), 1500); }
  if (x?.startsWith('go:')) { const mm = mapByLogId(x.slice(3)); if (mm) { ui.raidMap = mm.id; ui.follow = false; render(); } }
  const nearCenter = (list) => { const c = tmap.map.getCenter(); return list.sort((p, q) => p.getLatLng().distanceTo(c) - q.getLatLng().distanceTo(c))[0]; };
  if (x === 'exit') nearCenter(tmap.groups.pmc.getLayers().filter((l) => /<img/.test(l.getTooltip()?._content?.(l) || '')))?.openTooltip();
  if (x === 'qtip') nearCenter([...tmap.taskMarkers.entries()].filter(([id]) => shots(id).length).map(([, l]) => l[0]))?.openTooltip();
  if (x?.startsWith('bldg') && tmap.style !== 'svg') { localStorage.setItem('mapStyle', 'svg'); tmap.setStyle('svg'); }
  if (x?.startsWith('bldg')) setTimeout(() => {
    const want = x.split(':')[1];
    const b = [...tmap.buildings].filter((y) => !want || (y.name || '').toLowerCase().includes(want.toLowerCase())).sort((p, q) => q.levels.length - p.levels.length || (q.levels.at(-1)?.order || 0) - (p.levels.at(-1)?.order || 0))[0];
    if (b) {
      const lv = tmap.levelsOf(b).filter((l) => l.id);
      tmap.setBuildingLevel(b, lv[Math.min(lv.length - 1, parseInt(x.slice(4)) || 0)].id);
      const c = tmap.fromSvg(b.rect.x + b.rect.w / 2, b.rect.y + b.rect.h / 2);
      if (c) tmap.map.setView(c, tmap.map.getZoom() + 1.5, { animate: false });
      setTimeout(() => { b.hot.classList.add('hover'); const r2 = b.hot.getBoundingClientRect(); b.hot.dispatchEvent(new MouseEvent('mousemove', { clientX: r2.left + r2.width * 0.7, clientY: r2.top + r2.height * 0.8, bubbles: true })); }, 400);
    }
    console.log('buildings', tmap.buildings.length, 'max', Math.max(0, ...tmap.buildings.map((y) => y.levels.length)), (b && b.name) || '');
  }, tmap.buildings.length ? 0 : 2500);
  if (x?.startsWith('floor:')) setTimeout(() => tmap.setFloor(x.slice(6)), tmap.buildings.length ? 0 : 2500);
  if (x?.startsWith('zoom')) { const z = Number(x.slice(4)) || 2; const mk = [...tmap.questMarkers.values()][0]?.[0]; tmap.map?.setView(mk ? mk.getLatLng() : tmap.map.getCenter(), tmap.map.getZoom() + z, { animate: false }); }
  if (x?.startsWith('lb:')) { const t = S.data.tasks.find((y) => y.name === x.slice(3)); if (t) api.getWiki(t.id).then((d) => { S.wiki.set(t.id, d); openLightbox(t.id); }); }
  if (x?.startsWith('sel:')) { const t = S.data.tasks.find((y) => y.name === x.slice(4)); if (t) { ui.qSel = t.id; ui.qStatus = 'all'; render(); } }
});

(async () => {
  S.mapDefs = await api.getMapDefs();
  tmap.labelsRu = await api.getLabelsRu();
  const init = await api.init();
  $('#sVersion').textContent = init.version ? 'v' + init.version : '';
  S.state = init.state;
  S.events = init.events || [];
  if (init.data) { S.data = init.data; indexData(); }
  else if (S.state.dataError) $('#bootText').innerHTML = `<b>Не удалось загрузить базу tarkov.dev</b>${esc(S.state.dataError)}<br>Проверь интернет — приложение повторит попытку.`;
  setCompact(!!S.state.settings.compact);
  setView(ui.view);
  let ob = null;
  try { ob = localStorage.getItem('onboarded'); } catch {}
  if (ob !== '3') setTimeout(showOnboarding, 400);
})();
