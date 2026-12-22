'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const { ProgressStore, computeStatuses } = require('../src/main/progress');

const DAY = 24 * 3600 * 1000;
const T0 = Date.UTC(2026, 0, 1);
const task = (id, req = [], extra = {}) => ({ id, minPlayerLevel: 1, factionName: 'Any', objectives: [], taskRequirements: req.map((t) => ({ task: t, status: ['complete'] })), ...extra });
const profile = (logEvents, extra = {}) => ({ logEvents, manual: {}, objectives: {}, counters: {}, tracked: {}, ...extra });
const ev = (messageId, kind, ts) => ({ messageId, kind, ts });
const index = (tasks) => Object.fromEntries(tasks.map((t) => [t.id, t.id]));
const run = (tasks, p) => computeStatuses(p, tasks, index(tasks));
const store = () => new ProgressStore(path.join(os.tmpdir(), `th-test-${process.pid}-${Math.random()}.json`));

test('взятый квест закрывает предыдущие, следующий открывается после выполнения', () => {
  const tasks = [task('a'), task('b', ['a']), task('c', ['b'])];
  const r = run(tasks, profile([ev('b', 'started', T0)]));
  assert.deepEqual([r.status.a.status, r.status.a.src, r.status.b.status, r.status.c.status], ['complete', 'implied', 'active', 'locked']);
  assert.equal(run(tasks, profile([ev('b', 'started', T0), ev('b', 'finished', T0 + 1)])).status.c.status, 'available');
});

test('ручная отметка важнее лога, только если она позже', () => {
  const tasks = [task('a')];
  const at = (ts) => run(tasks, profile([ev('a', 'started', T0 + 10)], { manual: { a: { status: 'complete', ts } } })).status.a.status;
  assert.equal(at(T0 + 20), 'complete');
  assert.equal(at(T0 + 5), 'active');
});

test('вайп: три выполненных квеста взяты заново — старый прогресс не считается', () => {
  const tasks = ['a', 'b', 'c', 'd'].map((x) => task(x));
  const old = tasks.flatMap((t, i) => [ev(t.id, 'started', T0 + i), ev(t.id, 'finished', T0 + 100 + i)]);
  const fresh = ['a', 'b', 'c'].map((x, i) => ev(x, 'started', T0 + 30 * DAY + i * 1000));
  const r = run(tasks, profile([...old, ...fresh]));
  assert.equal(r.detectedWipe, T0 + 30 * DAY);
  assert.deepEqual([r.status.a.status, r.status.d.status], ['active', 'available']);
  const two = run(tasks, profile([...old, ...fresh.slice(0, 2)]));
  assert.equal(two.detectedWipe, 0, 'двух повторов мало');
});

test('снятая отметка сбрасывает и полный счётчик', () => {
  const s = store();
  s.setCounter('o', 5); s.toggleObjective('o', true); s.toggleObjective('o', false);
  assert.deepEqual([s.active.counters.o, s.active.objectives.o], [undefined, undefined]);
});

test('одно и то же событие лога не добавляется дважды', () => {
  const s = store();
  assert.equal(s.addLogEvent('p', ev('a', 'started', T0)), true);
  assert.equal(s.addLogEvent('p', ev('a', 'started', T0)), false);
});
