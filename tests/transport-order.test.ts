import { it } from 'node:test';
import assert from 'node:assert/strict';
import { decoded, fixture, messageType, playTurn, QueuedNetwork, seat, view } from './helpers/queued-channel.js';

it('a joining tab stays unsynchronized until it receives a valid, replayable host state', async (t) => {
  const f = fixture();
  t.after(f.close);
  f.create();
  const visitor = f.join('visitor');
  await f.network.pump((packet) => packet.to !== 'visitor');
  const incoming = f.network.messages.find((packet) => packet.to === 'visitor' && messageType(packet) === 'state');
  assert.ok(incoming);
  const state = JSON.parse(incoming.text);
  for (const change of [{ save: 'corrupted resume text' }, { hash: 'wrong hash' }, { turn: 7 }]) {
    f.network.inject({ ...incoming, text: JSON.stringify({ ...state, ...change }) });
    assert.equal(visitor.view(), null);
  }
  await f.network.pump();
  assert.equal(view(visitor).turn, 0);
  assert.equal(view(visitor).canCommit, false);
});

it('duplicate and reordered submissions and states apply one turn with the latest actions', async (t) => {
  const f = fixture();
  t.after(f.close);
  const [host, guest] = await f.start();
  assert.ok((await guest!.commit('A')).ok);
  const older = f.network.messages.find((packet) => messageType(packet) === 'submit');
  assert.ok(older);
  assert.ok(guest!.withdraw().ok);
  assert.ok((await guest!.commit('H')).ok);
  f.network.messages.push(older);
  f.network.messages.reverse();
  await f.network.pump();

  assert.ok((await host!.commit('D')).ok);
  const earlierState = f.network.sent.find((packet) => packet.to === 'guest' && messageType(packet) === 'state');
  assert.ok(earlierState);
  f.network.messages.push(...f.network.messages);
  await f.network.pump();
  f.network.inject(earlierState);
  f.network.inject(older);
  await f.network.pump();
  assert.equal(view(host!).turn, 1);
  assert.equal(view(guest!).turn, 1);
  assert.equal(host!.export(), guest!.export());
  assert.deepEqual(decoded(host!).log.map(({ action }) => action), ['D', 'H']);
  assert.deepEqual(view(host!).uncommitted, ['C', 'P']);
});

it('a guest cannot submit an action for the owner of another seat', async (t) => {
  const f = fixture();
  t.after(f.close);
  const [host, guest] = await f.start();
  assert.ok((await guest!.commit('H')).ok);
  const packet = f.network.messages.find((m) => messageType(m) === 'submit');
  assert.ok(packet);
  f.network.inject({ ...packet, text: JSON.stringify({ ...JSON.parse(packet.text), color: 'C' }) });
  assert.deepEqual(view(host!).uncommitted, ['C', 'P']);
  assert.equal(view(host!).turn, 0);
});

it('host departure during the lobby elects the first surviving colour and retains ready seats', async (t) => {
  const f = fixture(['C', 'P', 'T']);
  t.after(f.close);
  const host = f.create();
  const purple = f.join('zz-purple');
  const teal = f.join('aa-teal');
  await f.network.pump();
  assert.ok(purple.join('Vale', 'P').ok);
  assert.ok(teal.join('Nim', 'T').ok);
  await f.network.pump();
  assert.ok(purple.ready().ok);
  assert.ok(teal.ready().ok);
  await f.network.pump();

  host.close();
  await f.network.pump();
  assert.equal(view(purple).hostId, 'zz-purple');
  assert.equal(view(teal).hostId, 'zz-purple');
  assert.equal(seat(teal, 'P').ready, true);
  assert.equal(seat(purple, 'T').ready, true);
  const coral = f.join('coral');
  await f.network.pump();
  assert.equal(view(coral).suggested, 'C');
  assert.ok(coral.ready(true, 'C').ok);
  await f.network.pump();
  assert.ok([coral, purple, teal].every((player) => view(player).canCommit));
});

