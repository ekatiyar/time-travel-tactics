import { ACTIONS, DIRS, isAction, isColor, metaTurn, personalIndex, worldTurn } from './types.js';
import type {
  Ack, Action, Body, Color, Config, ConfigInput, MetaTurn, Mode,
  Outcome, Player, Players, Result, TurnContext, Vec, View, WorldTurn
} from './types.js';
import { fnv1a, mulberry32, short } from './hash.js';
import { cellKey, centerOf, genWalls, normalizeConfig, matchSpawn, tileKey, unkey } from './board.js';
import { Wire } from './wire.js';
import { MODES } from './modes/index.js';

type Target = { t: WorldTurn; x: number; y: number; move: boolean };

function priorityFor(seed: string, turn: MetaTurn, roster: readonly Color[]): Color[] {
  const rnd = mulberry32(fnv1a('prio:' + seed + ':' + turn));
  const a = roster.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    const t = a[i]!; a[i] = a[j]!; a[j] = t;
  }
  return a;
}

function hashState(
  byColor: Partial<Record<Color, Body[]>>, players: Players, roster: readonly Color[], digest: string
): string {
  const colors = roster.slice().sort();
  const b = colors.flatMap(c => byColor[c]!).map(o =>
    o.color + o.p + ':' + o.t + ':' + o.x + ':' + o.y + ':' + o.dir + (o.it ? '*' : '') + (o.escape ? '~' : '')
  ).join(';');
  const p = colors.map((c) => {
    const pl = playerOf(players, c);
    return c + pl.dir + ':' + pl.t + ':' + pl.p;
  }).join(';');
  return short(fnv1a(b + '|' + p + '|' + digest));
}

function playerOf(players: Players, c: Color): Player {
  const pl = players[c];
  if (!pl) throw new Error('unknown colour ' + c);
  return pl;
}

function targetOf(pl: Player, action: Action): Target {
  switch (action) {
    case 'I': return { t: pl.t, x: pl.x, y: pl.y, move: false };
    case 'H': return { t: worldTurn(pl.t + pl.dir), x: pl.x, y: pl.y, move: false };
    case 'W': case 'A': case 'S': case 'D': {
      const v = DIRS[action];
      return { t: worldTurn(pl.t + pl.dir), x: pl.x + v[0], y: pl.y + v[1], move: true };
    }
  }
}

export class Match {
  private readonly cfg: Config;
  private readonly mode: Mode<unknown>;
  private readonly modeState: unknown;
  private readonly walls: Set<string>;
  private log = '';
  private readonly bodies: Body[] = [];
  private readonly byColor: Partial<Record<Color, Body[]>> = {};
  private readonly stacks = new Map<string, Body[]>();
  private readonly ctx: TurnContext;
  private turn = metaTurn(0);
  private result: Outcome = { status: 'running' };
  private hash?: string;

  private constructor(config: ConfigInput) {
    const cfg = this.cfg = normalizeConfig(config);
    this.mode = MODES[cfg.mode];
    this.walls = genWalls(cfg);
    const players: Players = {}, spawns: Partial<Record<Color, Vec>> = {};
    for (const color of cfg.roster) {
      const [x, y] = spawns[color] = matchSpawn(cfg, color);
      const player: Player = { color, x, y, dir: 1, t: worldTurn(0), p: personalIndex(0), horizon: worldTurn(0), stuck: false };
      players[color] = player;
      this.byColor[color] = [];
      this.place(player);
    }
    this.modeState = this.mode.init(cfg, this.bodies);
    this.ctx = {
      cfg, players, spawns, center: centerOf(cfg.w, cfg.h), events: [], bodies: this.bodies,
      turn: this.turn, prio: [], actors: [],
      bodyAt: (c, p) => this.byColor[c]?.[p],
      bodiesAt: (t, x, y) => this.stacks.get(cellKey(t, x, y)) ?? []
    };
  }

  static fromConfig(config: ConfigInput): Match { return new Match(config); }

  static fromExport(str: unknown): Result<{ match: Match; names: Partial<Record<Color, string>> }> {
    const decoded = Wire.decodeExport(str);
    if (!decoded.ok) return decoded;
    const { config, log, names } = decoded.value;
    try {
      const match = new Match(config);
      for (let i = 0; i < log.length; i += config.roster.length) {
        const actions: Partial<Record<Color, Action>> = {};
        for (const e of log.slice(i, i + config.roster.length)) {
          if (e.turn !== match.turn || actions[e.color]) throw new Error('Invalid turn in saved game.');
          actions[e.color] = e.action;
        }
        const result = match.resolveTurn(actions);
        if (!result.ok) return result;
      }
      return { ok: true, value: { match, names } };
    } catch (e) {
      return { ok: false, error: String(e instanceof Error ? e.message : e) };
    }
  }

