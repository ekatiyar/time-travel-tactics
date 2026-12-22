import { fnv1a } from '../hash.js';
import { DIRS, MOVES } from '../types.js';
import type { Body, Color, Config, Mode, ModeView, TagSettings, TurnContext } from '../types.js';

export const TAG_DEFAULTS: Readonly<TagSettings> = { window: 10, finalTurn: 30, maxRounds: 60 };

export function tagSettings(settings: TagSettings = TAG_DEFAULTS): TagSettings {
  const { window, finalTurn, maxRounds } = settings;
  if (![window, finalTurn, maxRounds].every(n => Number.isInteger(n) && n >= 1 && n <= 999)) {
    throw new Error('Tag settings must be whole numbers from 1 to 999');
  }
  return { window, finalTurn, maxRounds };
}

export function initialIt(cfg: Config): Color {
  return cfg.roster[fnv1a('tag:' + cfg.seed) % cfg.roster.length]!;
}

type Front = { source: Color; body: Body };
type State = {
  settings: TagSettings;
  leading: number;
  lockedBefore: number;
  scores: Partial<Record<Color, number>>;
  fronts: Front[];
};

function contacts(s: State, turn: TurnContext) {
  const transfers = new Map<Body, Body>();
  for (const actor of turn.actors) {
    if (!actor.it || actor.escape) continue;
    let target: Body | undefined;
    for (const move of MOVES) {
      const [dx, dy] = DIRS[move];
      for (const b of turn.bodiesAt(actor.t, actor.x + dx, actor.y + dy)) {
        if (b.color === actor.color || b.it || transfers.has(b)) continue;
        if (!target || b.p > target.p) target = b;
      }
    }
    if (target) transfers.set(target, actor);
  }
  // Apply together so both sides keep their original eligibility throughout selection.
  for (const [body, actor] of transfers) {
    actor.it = false;
    body.it = true;
    s.fronts.push({ source: actor.color, body });
  }
}

function nextBody(front: Front, turn: TurnContext, lockedBefore: number) {
  const next = turn.bodyAt(front.body.color, front.body.p + 1);
  if (next && !next.it && next.t >= lockedBefore) return next;
}

export const tag: Mode<State> = {
  id: 'tag',
  init(cfg, starts) {
    const first = initialIt(cfg);
    const scores: State['scores'] = {};
    for (const b of starts) {
      b.it = b.color === first;
      scores[b.color] = Number(b.it);
    }
    return { settings: cfg.tag!, leading: 0, lockedBefore: 0, scores, fronts: [] };
  },

  blockReason(s, player, action) {
    const limit = Math.max(0, Math.ceil((s.leading - s.settings.window) / 2));
    const backward = action === 'I' ? player.dir === 1 : player.dir === -1;
    return backward && player.t <= limit ? 'start of available time' : null;
  },

  afterTurn(s, turn) {
    for (const actor of turn.actors) {
      actor.it = turn.bodyAt(actor.color, actor.p - 1)!.it;
      if (actor.t < s.lockedBefore) actor.escape = true;
    }
    contacts(s, turn);
    for (const front of s.fronts) {
      for (let step = 0; step < 2; step++) {
        const next = nextBody(front, turn, s.lockedBefore);
        if (!next) break;
        next.it = true;
        front.body = next;
      }
    }
    for (const actor of turn.actors) s.leading = Math.max(s.leading, actor.t);
    s.lockedBefore = Math.max(0, Math.floor((s.leading - s.settings.window) / 2));
    s.fronts = s.fronts.filter(f => nextBody(f, turn, s.lockedBefore));
    for (const c of turn.cfg.roster) s.scores[c] = 0;
    for (const b of turn.bodies) {
      if (b.it && !b.escape) s.scores[b.color]!++;
    }
  },

  outcome(s, turn) {
    const atLimit = s.leading >= s.settings.finalTurn || turn.turn + 1 >= s.settings.maxRounds;
    const liveIt = turn.cfg.roster.some(c => turn.bodyAt(c, turn.players[c]!.p)?.it);
    if (!atLimit && (liveIt || s.fronts.length > 0)) return { status: 'running' };
    const low = Math.min(...Object.values(s.scores));
    return { status: 'won', winners: turn.cfg.roster.filter(c => s.scores[c] === low) };
  },

  digest: s => JSON.stringify([s.leading, s.scores, s.fronts.map(f => [f.source, f.body.color, f.body.p])]),

  view(s, board, horizon) {
    const fronts: ModeView['fronts'] = [];
    for (const { body, source } of s.fronts) {
      if (body.t > horizon) continue;
      const { color, t, x, y, p } = body;
      fronts.push({ color: source, target: color, t, x, y, gap: board.latest[color]! - p });
    }
    const tag = { scores: { ...s.scores }, lockedBefore: Math.min(s.lockedBefore, horizon + 1) };
    return { tag, fronts, keys: [], keyAtCenter: [] };
  }
};