it('surviving players resubmit their pending choices when the host departs', async (t) => {
  const f = fixture(['C', 'P', 'T']);
  t.after(f.close);
  const [host, purple, teal] = await f.start(['host', 'zz-purple', 'aa-teal']);
  assert.ok((await purple!.commit('A')).ok);
  assert.ok((await teal!.commit('H')).ok);
  await f.network.pump();
  const saved = host!.export();
  const oldHostPackets = f.network.sent.filter((m) => m.from === 'host' && messageType(m) === 'state');
  host!.close();
  await f.network.pump();
  const coral = f.join('host');
  await f.network.pump();
  for (const packet of oldHostPackets) f.network.inject(packet);
  await f.network.pump();
  assert.equal(view(teal!).hostId, 'zz-purple');
  assert.equal(teal!.export(), saved);
  assert.deepEqual(view(purple!).uncommitted, ['C']);
  assert.deepEqual(view(teal!).uncommitted, ['C']);

  assert.ok(coral.requestSeat('C').ok);
  await f.network.pump();
  assert.ok((await coral.commit('D')).ok);
  await f.network.pump();
  assert.equal(view(coral).turn, 1);
  assert.equal(coral.export(), teal!.export());
  assert.deepEqual(decoded(coral).log.map(({ action }) => action), ['D', 'A', 'H']);
});

it('the new host accepts the latest verified turn if resolution reached only another guest', async (t) => {
  const f = fixture(['C', 'P', 'T']);
  t.after(f.close);
  const [host, purple, teal] = await f.start(['host', 'purple', 'teal']);
  const stale = purple!.export();
  for (const player of [host!, purple!, teal!]) assert.ok((await player.commit('H')).ok);
  await f.network.pump((message) => !(message.from === 'host' && message.to === 'purple'));
  assert.equal(view(host!).turn, 1);
  assert.equal(view(teal!).turn, 1);
  assert.equal(purple!.export(), stale);
  const completed = teal!.export();

  f.network.disconnect('host');
  const delayed = f.network.messages
    .filter((message) => message.from === 'host' && message.to === 'purple');
  assert.ok(delayed.length);
  for (const message of delayed) f.network.messages.splice(f.network.messages.indexOf(message), 1);
  await f.network.pump();
  assert.equal(view(teal!).hostId, 'purple');
  assert.equal(view(purple!).hostId, 'purple');
  assert.equal(purple!.export(), completed);
  assert.equal(teal!.export(), completed);
  assert.deepEqual(view(purple!).uncommitted, ['C', 'P', 'T']);
  assert.deepEqual(view(teal!).uncommitted, ['C', 'P', 'T']);
});

it('a verified turn-zero start survives if only one guest received it before the host left', async (t) => {
  const f = fixture(['C', 'P', 'T']);
  t.after(f.close);
  const host = f.create();
  const purple = f.join('purple');
  const teal = f.join('teal');
  await f.network.pump();
  assert.ok(purple.join('Vale', 'P').ok);
  await f.network.pump();
  assert.ok(host.ready().ok);
  assert.ok(purple.ready().ok);
  await f.network.pump();
  assert.ok(teal.ready(true, 'T', 'Nim').ok);
  await f.network.pump((packet) => !(packet.from === 'host' && packet.to === 'purple'));
  assert.equal(view(teal).started, true);
  assert.equal(view(purple).started, false);
  const started = teal.export();

  f.network.disconnect('host');
  await f.network.pump((packet) => packet.from !== 'host');
  assert.equal(view(purple).hostId, 'purple');
  assert.equal(view(teal).hostId, 'purple');
  assert.equal(view(purple).started, true);
  assert.equal(purple.export(), started);
  assert.equal(teal.export(), started);
  assert.ok(view(purple).canCommit && view(teal).canCommit);
});

it('guests that lose the host without a crosslink converge on the first colour when their link returns', async (t) => {
  const f = fixture(['C', 'P', 'T']);
  t.after(f.close);
  f.network.setLinks((from, to) => from === 'host' || to === 'host');
  const [host, purple, teal] = await f.start(['host', 'zz-purple', 'aa-teal']);
  await playTurn(f.network, [host!, purple!, teal!]);
  const completed = host!.export();
  assert.ok(teal!.commit('H').ok);
  assert.ok(purple!.commit('A').ok);
  await f.network.pump();
  f.network.disconnect('host');
  await f.network.pump();
  assert.equal(purple!.export(), completed);
  assert.equal(teal!.export(), completed);
  assert.ok(view(purple!).canChange && view(teal!).canChange);

  f.network.setLinks(() => true);
  await f.network.pump();
  assert.equal(view(purple!).hostId, 'zz-purple');
  assert.equal(view(teal!).hostId, 'zz-purple');
  assert.equal(purple!.export(), completed);
  assert.equal(teal!.export(), completed);
  assert.equal(teal!.color(), 'T');
  assert.deepEqual(view(purple!).uncommitted, ['C']);
  assert.deepEqual(view(teal!).uncommitted, ['C']);
});