  private place({ color, p, t, x, y, dir }: Player): Body {
    const body = { color, p, t, x, y, dir };
    this.bodies.push(body);
    this.byColor[color]!.push(body);
    const key = cellKey(t, x, y);
    const stack = this.stacks.get(key);
    if (stack) stack.push(body);
    else this.stacks.set(key, [body]);
    return body;
  }

  config(): Config {
    const cfg = { ...this.cfg, roster: this.cfg.roster.slice() };
    if (cfg.tag) cfg.tag = { ...cfg.tag };
    return cfg;
  }
  currentTurn(): MetaTurn { return this.turn; }
  outcome(): Outcome { return this.result; }

  stateHash(): string {
    if (!this.hash) {
      const outcome = this.result.status === 'won' ? 'won:' + this.result.winners.join(',') : 'running';
      const rules = this.cfg.tag ? Wire.encodeMatchCode(this.cfg) + ':' + this.turn : this.cfg.mode;
      this.hash = hashState(this.byColor, this.ctx.players, this.cfg.roster,
        rules + '|' + this.mode.digest(this.modeState) + '|' + outcome);
    }
    return this.hash;
  }

  private blockReason(pl: Player, action: Action): string | null {
    const cfg = this.cfg;
    const tg = targetOf(pl, action);
    if (tg.t < 0) return 'that is before the start of time';
    if (tg.x < 0 || tg.y < 0 || tg.x >= cfg.w || tg.y >= cfg.h) return 'off the board';
    if (this.walls.has(tileKey(tg.x, tg.y))) return 'wall';
    const occupied = this.stacks.has(cellKey(tg.t, tg.x, tg.y));
    if (action !== 'I' && tg.t <= pl.horizon && occupied) return 'occupied';
    return this.mode.blockReason?.(this.modeState, pl, action) ?? null;
  }

  forcedStuck(color: Color): boolean {
    const pl = playerOf(this.ctx.players, color);
    return !!this.mode.blockReason && ACTIONS.every(a => this.blockReason(pl, a) !== null);
  }

  legalActions(color: string): Record<Action, string | null> {
    if (!isColor(color)) throw new Error('unknown colour ' + color);
    const player = playerOf(this.ctx.players, color);
    const out = {} as Record<Action, string | null>;
    for (const action of ACTIONS) {
      out[action] = this.result.status === 'running' ? this.blockReason(player, action) : 'the match is over';
    }
    return out;
  }

  resolveTurn(actions: Partial<Record<Color, Action>>): Ack {
    if (this.result.status !== 'running') return { ok: false, error: 'the match is over' };
    const { roster } = this.cfg;
    if (!actions || Object.keys(actions).length !== roster.length) {
      return { ok: false, error: 'Each player must act exactly once.' };
    }
    for (const color of roster) {
      const action = actions[color];
      if (!Object.hasOwn(actions, color) || !isAction(action)) return { ok: false, error: 'Invalid action for ' + color };
      const reason = this.blockReason(playerOf(this.ctx.players, color), action);
      // A forced hold is occupied, so normal collision resolution leaves the player stuck.
      if (reason && !(action === 'H' && this.forcedStuck(color))) return { ok: false, error: 'illegal: ' + reason };
    }
    const acts = actions as Record<Color, Action>;
    this.ctx.turn = this.turn;
    this.ctx.prio = priorityFor(this.cfg.seed, this.turn, roster);
    this.ctx.actors = this.move(acts);
    this.mode.afterTurn(this.modeState, this.ctx);
    this.result = this.mode.outcome(this.modeState, this.ctx);
    this.log += (this.turn ? ',' : '') + Wire.encodeTurn(this.cfg, acts);
    this.turn = metaTurn(this.turn + 1);
    this.hash = undefined;
    return { ok: true };
  }

