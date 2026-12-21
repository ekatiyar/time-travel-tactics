import type { MetaTurn } from './types.js';

export type TimelineEvent<V> = {
  origin: number; source: number; value: V; front: number; counts: boolean; turn: MetaTurn;
};
export type Reading<V> = { event: TimelineEvent<V>; offset: number };

// A front breaks events whose origins it crosses.
export class Timeline<V> {
  private _events: TimelineEvent<V>[] = [];
  private _show: (v: V) => string;

  constructor(show: (v: V) => string) { this._show = show; }

  record(origin: number, value: V, turn: MetaTurn): TimelineEvent<V> {
    const previous = this.at(origin);
    const source = previous ? this._events.indexOf(previous.event) : -1;
    const e: TimelineEvent<V> = { origin, source, value, front: origin, counts: true, turn };
    this._events.push(e);
    return e;
  }

  advance(step: number): TimelineEvent<V>[] {
    const broken: TimelineEvent<V>[] = [];
    const displace = (from: number, to: number) => {
      for (const other of this._events) {
        if (other.counts && other.origin > from && other.origin <= to) {
          other.counts = false;
          broken.push(other);
        }
      }
    };
    for (const e of this._events) {
      if (!e.counts) continue;
      const from = e.front;
      e.front += step;
      displace(from, e.front);
    }
    if (!broken.length) return broken;

    // Restoring an earlier steal can change the source of a later one.
    const steals = this._events.filter(e => e.source >= 0).sort((a, b) => a.origin - b.origin);
    for (const e of steals) {
      if (e.counts || this.at(e.origin)?.event !== this._events[e.source]) continue;
      e.counts = true;
      displace(e.origin, e.front);
    }
    return broken;
  }

  at(i: number): Reading<V> | null {
    let fallback: TimelineEvent<V> | null = null;
    for (let k = this._events.length - 1; k >= 0; k--) {
      const e = this._events[k]!;
      if (i < e.origin || i > e.front) continue;
      if (e.counts) return { event: e, offset: i - e.origin };
      if (!fallback) fallback = e;
    }
    return fallback ? { event: fallback, offset: i - fallback.origin } : null;
  }

  events(): readonly TimelineEvent<V>[] { return this._events.slice(); }

  digest(): string {
    return this._events
      .map((e) => e.origin + ':' + e.source + ':' + e.front + ':' + (e.counts ? 1 : 0) + ':' + e.turn + ':' + this._show(e.value))
      .join(';');
  }
}
