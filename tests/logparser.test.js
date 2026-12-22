'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { splitEntries, entryToEvent } = require('../src/main/logparser');

const line = (channel, text) => `2026-12-20 18:01:02.345|1.1.0.0|Info|${channel}|${text}`;
const events = (text) => splitEntries(text, true).entries.map(entryToEvent).filter(Boolean);

test('карта из сцены: все сцены, которые встречаются в логах', () => {
  const want = { city_preset: 'TarkovStreets', customs_preset: 'bigmap', factory_day_preset: 'factory4_day', factory_event_preset: 'factory4_day', factory_night_preset: 'factory4_night',
    icebreaker: 'Icebreaker', laboratory_dark_preset: 'laboratory_dark', laboratory_event_preset: 'laboratory', laboratory_preset: 'laboratory', labyrinth_preset: 'Labyrinth',
    lighthouse_preset: 'Lighthouse', rezerv_base_preset: 'RezervBase', sandbox_high_preset: 'Sandbox_high', sandbox_preset: 'Sandbox', sandbox_start_preset: 'Sandbox_start',
    shopping_mall: 'Interchange', shoreline_preset: 'Shoreline', terminal_preset: 'Terminal', woods_preset: 'Woods' };
  for (const [scene, id] of Object.entries(want)) {
    const [ev] = events(line('application', `scene preset path:maps/${scene}.bundle rcid:x`));
    assert.deepEqual([ev.type, ev.location], ['mapLoading', id], scene);
  }
});

test('сообщения торговцев: взят, провален, выполнен; прочие типы не считаются', () => {
  const msg = (type) => line('push-notifications', 'Got notification | ChatMessageReceived') + '\r\n'
    + JSON.stringify({ type: 'new_message', dialogId: 'tr', message: { type, templateId: '5936d90786f7742b1420ba5b description' } }, null, 2).replace(/\n/g, '\r\n');
  const got = events([10, 11, 12, 4].map(msg).join('\r\n'));
  assert.deepEqual(got.map((e) => e.kind), ['started', 'failed', 'finished']);
  assert.equal(got[0].messageId, '5936d90786f7742b1420ba5b');
});

test('недописанная запись остаётся в хвосте и дочитывается со следующим куском (CRLF)', () => {
  const full = line('application', 'Session mode: Pve') + '\r\n' + line('application', 'GameStarted:12,5 real:1') + '\r\n';
  const cut = full.length - 12;
  const a = splitEntries(full.slice(0, cut), false);
  assert.equal(a.entries.length, 1);
  const b = splitEntries(a.rest + full.slice(cut), true);
  assert.deepEqual(entryToEvent(b.entries[0]).type, 'raidStarted');
  assert.equal(entryToEvent(b.entries[0]).t, 12.5);
});
