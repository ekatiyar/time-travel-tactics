import { step } from './helpers/match.js';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { Diagnostics } from '../play/src/diagnostics.js';
import { Match, Wire } from '../play/src/engine/index.js';

type Export = {
  events: Array<{ at: string; event: string } & Record<string, unknown>>;
  replay: string | null;
};

function exported(diagnostics: Diagnostics): Export {
  return JSON.parse(diagnostics.json());
}

function memoryStorage() {
  const entries = new Map<string, string>();
  return {
    entries,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => { entries.set(key, value); }
  };
}

function completedMatch() {
  const match = Match.fromConfig({ mode: 'sandbox', w: 5, h: 5, wallPct: 0, seed: 'test', roster: ['C', 'P'] });
  step(match, { C: 'H', P: 'H' });
  assert.equal(match.currentTurn(), 1);
  return match;
}

it('exports timestamped structured events as readable JSON before a match exists', () => {
  const diagnostics = new Diagnostics(null);
  diagnostics.record('message', { type: 'submit', turn: 3, accepted: false, reason: null });

  assert.match(diagnostics.json(), /\n\s+"events": \[/);
  const { events, replay } = exported(diagnostics);
  assert.equal(replay, null);
  assert.equal(events.length, 1);
  const { at, ...event } = events[0]!;
  assert.equal(new Date(at).toISOString(), at);
  assert.deepEqual(event, { event: 'message', type: 'submit', turn: 3, accepted: false, reason: null });
});

it('captures errors and rejections without exporting sensitive input', () => {
  const storage = memoryStorage();
  const diagnostics = new Diagnostics(storage);
  const sensitive = [
    'PrivateName', 'secret-password', 'secret-bearer-token', '192.0.2.15', '2001:db8::15',
    'https://game.example/#join=secret-invite', 'a=ice-pwd:secret-ice-password'
  ];
  const error = new TypeError(sensitive.join(' '));
  error.stack = [
    `TypeError: ${error.message}`,
    '    at resolveTurn (https://game.example/play/dist/main.js:17:4)',
    '    at connect (https://192.0.2.15/play/dist/main.js?token=secret-password#join=secret-invite:24:9)',
    '    at start (file:///Users/PrivateName/game/play/dist/main.js:26:3)'
  ].join('\n');
  diagnostics.error('error', error);
  diagnostics.error('rejection', { name: 'PrivateName', authorization: 'secret-bearer-token' });

  const report = diagnostics.json();
  assert.equal(exported(diagnostics).events.length, 2);
  assert.match(report, /TypeError/);
  assert.match(report, /main\.js:17:4/);
  for (const value of [...sensitive, 'secret-invite', 'secret-ice-password']) {
    assert.ok(!report.includes(value), `export contains ${value}`);
    assert.ok([...storage.entries.values()].every((entry) => !entry.includes(value)), `storage contains ${value}`);
  }
});

it('archives only resolved actions and excludes saved player names', () => {
  const diagnostics = new Diagnostics(null);
  const match = completedMatch();
  const saved = Match.fromExport(match.export({ C: 'PrivateName', P: 'SecondName' }));
  assert.ok(saved.ok);
  assert.deepEqual(saved.value.names, { C: 'PrivateName', P: 'SecondName' });
  diagnostics.history(saved.value.match);

  const { replay } = exported(diagnostics);
  assert.ok(replay);
  const decoded = Wire.decodeExport(replay);
  assert.ok(decoded.ok);
  assert.deepEqual(decoded.value.names, {});
  assert.deepEqual(decoded.value.log, [
    { turn: 0, color: 'C', action: 'H' }, { turn: 0, color: 'P', action: 'H' }
  ]);
});

it('keeps the newest event bytes and the complete replay across refresh', () => {
  const storage = memoryStorage();
  const diagnostics = new Diagnostics(storage);
  const match = completedMatch();
  diagnostics.history(match);

  const count = 500;
  for (let turn = 0; turn < count; turn++) diagnostics.record('message', { turn, type: '信'.repeat(400) });

  assert.equal(storage.entries.size, 1);
  diagnostics.flush();
  assert.equal(storage.entries.size, 2);
  const eventStorage = [...storage.entries.values()].find((entry) => entry.includes('"event"'));
  assert.ok(eventStorage);
  assert.ok(Buffer.byteLength(eventStorage) <= 512 * 1024);
  const refreshed = exported(new Diagnostics(storage));
  assert.deepEqual(refreshed, exported(diagnostics));
  assert.equal(refreshed.replay, match.export());
  assert.equal(refreshed.events.at(-1)?.turn, count - 1);
  assert.ok(Number(refreshed.events[0]?.turn) > 0);
});

it('records events when storage is inaccessible', () => {
  const diagnostics = new Diagnostics({
    getItem: () => { throw new Error('storage blocked'); },
    setItem: () => { throw new Error('storage blocked'); }
  });
  diagnostics.record('ready');
  assert.equal(exported(diagnostics).events.at(-1)?.event, 'ready');
});

it('keeps the latest completed history in memory when browser storage fills', () => {
  const storage = memoryStorage();
  const match = completedMatch();
  new Diagnostics(storage).history(match);
  const replayBefore = match.export();
  const diagnostics = new Diagnostics({
    ...storage,
    setItem: () => { throw new Error('quota exceeded'); }
  });
  assert.equal(exported(diagnostics).replay, replayBefore);

  step(match, { C: 'H', P: 'H' });
  diagnostics.history(match);
  diagnostics.record('ready');
  const { events, replay } = exported(diagnostics);
  assert.equal(replay, match.export());
  assert.notEqual(replay, replayBefore);
  assert.equal(events.at(-1)?.event, 'ready');
});

it('extracts browser frames without treating the error message as a stack frame', () => {
  const diagnostics = new Diagnostics(null);
  const error = new Error('credential main.js:123:456\n    at fake (https://example.com/main.js:7:9)');
  error.stack = `Error: ${error.message}\n    at start (https://example.com/dist/main.js:3:4)`;
  diagnostics.error('error', error);
  error.stack = 'connect@https://example.com/dist/dist-ABCD1234.js:5:6';
  diagnostics.error('rejection', error);
  assert.deepEqual(exported(diagnostics).events.map(e => e.stack), ['main.js:3:4', 'dist-ABCD1234.js:5:6']);
});
