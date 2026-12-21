import type { Diagnostics } from './diagnostics.js';
import { COLORS, Match, ORDER, validName, type Action, type Color, type View } from './engine/index.js';
import { decode, encode, type Turn, type Message, type Request, type Seats, type State } from './protocol.js';
import type { Channel, ChannelStatus } from './transport.js';

type Names = Partial<Record<Color, string>>;
type Result = { ok: boolean; error: string | null };
const yes: Result = { ok: true, error: null };
const no = (error: string): Result => ({ ok: false, error });

export type SessionOptions = {
  diagnostics?: Diagnostics; channel: Channel; onChange?: () => void;
} & ({ entry: 'join' } | { entry: 'create' | 'resume'; match: Match; names?: Names | null });

export type SeatView = {
  color: Color; name: string | null; ownerId: string | null; present: boolean; ready: boolean;
  isLocal: boolean; isHost: boolean; canClaim: boolean;
};
export type SessionView = View & {
  started: boolean; names: Names; seats: SeatView[]; peers: string[]; detail: string | null; peersNeeded: number;
  status: ChannelStatus['state']; uncommitted: Color[]; canChange: boolean; error: string | null;
  phase: 'connecting' | 'lobby' | 'playing' | 'full' | 'mismatch' | 'ended';
  hostId: string | null; localId: string | null; localColor: Color | null; suggested: Color | null;
  canReady: boolean; canEditName: boolean; canCommit: boolean;
};

// Compare completed turns because different histories can share a short board hash.
function compatible(a: string, b: string, compareNames: boolean): boolean {
  const [board, left = '', names] = a.split('|'), [other, right = '', more] = b.split('|');
  return board === other && (!compareNames || names === more) &&
    (!left || !right || left === right || left.startsWith(right + ',') || right.startsWith(left + ','));
}

export class Session {
  private readonly ch: Channel;
  private readonly log?: Diagnostics;
  private readonly changed: () => void;
  private readonly creator: boolean;
  private match: Match | null = null;
  private names: Names = {};
  private save = '';
  private started = false;
  private seats: Seats = {};
  private host: string | null = null;
  private epoch = 0;
  private revision = 0;
  private seq = 0;
  private seen = new Map<string, number>();
  private submitted: Color[] = [];
  private choices = new Map<Color, Action>();
  private mine: Action | null = null;
  private reclaiming: Color | null = null;
  private closed = false;
  private error: string | null = null;
  status: ChannelStatus = { state: 'connecting', peers: [], detail: null };

  constructor(o: SessionOptions) {
    this.ch = o.channel;
    this.log = o.diagnostics;
    this.changed = o.onChange ?? (() => {});
    this.creator = o.entry === 'create';
    this.started = o.entry === 'resume';
    if (o.entry !== 'join') {
      this.match = o.match;
      this.names = o.names ?? {};
      this.remember();
    }
    this.log?.record('session', { entry: o.entry });
    this.ch.onMessage = (text, sender) => {
      if (this.closed || !this.status.peers.includes(sender)) return;
      const m = decode(text);
      if (!m) return this.reject('invalid envelope');
      this.log?.record('received', { type: m.type });
      this.receive(m, sender);
    };
    this.ch.onStatus = status => this.connections(status);
  }

  private reject(reason: string) { this.log?.record('rejected', { reason }); }
  private send(m: Message, target?: string) {
    this.log?.record('sent', { type: m.type });
    this.ch.send(encode(m), target);
  }
  private remember() {
    const match = this.match!;
    this.save = match.export(this.names);
    this.log?.history(match);
    this.log?.record('history', { turn: match.currentTurn(), hash: match.stateHash() });
  }
  private get hosting() { return !!this.host && this.host === this.ch.id; }
  private get roster() { return this.match?.config().roster ?? []; }
  color(owner = this.ch.id): Color | null {
    return ORDER.find(c => this.seats[c]?.owner === owner) ?? null;
  }
  private available() { return this.roster.find(c => !this.seats[c]) ?? null; }
  export() { return this.save; }

  private connections(status: ChannelStatus) {
    const old = this.status.peers;
    this.status = status;
    if (!this.ch.id) return this.changed();
    if (!this.host && this.match && !this.epoch) {
      this.host = this.ch.id;
      this.epoch = 1;
      if (this.creator) this.seats.C = { owner: this.host, name: 'Coral', ready: false };
    }
    if (this.host && !this.hosting && !status.peers.includes(this.host)) this.transfer();
    if (this.hosting) {
      for (const id of old) if (!status.peers.includes(id)) this.release(id);
      this.publish();
    } else {
      for (const id of status.peers) if (!old.includes(id)) this.send({ type: 'hello' }, id);
      this.changed();
    }
  }

