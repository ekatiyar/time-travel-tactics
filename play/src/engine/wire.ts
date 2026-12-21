import { normalizeConfig } from './board.js';
import { tagSettings } from './modes/tag.js';
import { ORDER, isAction, isColor, isModeId, metaTurn, validName } from './types.js';
import type {
  Action, Color, Config, DecodedExport, LogEntry, Result
} from './types.js';

function group(m: RegExpExecArray, i: number): string {
  const v = m[i];
  if (v === undefined) throw new Error('pattern group ' + i + ' did not match');
  return v;
}

export const Wire = {
  encodeMatchCode: function (c: Config): string {
    const settings = c.mode === 'tag' ? tagSettings(c.tag) : null;
    const suffix = settings ? ':' + [settings.window, settings.finalTurn, settings.maxRounds].join('.') : '';
    return 'M2:' + c.mode + ':' + c.w + 'x' + c.h + ':' + c.wallPct + ':' + c.seed + ':' + c.roster.join('') + suffix;
  },
  decodeMatchCode: function (s: unknown): Result<Config> {
    const raw = String(s == null ? '' : s).trim();
    const m = /^M2:([a-z]{1,16}):(\d{1,3})x(\d{1,3}):(\d{1,2}):([A-Za-z0-9_-]{1,24}):([CPTA]{1,4})(?::(\d{1,3})\.(\d{1,3})\.(\d{1,3}))?$/.exec(raw);
    if (!m) return { ok: false, error: 'not a match code (expected something like M2:bootstrap:16x9:11:19f4:CPTA)' };
    const mode = group(m, 1);
    if (!isModeId(mode)) return { ok: false, error: 'match code names an unknown mode ' + mode };
    const roster = group(m, 6).split('').filter(isColor);
    if (new Set(roster).size !== roster.length) return { ok: false, error: 'match code repeats a colour' };
    const config = { mode, w: +group(m, 2), h: +group(m, 3), wallPct: +group(m, 4), seed: group(m, 5), roster };
    if (mode !== 'tag') return m[7] ? { ok: false, error: 'unexpected Tag settings' } : { ok: true, value: config };
    if (!m[7]) return { ok: false, error: 'missing Tag settings' };
    try {
      const tag = { window: +m[7], finalTurn: +group(m, 8), maxRounds: +group(m, 9) };
      return { ok: true, value: normalizeConfig({ ...config, tag }) };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  },

  encodeTurn(config: Config, actions: Record<Color, Action>): string {
    return ORDER.filter(c => config.roster.includes(c)).map(c => c + actions[c]).join('');
  },
  encodeExport(
    config: Config, log: string, names: Readonly<Partial<Record<Color, string>>> | null
  ): string {
    const nm = ORDER.filter((c) => config.roster.includes(c) && validName((names ?? {})[c])).map((c) => c + '~' + (names ?? {})[c]);
    return 'X1:' + Wire.encodeMatchCode(config) + '|' + log + '|' + nm.join(',');
  },
  decodeExport: function (raw: unknown): Result<DecodedExport> {
    const s = String(raw == null ? '' : raw).trim();
    if (s.slice(0, 3) !== 'X1:') return { ok: false, error: 'not an export string (it should start with X1:)' };
    const parts = s.slice(3).split('|');
    if (parts.length < 2 || parts.length > 3) {
      return { ok: false, error: 'export string is missing its action section' };
    }
    const mc = Wire.decodeMatchCode(parts[0]);
    if (!mc.ok) return { ok: false, error: 'export carries a bad match code: ' + mc.error };

    const names: Partial<Record<Color, string>> = {};
    const nameParts = (parts[2] ?? '').length ? parts[2]!.split(',') : [];
    for (const part of nameParts) {
      const nm = /^([CPTA])~([A-Za-z0-9_-]{1,12})$/.exec(part);
      if (!nm) return { ok: false, error: 'bad name entry "' + part + '" in export' };
      const c = group(nm, 1);
      if (!isColor(c)) throw new Error('pattern and alphabet disagree');
      if (mc.value.roster.includes(c)) names[c] = group(nm, 2);
    }

    const rest = parts[1]!, log: LogEntry[] = [];
    const groups = rest.length ? rest.split(',') : [];
    for (let turn = 0; turn < groups.length; turn++) {
      const g = groups[turn]!;
      if (!g || g.length % 2) return { ok: false, error: 'malformed action group at turn ' + turn };
      for (let i = 0; i < g.length; i += 2) {
        const color = g[i]!, action = g[i + 1]!;
        if (!isColor(color) || !isAction(action)) {
          return { ok: false, error: 'bad action "' + g.slice(i, i + 2) + '" at turn ' + turn };
        }
        log.push({ turn: metaTurn(turn), color: color, action: action });
      }
    }
    return { ok: true, value: { config: mc.value, log: log, names: names } };
  }
};
