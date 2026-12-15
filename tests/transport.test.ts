import { it } from 'node:test';
import assert from 'node:assert/strict';
import { newRoomId } from '../play/src/transport.js';
import { decoded, fixture, messageType, playTurn, seat, view } from './helpers/queued-channel.js';

for (const roster of [['C', 'P', 'T'], ['C', 'P', 'T', 'A']] as const) {
  it(`${roster.length} players need all seats ready but only host-to-guest connections`, async (t) => {
    const f = fixture([...roster]);
    t.after(f.close);
    f.network.setLinks((from, to) => from === 'host' || to === 'host');
    const host = f.create();
    const guests = roster.slice(1).map((color) => f.join(color));
    await f.network.pump();
    assert.ok(guests.every((guest) => view(guest).peers.join() === 'host'));
    guests.forEach((guest, i) => assert.ok(guest.join(roster[i + 1]!, roster[i + 1]!).ok));
    await f.network.pump();
    assert.deepEqual([host, ...guests].map((player) => player.color()), roster);

    for (const player of [host, ...guests.slice(0, -1)]) assert.ok(player.ready().ok);
    await f.network.pump();
    assert.ok([host, ...guests].every((player) => !view(player).canCommit));
    assert.equal((await host.commit('H')).ok, false);
    assert.ok(guests.at(-1)!.ready().ok);
    await f.network.pump();
    assert.ok([host, ...guests].every((player) => view(player).canCommit));
    await playTurn(f.network, [host, ...guests]);
    assert.ok([host, ...guests].every((player) => view(player).hash === view(host).hash && view(player).turn === 1));
  });
}

it('rooms have independent 128-bit invitations even when their board settings match', async (t) => {
  const first = fixture(), second = fixture();
  t.after(first.close);
  t.after(second.close);
  const invites = [newRoomId(), newRoomId()];
  invites.forEach((id) => assert.match(id, /^[0-9a-f]{32}$/));
  assert.notEqual(invites[0], invites[1]);
  const a = await first.start();
  const b = await second.start();
  assert.equal(a[0]!.export(), b[0]!.export());
  await playTurn(first.network, a, ['D', 'H']);
  assert.equal(view(a[0]!).turn, 1);
  assert.equal(view(b[0]!).turn, 0);
});

it('turn choices go only to the host while guests see submission status', async (t) => {
  const f = fixture(['C', 'P', 'T']);
  t.after(f.close);
  const [host, purple, teal] = await f.start();
  const before = host!.export();
  const sent = f.network.sent.length;
  assert.ok((await purple!.commit('A')).ok);
  assert.ok((await host!.commit('D')).ok);
  await f.network.pump();
  assert.equal(view(teal!).turn, 0);
  assert.deepEqual(view(teal!).uncommitted, ['T']);
  assert.equal(view(purple!).canChange, true);
  assert.ok([host!, purple!, teal!].every((player) => player.export() === before));
  const traffic = f.network.sent.slice(sent);
  assert.deepEqual(traffic.filter((packet) => messageType(packet) === 'submit').map(({ from, to }) => [from, to]), [['guest', 'host']]);
  for (const packet of traffic.filter((packet) => packet.to === 'third')) {
    const payload = JSON.parse(packet.text);
    assert.equal(Object.hasOwn(payload, 'action'), false);
    assert.equal(payload.save, undefined);
  }

  assert.ok((await purple!.commit('H')).ok);
  await f.network.pump();
  assert.ok((await teal!.commit('H')).ok);
  await f.network.pump();
  assert.equal(view(host!).turn, 1);
  assert.equal(host!.export(), teal!.export());
  assert.deepEqual(decoded(host!).log, [
    { turn: 0, color: 'C', action: 'D' },
    { turn: 0, color: 'P', action: 'H' },
    { turn: 0, color: 'T', action: 'H' },
  ]);
});

it('a brief interruption leaves the seat assigned and queued actions still resolve', async (t) => {
  const f = fixture();
  t.after(f.close);
  const [host, guest] = await f.start();
  assert.ok((await host!.commit('H')).ok);
  assert.ok((await guest!.commit('H')).ok);
  await f.network.pump((message) => message.from !== 'guest');
  assert.equal(view(host!).turn, 0);
  assert.equal(seat(host!, 'P').ownerId, 'guest');
  assert.equal(seat(host!, 'P').present, true);
  await f.network.pump();
  assert.equal(view(host!).turn, 1);
  assert.equal(host!.export(), guest!.export());
});