  private release(id: string) {
    const color = this.color(id);
    if (!color) return;
    delete this.seats[color];
    this.choices.delete(color);
    this.log?.record('departure', { color });
  }

  private transfer() {
    const successor = this.roster.map(c => this.seats[c]?.owner)
      .find(id => id && id !== this.host && (id === this.ch.id || this.status.peers.includes(id)));
    const departed = this.host;
    this.host = successor ?? null;
    if (departed) this.release(departed);
    this.revision = 0;
    this.submitted = [];
    this.choices.clear();
    if (!this.host || !this.color()) {
      this.host = null;
      this.send({ type: 'hello' });
      return;
    }
    this.epoch++;
    this.log?.record('transfer', { epoch: this.epoch, local: this.hosting });
    if (!this.hosting) return;
    for (const s of Object.values(this.seats)) {
      if (s.owner !== this.ch.id && !this.status.peers.includes(s.owner)) this.release(s.owner);
    }
    if (this.mine) this.choices.set(this.color()!, this.mine);
  }

  private publish(target?: string, includeHistory = true) {
    if (this.error || !this.hosting) return;
    const match = this.match!;
    this.submitted = [...this.choices.keys()];
    this.send({ type: 'state', epoch: this.epoch, seq: ++this.revision, seats: this.seats,
      started: this.started, submitted: this.submitted, turn: match.currentTurn(),
      hash: match.stateHash(), save: includeHistory ? this.save : undefined }, target);
    this.changed();
  }

  private receive(m: Message, sender: string) {
    if (this.error) return;
    switch (m.type) {
      case 'hello': return this.publish(sender);
      case 'leave':
        if (sender === this.host) this.transfer();
        if (this.hosting) this.release(sender);
        this.publish();
        this.changed();
        return;
      case 'turn': return this.receiveTurn(m, sender);
      case 'state': return this.sync(m, sender);
      case 'conflict':
        if (sender === this.host && m.epoch === this.epoch) this.mismatch();
        return;
      case 'recover': {
        if (!this.hosting || m.epoch !== this.epoch) return;
        const saved = Match.fromExport(m.save);
        if (!saved.ok || saved.value.match.stateHash() !== m.hash) return this.reject('invalid recovery');
        if (!compatible(this.save, m.save, this.started)) return this.mismatch();
        if (this.started && saved.value.match.currentTurn() <= this.match!.currentTurn()) return;
        if (!this.started) {
          for (const c of this.roster) {
            const seat = this.seats[c];
            if (seat) { seat.name = saved.value.names[c] ?? seat.name; seat.ready = true; }
          }
        }
        this.adopt(saved.value.match, saved.value.names);
        this.started = true;
        this.publish();
        return;
      }
      default: if (this.hosting) this.accept(m, sender);
    }
  }

  private mismatch() {
    this.error = 'Histories differ. Choose one resume link and share a new invitation.';
    if (this.hosting) this.send({ type: 'conflict', epoch: this.epoch });
    this.reject('history mismatch');
    this.changed();
  }
  private adopt(match: Match, names: Names) {
    this.match = match;
    this.names = names;
    this.mine = null;
    this.choices.clear();
    this.remember();
  }

