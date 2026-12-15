import type { JoinErrorHandler } from '@trystero-p2p/nostr';
import { diagnostics } from './diagnostics.js';

export function newRoomId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
}

export type ChannelState = 'offline' | 'connecting' | 'live' | 'failed';
export type ChannelStatus = { state: ChannelState; peers: string[]; detail: string | null };
export type Channel = {
  id: string | null;
  send: (text: string, target?: string) => void;
  onMessage: ((text: string, peerId: string) => void) | null;
  onStatus: ((s: ChannelStatus) => void) | null;
  close: () => void;
};

// Subscribers need the current state, not just later changes.
function statusPort(ch: Channel, initial: ChannelStatus): (next: ChannelStatus) => void {
  let fn: Channel['onStatus'] = null, cur = initial;
  Object.defineProperty(ch, 'onStatus', {
    get: function () { return fn; },
    set: function (v: Channel['onStatus']) { fn = v; if (fn) fn(copyStatus(cur)); }
  });
  return function (next) { cur = next; if (fn) fn(copyStatus(cur)); };
}
function copyStatus(s: ChannelStatus): ChannelStatus {
  return { state: s.state, peers: s.peers.slice(), detail: s.detail ?? null };
}

export type RoomAction = {
  send: (data: string, options?: { target: string }) => unknown;
  onMessage: ((data: string, context: { peerId: string }) => void) | null;
};
export type Room = {
  makeAction: (namespace: string) => RoomAction;
  leave: () => unknown;
  getPeers: () => Record<string, unknown>;
  onPeerJoin: ((peerId: string) => void) | null;
  onPeerLeave: ((peerId: string) => void) | null;
};
export type RoomLoader = (roomId: string, onJoinError: JoinErrorHandler) => Promise<{
  room: Room; selfId: string; getRelaySockets?: () => Record<string, WebSocket>;
}>;

const joinTrystero: RoomLoader = async (roomId, onJoinError) => {
  const m = await import('@trystero-p2p/nostr');
  // The room ID varies the relay subset while remaining shared by peers.
  return { room: m.joinRoom({ appId: roomId }, roomId, { onJoinError }), selfId: m.selfId, getRelaySockets: m.getRelaySockets };
};

// Trystero keeps a room registered until its asynchronous leave finishes.
const leaving = new Map<string, Promise<void>>();
function leave(roomId: string, room: Room) {
  try {
    const result = room.leave();
    if (!result) return;
    const done = Promise.resolve(result).then(() => {}, () => diagnostics.record('leave-failed'));
    leaving.set(roomId, done);
    void done.then(() => leaving.delete(roomId));
  } catch { diagnostics.record('leave-failed'); }
}

function PeerChannel(roomId: string, loadRoom: RoomLoader = joinTrystero): Channel {
  let room: Room | null = null, act: RoomAction | null = null;
  let peers: string[] = [], closed = false;

  let relayTimer: ReturnType<typeof setInterval> | undefined;
  let failure: string | null = null;
  diagnostics.record('initializing');

  const ch: Channel = {
    id: null,
    onMessage: null,
    onStatus: null,
    send(text, target) {
      if (!act || (target && !peers.includes(target))) return;
      Promise.resolve(act.send(text, target ? { target } : undefined)).catch(() => {
        if (!closed) diagnostics.record('send-failed');
      });
    },
    close: function () {
      if (closed) return;
      closed = true;
      clearInterval(relayTimer);
      diagnostics.record('closed');
      if (room) leave(roomId, room);
      room = null; act = null;
      emit({ state: 'offline', peers: [], detail: null });
    }
  };
  const emit = statusPort(ch, { state: 'connecting', peers: [], detail: null });

  // Trystero callbacks may arrive after close().
  function report(): void {
    if (closed) return;
    emit({ state: peers.length ? 'live' : failure ? 'failed' : 'connecting', peers: peers.slice(), detail: failure });
  }

  const start = () => loadRoom(roomId, ({ error }) => {
    if (closed) return;
    const direct = error.includes('after exchanging SDP');
    diagnostics.record('join-failed', { reason: direct ? 'direct' : 'handshake', peers: peers.length });
    failure = direct ? 'Found a player, but the direct connection failed.' : 'Could not establish a connection with a player.';
    report();
  });
  const previous = leaving.get(roomId);
  (previous ? previous.then(start) : start()).then(function (joined) {
    if (closed) return leave(roomId, joined.room);
    room = joined.room;
    diagnostics.record('discovering');
    const sockets = joined.getRelaySockets;
    if (sockets) {
      let last = '';
      const sample = () => {
        const all = Object.values(sockets());
        const open = all.filter(s => s.readyState === WebSocket.OPEN).length;
        const counts = open + '/' + all.length;
        if (counts !== last) diagnostics.record('relays', { scope: 'tab', open, total: all.length });
        last = counts;
      };
      sample();
      relayTimer = setInterval(sample, 2000);
    }
    ch.id = joined.selfId;
    act = room.makeAction('tbtt2');
    act.onMessage = function (data, context) {
      if (!closed && ch.onMessage) ch.onMessage(String(data), context.peerId);
    };
    room.onPeerJoin = function (id) {
      if (closed || peers.includes(id)) return;
      peers.push(id);
      failure = null;
      diagnostics.record('peer-joined', { peers: peers.length });
      report();
    };
    room.onPeerLeave = function (id) {
      if (closed || !peers.includes(id)) return;
      peers = peers.filter((p) => p !== id);
      diagnostics.record('peer-left', { peers: peers.length });
      report();
    };
    peers = Object.keys(room.getPeers() || {});
    if (peers.length) diagnostics.record('peer-joined', { peers: peers.length });
    report();
  }).catch(function (e: unknown) {
    if (closed) return;
    diagnostics.error('load-error', e);
    emit({ state: 'failed', peers: [], detail: String(e instanceof Error ? e.message : e) });
  });

  return ch;
}

export { PeerChannel, joinTrystero };