  private move(acts: Record<Color, Action>): Body[] {
    const { players, events, turn, prio } = this.ctx;
    const holds = new Set(prio.filter(c => acts[c] === 'H' || acts[c] === 'I'));
    const frozen = new Set<Color>(), bounceBy = new Map<Color, Color>();

    // Each pass either settles all claims or adds a holder or stuck player.
    for (;;) {
      const claim = new Map<string, Color>();
      let changed = false;

      for (const c of prio) {
        if (frozen.has(c) || !holds.has(c)) continue;
        const pl = playerOf(players, c);
        const k = cellKey(targetOf(pl, acts[c]).t, pl.x, pl.y);
        const occupied = acts[c] !== 'I' && this.stacks.has(k);
        if (occupied || claim.has(k)) { frozen.add(c); changed = true; continue; }
        claim.set(k, c);
      }

      for (const c of prio) {
        if (frozen.has(c) || holds.has(c)) continue;
        const pl = playerOf(players, c), tg = targetOf(pl, acts[c]);
        const k = cellKey(tg.t, tg.x, tg.y);
        const taken = this.stacks.get(k)?.[0]?.color ?? claim.get(k);
        if (taken !== undefined) { holds.add(c); bounceBy.set(c, taken); changed = true; continue; }
        claim.set(k, c);
      }

      if (!changed) break;
    }

    const actors: Body[] = [];
    for (const color of prio) {
      const pl = playerOf(players, color), action = acts[color];
      if (frozen.has(color)) {
        pl.stuck = true;
        events.push({ turn, color, kind: 'stuck', t: pl.t, x: pl.x, y: pl.y, by: null, dir: pl.dir });
        continue;
      }
      const previous = this.byColor[color]![pl.p]!;
      // Escaping a locked turn leaves no new obstacle in its history.
      if (previous.escape) {
        const key = cellKey(pl.t, pl.x, pl.y);
        const stack = this.stacks.get(key)!;
        stack.splice(stack.indexOf(previous), 1);
        if (!stack.length) this.stacks.delete(key);
      }
      const tg = targetOf(pl, action);
      const by = bounceBy.get(color) ?? null;
      pl.stuck = false;
      if (action === 'I') pl.dir = pl.dir === 1 ? -1 : 1;
      pl.t = tg.t;
      if (by === null) { pl.x = tg.x; pl.y = tg.y; }
      pl.p = personalIndex(pl.p + 1);
      if (pl.t > pl.horizon) pl.horizon = worldTurn(pl.t);
      actors.push(this.place(pl));
      events.push({
        turn, color,
        kind: by !== null ? 'blocked' : action === 'I' ? 'inverted' : action === 'H' ? 'held' : 'moved',
        t: pl.t, x: pl.x, y: pl.y,
        by, dir: pl.dir
      });
    }

    return actors;
  }

  view(color: string): View {
    if (!isColor(color)) throw new Error('unknown colour ' + color);
    const { cfg, ctx } = this;
    const me = playerOf(ctx.players, color);
    const hz = me.horizon;
    const over = this.result.status !== 'running';
    const walls = Array.from(this.walls).map(unkey).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    const latest: Partial<Record<Color, number>> = {};
    const bodies = [];
    for (const b of this.bodies) {
      if (b.t > hz) continue;
      const live = playerOf(ctx.players, b.color).p === b.p;
      if (b.escape && !live) continue;
      latest[b.color] = b.p;
      bodies.push({ ...b, live });
    }
    const modeView = this.mode.view(this.modeState, {
      center: ctx.center, latest,
      bodyAt: (c, p) => {
        const b = this.byColor[c]?.[p];
        return b && b.t <= hz ? b : undefined;
      }
    }, hz);

    return {
      ...modeView,
      mode: cfg.mode,
      w: cfg.w, h: cfg.h, seed: cfg.seed,
      turn: this.turn, outcome: this.result, hash: this.stateHash(),
      roster: cfg.roster.slice(),
      priority: over ? [] : priorityFor(cfg.seed, this.turn, cfg.roster),
      walls,
      spawns: Object.fromEntries(Object.entries(ctx.spawns).map(([c, s]) => [c, [s[0], s[1]]])),
      center: [ctx.center[0], ctx.center[1]],
      me: {
        color, p: me.p, t: me.t, x: me.x, y: me.y,
        dir: me.dir, horizon: hz, stuck: me.stuck
      },
      bodies,
      events: ctx.events.filter(e => e.t <= hz).map(e => ({ ...e })),
      actions: over ? [] : ACTIONS.map((a) => {
        const tg = targetOf(me, a);
        return {
          action: a, reason: this.blockReason(me, a),
          t: tg.t, x: tg.x, y: tg.y, move: tg.move
        };
      })
    };
  }

  export(names?: Readonly<Partial<Record<Color, string>>> | null): string {
    return Wire.encodeExport(this.cfg, this.log, names ?? null);
  }
}