  private sync(m: State, sender: string) {
    if (m.epoch < this.epoch || (m.epoch === this.epoch && sender === this.host && m.seq <= this.revision)) return;
    const transfer = sender !== this.host || m.epoch !== this.epoch || !this.revision;
    let match = this.match, names = this.names;
    if (m.save === undefined) {
      if (transfer || !this.started || !m.started || match?.currentTurn() !== m.turn || match.stateHash() !== m.hash) {
        return this.send({ type: 'hello' }, sender);
      }
    } else if (!match || this.save !== m.save) {
      const saved = Match.fromExport(m.save);
      if (!saved.ok) return this.reject('invalid history');
      ({ match, names } = saved.value);
    }
    const roster = match.config().roster;
    if (match.stateHash() !== m.hash || match.currentTurn() !== m.turn || (!m.started && m.turn) ||
      Object.keys(m.seats).some(c => !roster.includes(c as Color)) ||
      m.submitted.some(c => !m.seats[c])) return this.reject('invalid state');
    if (this.match && m.save !== undefined && this.save !== m.save && !compatible(this.save, m.save, this.started && m.started)) {
      if (this.started) this.send({ type: 'recover', epoch: m.epoch, save: this.save, hash: this.match.stateHash() }, sender);
      return this.mismatch();
    }
    if (sender !== this.host && m.epoch === this.epoch && this.host) {
      // Isolated successors can meet after the election. Break equal-colour ties by peer ID.
      const rank = (seats: Seats, id: string) => roster.findIndex(c => seats[c]?.owner === id);
      const other = rank(m.seats, sender), current = rank(this.seats, this.host);
      if (other > current || (other === current && sender > this.host)) return;
    }
    if (this.match && this.started && (!m.started || m.turn < this.match.currentTurn())) {
      if (transfer) this.send({ type: 'recover', epoch: m.epoch, save: this.save, hash: this.match.stateHash() }, sender);
      return;
    }
    const previous = this.color();
    const priorSeat = previous && this.seats[previous];
    if (match !== this.match) this.adopt(match, names);
    this.host = sender;
    this.epoch = m.epoch;
    this.revision = m.seq;
    this.seats = m.seats;
    this.started = m.started;
    this.submitted = m.submitted;
    const current = this.color();
    // The successor may never have received our seat before losing the old host.
    if (transfer && previous && priorSeat && !current && !this.seats[previous]) {
      this.reclaiming = previous;
      this.claim(previous, priorSeat.name, priorSeat.ready);
    } else if (current || (this.reclaiming && this.seats[this.reclaiming])) {
      const restored = current === this.reclaiming && !!current;
      this.reclaiming = null;
      if (!restored && current !== previous) this.mine = null;
      if ((transfer || restored) && this.mine && current) this.submit(this.mine);
    } else if (!this.reclaiming) this.mine = null;
    this.changed();
  }

  private request(m: Request): Result {
    if (!this.host || !this.ch.id || this.closed || this.error) return no('No host connected.');
    if (this.hosting) this.accept(m, this.ch.id);
    else this.send(m, this.host);
    return yes;
  }
  private accept(m: Request, sender: string) {
    if (m.epoch !== this.epoch || m.seq <= (this.seen.get(sender) ?? 0)) return this.reject('stale request');
    this.seen.set(sender, m.seq);
    const c = m.color, previous = this.color(sender), match = this.match!;
    if (!this.roster.includes(c)) return this.reject('unknown colour');
    if (m.type === 'seat') {
      if ((this.seats[c] && previous !== c) || (this.started && previous)) {
        this.reject('seat unavailable');
        this.publish(sender);
        return;
      }
      if (previous) delete this.seats[previous];
      this.seats[c] = { owner: sender, name: this.started ? this.names[c] ?? COLORS[c].name : m.name,
        ready: this.started || m.ready };
      this.log?.record('seat', { color: c, ready: this.seats[c]!.ready });
      if (!this.started && this.roster.every(color => this.seats[color]?.ready)) {
        this.started = true;
        for (const color of this.roster) this.names[color] = this.seats[color]!.name;
        this.remember();
      }
    } else {
      if (!this.started || previous !== c || m.turn !== match.currentTurn() || match.outcome().status !== 'running' ||
        (m.action && match.legalActions(c)[m.action] !== null)) return this.reject('invalid submission');
      if (m.action) this.choices.set(c, m.action);
      else this.choices.delete(c);
      if (this.resolveReady(match)) return;
    }
    this.publish(undefined, m.type === 'seat');
    if (m.type === 'seat' && this.started) this.resolveReady(match);
  }

  private resolveReady(match: Match): boolean {
    const roster = this.roster;
    if (roster.some(c => !this.seats[c])) return false;
    let resolved = false;
    while (match.outcome().status === 'running') {
      const actions = Object.fromEntries(this.choices);
      for (const c of roster) {
        if (actions[c]) continue;
        if (!match.forcedStuck(c)) return resolved;
        actions[c] = 'H';
      }
      const start = performance.now();
      if (!match.resolveTurn(actions).ok) {
        this.mismatch();
        return true;
      }
      this.send({ type: 'turn', actions, seats: this.seats, epoch: this.epoch, seq: ++this.revision,
        turn: match.currentTurn(), hash: match.stateHash() });
      this.completed(match, start);
      resolved = true;
    }
    return resolved;
  }