it('reconnected groups with divergent completed history preserve their exports for recovery', async (t) => {
  const network = new QueuedNetwork();
  network.setLinks((from, to) => from[0] === to[0]);
  const first = fixture(['C', 'P'], network);
  const second = fixture(['C', 'P'], network);
  t.after(first.close);
  t.after(second.close);
  const a = await first.start(['a-host', 'a-guest']);
  const b = await second.start(['b-host', 'b-guest']);
  await playTurn(network, a, ['D', 'H']);
  await playTurn(network, b, ['H', 'H']);
  assert.notEqual(a[0]!.export(), b[0]!.export());
  const players = [...a, ...b];
  const saves = players.map((player) => player.export());
  network.setLinks(() => true);
  await network.pump();
  assert.deepEqual(players.map((player) => player.export()), saves);
  for (const player of players) {
    assert.equal(view(player).phase, 'mismatch');
    assert.ok(view(player).error);
    assert.equal(view(player).canCommit, false);
  }
});

it('a replacement host recovers a later turn held by the other partition', async t => {
  const net = new QueuedNetwork();
  net.setLinks((a, b) => a[0] === b[0]);
  const left = fixture(['C', 'P'], net), right = fixture(['C', 'P'], net);
  t.after(left.close);
  t.after(right.close);
  const a = await left.start(['a1', 'a2']), b = await right.start(['b1', 'b2']);
  await playTurn(net, a);
  b[0]!.close();
  await net.pump();
  net.setLinks(() => true);
  await net.pump();
  assert.equal(view(b[1]!).turn, 1);
  assert.equal(view(a[0]!).hostId, 'b2');
});

it('verifies a completed turn without sending the full history', async t => {
  const f = fixture();
  t.after(f.close);
  const [host, guest] = await f.start();
  await playTurn(f.network, [host!, guest!]);
  const save = guest!.export();
  guest!.commit('H');
  await f.network.pump();
  host!.commit('D');
  const packet = f.network.messages.find(m => messageType(m) === 'turn');
  assert.ok(packet);
  const turn = JSON.parse(packet.text);
  assert.deepEqual(turn.actions, { C: 'D', P: 'H' });
  assert.equal(turn.save, undefined);
  f.network.inject({ ...packet, text: JSON.stringify({ ...turn, hash: '0000' }) });
  assert.equal(guest!.export(), save);
  assert.equal(view(guest!).turn, 1);
  assert.equal(view(guest!).phase, 'mismatch');
});

it('a resolved turn includes seat changes even if earlier snapshots arrive late', async t => {
  const f = fixture(['C', 'P', 'T']);
  t.after(f.close);
  const [host, purple, teal] = await f.start();
  purple!.close();
  await f.network.pump();
  const replacement = f.join('replacement');
  await f.network.pump();
  assert.ok(replacement.requestSeat('P').ok);
  const delayed = () => f.network.pump(m => m.to !== 'third' || messageType(m) !== 'state');
  await delayed();
  for (const player of [host!, replacement, teal!]) assert.ok(player.commit('H').ok);
  await delayed();
  await f.network.pump();
  assert.equal(view(teal!).turn, 1);
  assert.equal(seat(teal!, 'P').ownerId, 'replacement');
});

it('requests a snapshot if a submission status arrives ahead of its turn', async t => {
  const f = fixture();
  t.after(f.close);
  const [host, guest] = await f.start();
  guest!.commit('H');
  await f.network.pump();
  host!.commit('D');
  host!.commit('H');
  await f.network.pump(m => messageType(m) !== 'turn');
  assert.equal(guest!.export(), host!.export());
  assert.deepEqual(view(guest!).uncommitted, ['P']);
  await f.network.pump();
  assert.equal(view(guest!).turn, 1);
});
