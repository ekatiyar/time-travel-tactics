import assert from 'node:assert/strict';
import type { Channel, ChannelStatus } from '../../play/src/transport.js';
import { Match, Wire } from '../../play/src/engine/index.js';
import type { Action, Color, ConfigInput } from '../../play/src/engine/index.js';
import { Session } from '../../play/src/session.js';

export type Delivery = { from: string; to: string; text: string };

export function messageType(message: Delivery): string {
  try { return (JSON.parse(message.text) as { type?: string }).type ?? ''; }
  catch { return ''; }
}

export class QueuedNetwork {
  readonly messages: Delivery[] = [];
  readonly sent: Delivery[] = [];
  private ends = new Map<string, Channel>();
  private connected = (_from: string, _to: string) => true;

  setLinks(connected: (from: string, to: string) => boolean): void {
    this.connected = connected;
    this.report();
  }

  private peers(id: string): string[] {
    return [...this.ends.keys()].filter((peer) => peer !== id && this.connected(id, peer));
  }

  connect(id: string, { reportDeparture = true } = {}): Channel {
    if (this.ends.has(id)) throw new Error('duplicate peer ' + id);
    let listener: Channel['onStatus'] = null;
    const status = (): ChannelStatus => this.status(id);
    const channel: Channel = {
      id,
      onMessage: null,
      get onStatus() { return listener; },
      set onStatus(fn) { listener = fn; fn?.(status()); },
      send: (text, target?: string) => {
        if (!this.ends.has(id)) return;
        for (const to of this.peers(id)) if (target === undefined || target === to) {
          const message = { from: id, to, text };
          this.messages.push(message);
          this.sent.push({ ...message });
        }
      },
      close: () => {
        if (!this.ends.delete(id)) return;
        listener?.({ state: 'offline', peers: [], detail: null });
        if (reportDeparture) this.report();
      }
    };
    this.ends.set(id, channel);
    this.report();
    return channel;
  }

  disconnect(id: string): void { this.ends.get(id)?.close(); }

  private status(id: string): ChannelStatus {
    const peers = this.peers(id);
    return { state: peers.length ? 'live' : 'connecting', peers, detail: null };
  }

  private report(): void {
    for (const [id, channel] of this.ends) channel.onStatus?.(this.status(id));
  }

  deliverWhere(predicate: (message: Delivery) => boolean): number {
    const selected = this.messages.filter(predicate);
    for (const message of selected) {
      this.messages.splice(this.messages.indexOf(message), 1);
      this.inject(message);
    }
    return selected.length;
  }

  inject(message: Delivery): void {
    this.ends.get(message.to)?.onMessage?.(message.text, message.from);
  }

  async pump(predicate: (message: Delivery) => boolean = () => true): Promise<void> {
    let idle = 0;
    for (let cycle = 0; cycle < 200; cycle++) {
      const delivered = this.deliverWhere(predicate);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (delivered === 0 && !this.messages.some(predicate)) idle++;
      else idle = 0;
      if (idle === 6) return;
    }
    throw new Error('queued network did not settle within 200 delivery cycles');
  }
}

const NAMES = { C: 'Rook', P: 'Vale', T: 'Nim', A: 'Ash' };

export function fixture(
  roster: Color[] = ['C', 'P'],
  network = new QueuedNetwork(),
  overrides: Partial<Omit<ConfigInput, 'roster'>> = {}
) {
  const config: ConfigInput = { mode: 'sandbox', w: 16, h: 9, wallPct: 0, seed: 'network', ...overrides, roster };
  const sessions: Session[] = [];
  const keep = (session: Session) => { sessions.push(session); return session; };
  const create = (id = 'host') => keep(new Session({ entry: 'create', channel: network.connect(id), match: Match.fromConfig(config) }));
  const join = (id: string, options?: Parameters<QueuedNetwork['connect']>[1]) =>
    keep(new Session({ entry: 'join', channel: network.connect(id, options) }));
  const resume = (id: string, save: string) => {
    const restored = Match.fromExport(save);
    assert.ok(restored.ok);
    return keep(new Session({ entry: 'resume', channel: network.connect(id), ...restored.value }));
  };
  const start = async (ids = ['host', 'guest', 'third', 'fourth']) => {
    const players = roster.map((_, i) => i === 0 ? create(ids[i]!) : join(ids[i]!));
    await network.pump();
    players.forEach((player, i) => assert.ok(player.join(NAMES[roster[i]!], roster[i]!).ok));
    await network.pump();
    assert.deepEqual(players.map((player) => player.color()), roster);
    players.forEach((player) => assert.ok(player.ready().ok));
    await network.pump();
    assert.ok(players.every((player) => view(player).canCommit));
    return players;
  };
  return { network, config, create, join, resume, start, close: () => sessions.forEach((session) => session.close()) };
}

export function view(session: Session) {
  const current = session.view();
  assert.ok(current, 'expected a synchronized session');
  return current;
}

export function seat(session: Session, color: Color) {
  const row = view(session).seats.find((candidate) => candidate.color === color);
  assert.ok(row, `expected the ${color} seat`);
  return row;
}

export function decoded(session: Session) {
  const result = Wire.decodeExport(session.export());
  assert.ok(result.ok);
  return result.value;
}

export async function playTurn(network: QueuedNetwork, players: readonly Session[], actions?: readonly Action[]) {
  for (const [i, player] of players.entries()) assert.ok((await player.commit(actions?.[i] ?? 'H')).ok);
  await network.pump();
}