  private receiveTurn(m: Turn, sender: string) {
    const match = this.match;
    if (sender !== this.host || m.epoch !== this.epoch || m.seq <= this.revision || !match) return;
    if (!this.started || m.turn !== match.currentTurn() + 1) return this.send({ type: 'hello' }, sender);
    const roster = this.roster;
    if (Object.keys(m.seats).length !== roster.length || roster.some(c => !m.seats[c])) return this.reject('invalid seats');
    const start = performance.now();
    if (!match.resolveTurn(m.actions).ok) return this.mismatch();
    if (match.stateHash() !== m.hash) {
      // Keep the last verified boundary available for manual recovery.
      const previous = Match.fromExport(this.save);
      if (previous.ok) this.match = previous.value.match;
      return this.mismatch();
    }
    this.seats = m.seats;
    this.revision = m.seq;
    this.completed(match, start);
  }

  private completed(match: Match, start: number) {
    this.mine = null;
    this.submitted = [];
    this.choices.clear();
    this.remember();
    this.log?.record('resolved', { turn: match.currentTurn(), hash: match.stateHash(), ms: Math.round(performance.now() - start) });
    this.changed();
  }

  join(name: string, color = this.color() ?? this.available()): Result {
    if (this.started || !validName(name)) return no('Invalid name.');
    return this.claim(color, name, false);
  }
  private claim(color: Color | null, name: string, ready: boolean) {
    if (!color || (this.seats[color] && this.color() !== color)) return no('Seat unavailable.');
    return this.request({ type: 'seat', epoch: this.epoch, seq: ++this.seq, color, name, ready });
  }
  requestSeat(color: Color): Result {
    const current = this.color();
    if (this.started && current) return no('Already seated.');
    return this.claim(color, current ? this.seats[current]!.name : COLORS[color].name, false);
  }
  ready(ready = true, color = this.color() ?? this.available(), name?: string): Result {
    if (this.started || !color || (name !== undefined && !validName(name))) return no('Cannot ready up.');
    return this.claim(color, name ?? this.seats[color]?.name ?? COLORS[color].name, ready);
  }
  remove(color: Color): Result {
    const seat = this.seats[color];
    if (!this.creator || !this.hosting || this.started || !seat || seat.owner === this.ch.id) return no('Cannot remove player.');
    this.release(seat.owner);
    this.publish();
    return yes;
  }
  reset(): Result {
    if (!this.creator || !this.hosting || this.started) return no('Cannot reset lobby.');
    this.seats = { C: { owner: this.host!, name: 'Coral', ready: false } };
    this.publish();
    return yes;
  }

  private submit(action: Action | null): Result {
    const color = this.color(), match = this.match;
    if (!color || !match || !this.started || match.outcome().status !== 'running' ||
      (action && match.legalActions(color)[action] !== null)) return no('Cannot submit this action.');
    this.mine = action;
    const result = this.request({ type: 'submit', color, action, turn: match.currentTurn(), epoch: this.epoch, seq: ++this.seq });
    this.changed();
    return result;
  }
  commit(action: Action) { return this.submit(action); }
  withdraw() { return this.mine ? this.submit(null) : no('No action to change.'); }

  view(): SessionView | null {
    const match = this.match;
    if (!match) return null;
    const color = this.color(), roster = this.roster, suggested = color ?? this.available();
    const v = match.view(color ?? roster[0]!);
    const names = { ...this.names };
    const seats = roster.map((c): SeatView => {
      const s = this.seats[c];
      if (s) names[c] = s.name;
      return { color: c, name: names[c] ?? null, ownerId: s?.owner ?? null, present: !!s, ready: !!s?.ready,
        isLocal: color === c, isHost: !!s && s.owner === this.host, canClaim: !s && !this.error && (!this.started || !color) };
    });
    const pending = roster.filter(c => !match.forcedStuck(c) && (c === color ? !this.mine : !this.submitted.includes(c)));
    const active = !this.closed && !!this.host && !this.error;
    const over = v.outcome.status !== 'running';
    const phase = this.error ? 'mismatch' : !this.host ? 'connecting' : !suggested ? 'full' :
      this.started && color ? over ? 'ended' : 'playing' : 'lobby';
    const canPlay = active && !!color && this.started && !over;
    return { ...v, started: this.started, names, seats, peers: [...this.status.peers], detail: this.status.detail,
      peersNeeded: seats.filter(s => !s.present).length, status: this.status.state, uncommitted: over ? [] : pending,
      canChange: canPlay && !!this.mine, error: this.error, phase, hostId: this.host, localId: this.ch.id, localColor: color,
      suggested, canEditName: active && !this.started, canReady: active && !!suggested && !this.started,
      canCommit: canPlay && pending.includes(color) };
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.send({ type: 'leave' });
    this.ch.onStatus = null;
    this.ch.onMessage = null;
    this.ch.close();
  }
}
