import { Match } from '../play/src/engine/index.js';
import type { Action, Color } from '../play/src/engine/index.js';
import { Session } from '../play/src/session.js';
import type { Channel, ChannelStatus, Room, RoomAction } from '../play/src/transport.js';

export type RoomOptions = { peers: string[]; remoteName: string; hostOnly?: boolean };
type Packet = { text: string; sender: string; target: string };
type FixtureRoom = Room & { connectHost: (id: string, saved?: string) => void };

declare global {
  interface Window {
    __tbtt: RoomOptions & {
      claim: () => void;
      consent: () => void;
      commit: (action: string, color?: string) => Promise<void>;
      views: () => Array<{ localColor: string | null; canCommit: boolean } | null>;
      inject: (text: string, sender?: string) => void;
      depart: (id?: string) => void;
      connectHost: (id: string, saved?: string) => void;
      connectGuest: (id: string) => void;
      claimGuest: (id: string, color: Color) => void;
    };
  }
}

export function makeRoom(options: RoomOptions): FixtureRoom {
  const localId = 'ui-player';
  const channels = new Map<string, Channel>();
  const sessions = new Map<string, Session>();
  const queue: Packet[] = [];
  let action: RoomAction | null = null;
  let draining = false;

  function flush() {
    if (draining) return;
    draining = true;
    queueMicrotask(() => {
      for (const { text, sender, target } of queue.splice(0)) {
        if (sender !== localId && !channels.has(sender)) continue;
        if (target === localId) action?.onMessage?.(text, { peerId: sender });
        else channels.get(target)?.onMessage?.(text, sender);
      }
      draining = false;
      if (queue.length) flush();
    });
  }

  function send(text: string, sender: string, target?: string) {
    const connected = sender !== localId && options.hostOnly ? [localId] : [localId, ...channels.keys()];
    const recipients = target ? connected.filter((id) => id === target) : connected;
    for (const recipient of recipients) {
      if (recipient !== sender) queue.push({ text, sender, target: recipient });
    }
    flush();
  }

  function connect(id: string, saved?: string, host = false): Session {
    const status: ChannelStatus = {
      state: 'live', peers: [localId, ...(options.hostOnly ? [] : [...channels.keys()])], detail: null,
    };
    const channel: Channel = {
      id, onMessage: null, onStatus: null,
      send: (text, target) => send(text, id, target), close: () => {},
    };
    let listener: Channel['onStatus'] = null;
    Object.defineProperty(channel, 'onStatus', {
      get: () => listener,
      set: (callback: Channel['onStatus']) => {
        listener = callback;
        callback?.(status);
      },
    });
    channels.set(id, channel);
    let session: Session;
    if (saved) {
      const imported = Match.fromExport(saved);
      if (!imported.ok) throw new Error(imported.error);
      const { match, names } = imported.value;
      session = new Session({ channel, match, names, entry: 'resume' });
      session.requestSeat('C');
    } else if (host) {
      const match = Match.fromConfig({ mode: 'sandbox', w: 5, h: 5, wallPct: 0, seed: 'tst', roster: ['C', 'P'] });
      session = new Session({ channel, match, entry: 'create' });
      session.join(options.remoteName);
    } else {
      session = new Session({ channel, entry: 'join' });
    }
    sessions.set(id, session);
    return session;
  }

  const room: FixtureRoom = {
    onPeerJoin: null, onPeerLeave: null,
    getPeers: () => Object.fromEntries([...channels.keys()].map((id) => [id, {}])),
    makeAction: () => (action = { send: (text, sendOptions) => send(text, localId, sendOptions?.target), onMessage: null }),
    leave: () => { for (const session of sessions.values()) session.close(); },
    connectHost: (id, saved) => {
      connect(id, saved, true);
      room.onPeerJoin?.(id);
    },
  };
  for (const id of options.peers) connect(id);

  Object.assign(window.__tbtt, {
    claim: () => {
      const peers = [...sessions.values()];
      const available = peers[0]?.view()?.seats.filter((seat) => !seat.ownerId) ?? [];
      for (const [index, session] of peers.entries()) {
        const view = session.view();
        const color = available[index]?.color;
        if (!view || !color || view.localColor) continue;
        if (view.started) session.requestSeat(color);
        else session.join(index === 0 ? options.remoteName : `Peer${index + 1}`, color);
      }
    },
    consent: () => {
      for (const session of sessions.values()) {
        if (!session.view()?.started) session.ready();
      }
    },
    commit: async (value: string, color = 'P') => {
      const session = [...sessions.values()].find((peer) => peer.color() === color);
      if (!session) throw new Error(`no fixture owner for ${color}`);
      const result = await session.commit(value as Action);
      if (!result.ok) throw new Error(result.error ?? 'fixture submission failed');
    },
    views: () => [...sessions.values()].map((session) => session.view()),
    inject: (text: string, sender = 'foreign') => action?.onMessage?.(text, { peerId: sender }),
    depart: (id = options.peers[0]) => {
      if (!id) return;
      channels.delete(id);
      sessions.get(id)?.close();
      sessions.delete(id);
      room.onPeerLeave?.(id);
    },
    connectHost: room.connectHost,
    connectGuest: (id: string) => {
      connect(id);
      room.onPeerJoin?.(id);
    },
    claimGuest: (id: string, color: Color) => sessions.get(id)?.requestSeat(color),
  });
  return room;
}