it('a confirmed departure releases a saved colour while the remaining player can submit', async (t) => {
  const f = fixture();
  t.after(f.close);
  const [host, guest] = await f.start();
  await playTurn(f.network, [host!, guest!]);
  const before = host!.export();
  const refreshed = f.join('refreshed');
  await f.network.pump();
  assert.equal(refreshed.color(), null);
  assert.equal(seat(refreshed, 'P').canClaim, false);

  f.network.disconnect('guest');
  await f.network.pump();
  assert.equal(seat(host!, 'P').present, false);
  assert.equal(seat(host!, 'P').name, 'Vale');
  assert.equal(view(host!).canCommit, true);
  assert.ok((await host!.commit('D')).ok);
  await f.network.pump();
  assert.equal(host!.export(), before);
  assert.equal(view(host!).turn, 1);
  assert.equal(seat(refreshed, 'P').canClaim, true);
  assert.ok(refreshed.requestSeat('P').ok);
  await f.network.pump();
  assert.equal(refreshed.color(), 'P');
  assert.equal(seat(refreshed, 'P').name, 'Vale');
  assert.equal(refreshed.export(), before);
  assert.ok((await refreshed.commit('H')).ok);
  await f.network.pump();
  assert.equal(view(host!).turn, 2);
  assert.equal(host!.export(), refreshed.export());
});

it('explicit Leave releases a seat before the transport reports its departure', async (t) => {
  const f = fixture();
  t.after(f.close);
  const host = f.create();
  const guest = f.join('guest', { reportDeparture: false });
  await f.network.pump();
  assert.ok(guest.ready(true, 'P').ok);
  assert.ok(host.ready().ok);
  await f.network.pump();
  assert.equal(seat(host, 'P').ownerId, 'guest');
  guest.close();
  await f.network.pump();
  assert.deepEqual(view(host).peers, ['guest']);
  assert.equal(seat(host, 'P').ownerId, null);
  assert.equal(seat(host, 'P').present, false);
  assert.equal(view(host).canCommit, true);
});

it('the original invitation synchronizes completed history and hides any pending action', async (t) => {
  const f = fixture();
  t.after(f.close);
  const [host, guest] = await f.start();
  for (let turn = 0; turn < 3; turn++) await playTurn(f.network, [host!, guest!]);
  const completed = host!.export();
  assert.ok((await guest!.commit('A')).ok);
  await f.network.pump();
  const late = f.join('late');
  await f.network.pump();
  assert.equal(late.color(), null);
  assert.equal(view(late).turn, 3);
  assert.equal(view(late).hash, view(host!).hash);
  assert.equal(late.export(), completed);
  assert.deepEqual(view(late).uncommitted, ['C']);
  assert.equal(view(late).canCommit, false);
  assert.equal((await late.commit('H')).ok, false);
});

it('a saved game restores names and completed turns into a fresh room', async (t) => {
  const original = fixture();
  const restored = fixture();
  t.after(original.close);
  t.after(restored.close);
  const players = await original.start();
  await playTurn(original.network, players, ['D', 'A']);
  const save = players[0]!.export();
  const host = restored.resume('new-host', save);
  const guest = restored.join('new-guest');
  await restored.network.pump();
  assert.equal(host.color(), null);
  assert.equal(guest.color(), null);
  assert.deepEqual(view(host).names, { C: 'Rook', P: 'Vale' });
  assert.equal(view(host).turn, 1);
  assert.equal(host.export(), save);
  assert.equal(guest.export(), save);
  assert.ok(host.requestSeat('P').ok);
  assert.ok(guest.requestSeat('C').ok);
  await restored.network.pump();
  assert.equal(seat(host, 'P').name, 'Vale');
  assert.equal(seat(guest, 'C').name, 'Rook');
  assert.deepEqual([host.color(), guest.color()], ['P', 'C']);
  await playTurn(restored.network, [host, guest]);
  assert.equal(view(host).turn, 2);
  assert.equal(host.export(), guest.export());
  assert.equal(players[0]!.export(), save);
});
