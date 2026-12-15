import { it } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, messageType, seat, view } from './helpers/queued-channel.js';

it('opening and closing an invitation observes the lobby without occupying a seat', async (t) => {
  const f = fixture();
  t.after(f.close);
  const host = f.create();
  assert.equal(host.color(), 'C');
  const visitor = f.join('visitor');
  assert.equal(visitor.view(), null);
  await f.network.pump();
  assert.equal(visitor.color(), null);
  assert.equal(view(visitor).suggested, 'P');
  assert.equal(seat(host, 'P').ownerId, null);

  visitor.close();
  await f.network.pump();
  assert.equal(seat(host, 'P').ownerId, null);
  const next = f.join('next');
  await f.network.pump();
  assert.equal(next.color(), null);
  assert.equal(view(next).suggested, 'P');
  assert.ok(next.ready(true, 'P').ok);
  await f.network.pump();
  assert.equal(next.color(), 'P');
  assert.equal(seat(host, 'P').ready, true);
  assert.equal(view(host).started, false);
});

it('the creator can switch colours, and editing a valid name clears that seat’s readiness', async (t) => {
  const f = fixture(['C', 'P', 'T']);
  t.after(f.close);
  const host = f.create();
  const guest = f.join('guest');
  await f.network.pump();
  assert.ok(host.join('Rook', 'C').ok);
  assert.ok(host.requestSeat('T').ok);
  await f.network.pump();
  assert.equal(host.color(), 'T');
  assert.equal(seat(host, 'T').name, 'Rook');
  assert.equal(seat(host, 'C').ownerId, null);
  assert.equal(view(guest).suggested, 'C');
  assert.ok(guest.join('Vale', 'P').ok);
  await f.network.pump();
  assert.ok(host.ready().ok);
  assert.ok(guest.ready().ok);
  await f.network.pump();
  assert.ok(guest.join('Newname', 'P').ok);
  await f.network.pump();
  assert.equal(seat(host, 'P').name, 'Newname');
  assert.equal(seat(host, 'P').ready, false);
  assert.equal(seat(host, 'T').ready, true);
  assert.equal(view(host).started, false);
});

it('simultaneous claims preserve the first owner and let the other guest claim the next colour', async (t) => {
  const f = fixture(['C', 'P', 'T']);
  t.after(f.close);
  const host = f.create();
  const first = f.join('zz');
  const second = f.join('aa');
  await f.network.pump();
  assert.equal(view(first).suggested, 'P');
  assert.equal(view(second).suggested, 'P');
  assert.ok(first.join('Vale', 'P').ok);
  assert.ok(second.join('Nim', 'P').ok);
  const stale = f.network.messages.find((message) => message.from === 'aa' && messageType(message) === 'seat');
  assert.ok(stale);
  await f.network.pump((message) => message.from !== 'aa');
  assert.equal(first.color(), 'P');
  await f.network.pump();
  assert.equal(seat(host, 'P').ownerId, 'zz');
  assert.equal(second.color(), null);
  assert.equal(view(second).suggested, 'T');
  assert.ok(second.join('Nim', 'T').ok);
  await f.network.pump();
  f.network.inject(stale);
  await f.network.pump();
  assert.equal(first.color(), 'P');
  assert.equal(second.color(), 'T');
  assert.equal(seat(host, 'T').name, 'Nim');
});

it('a new tab whose early claim is rejected can reclaim that colour after the old tab leaves', async (t) => {
  const f = fixture();
  t.after(f.close);
  const host = f.create();
  const old = f.join('old');
  const replacement = f.join('new');
  await f.network.pump();
  assert.ok(old.join('Vale', 'P').ok);
  assert.ok(replacement.join('Vale', 'P').ok);
  await f.network.pump();
  assert.equal(old.color(), 'P');
  assert.equal(replacement.color(), null);
  assert.equal(view(replacement).suggested, null);

  f.network.disconnect('old');
  await f.network.pump();
  assert.equal(seat(host, 'P').ownerId, null);
  assert.equal(view(replacement).suggested, 'P');
  assert.ok(replacement.join('Vale', 'P').ok);
  await f.network.pump();
  assert.equal(replacement.color(), 'P');
  assert.equal(seat(host, 'P').ownerId, 'new');
});

it('only the creator can remove guests or reset the lobby, and play removes those privileges', async (t) => {
  const f = fixture();
  t.after(f.close);
  const host = f.create();
  const guest = f.join('guest');
  await f.network.pump();
  assert.ok(host.requestSeat('P').ok);
  await f.network.pump();
  assert.ok(guest.join('Vale', 'C').ok);
  await f.network.pump();
  assert.equal(guest.remove('P').ok, false);
  assert.equal(guest.reset().ok, false);
  await f.network.pump();
  assert.equal(host.color(), 'P');
  assert.equal(guest.color(), 'C');

  assert.ok(host.remove('C').ok);
  await f.network.pump();
  assert.equal(guest.color(), null);
  assert.equal(seat(host, 'C').ownerId, null);
  assert.ok(guest.join('Vale', 'C').ok);
  await f.network.pump();
  assert.ok(host.reset().ok);
  await f.network.pump();
  assert.equal(host.color(), 'C');
  assert.equal(guest.color(), null);
  assert.equal(seat(host, 'C').ready, false);
  assert.ok(guest.ready(true, 'P').ok);
  assert.ok(host.ready().ok);
  await f.network.pump();
  assert.equal(view(host).phase, 'playing');
  assert.equal(host.remove('P').ok, false);
  assert.equal(host.reset().ok, false);
  await f.network.pump();
  assert.equal(view(host).phase, 'playing');
  assert.equal(guest.color(), 'P');
});

it('an invitation for an empty room waits for a host', async (t) => {
  const f = fixture();
  t.after(f.close);
  const host = f.create();
  host.close();
  const guest = f.join('guest');
  await f.network.pump();
  assert.equal(guest.view(), null);
  assert.equal(guest.color(), null);
  assert.equal((await guest.commit('H')).ok, false);
});
