import { isAction, isColor, validName, type Action, type Color } from './engine/index.js';

export type Seats = Partial<Record<Color, { owner: string; name: string; ready: boolean }>>;
export type State = {
  type: 'state'; epoch: number; seq: number; started: boolean; seats: Seats;
  submitted: Color[]; turn: number; hash: string; save?: string;
};
export type Request = { epoch: number; seq: number; color: Color } & (
  | { type: 'seat'; name: string; ready: boolean }
  | { type: 'submit'; turn: number; action: Action | null }
);
export type Turn = {
  type: 'turn'; epoch: number; seq: number; turn: number; hash: string; seats: Seats; actions: Partial<Record<Color, Action>>;
};
export type Message = State | Request | Turn
  | { type: 'conflict'; epoch: number }
  | { type: 'recover'; epoch: number; save: string; hash: string }
  | { type: 'hello' | 'leave' };

export function encode(message: Message): string {
  return JSON.stringify(message);
}

function object(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
function count(v: unknown): boolean {
  return Number.isSafeInteger(v) && Number(v) >= 0;
}
function seats(v: unknown): boolean {
  if (!object(v)) return false;
  const owners = new Set<string>();
  for (const [color, s] of Object.entries(v)) {
    if (!isColor(color) || !object(s) || !validName(s.name) || typeof s.ready !== 'boolean' ||
      typeof s.owner !== 'string' || !s.owner || s.owner.length > 160 || owners.has(s.owner)) return false;
    owners.add(s.owner);
  }
  return true;
}

export function decode(text: string): Message | null {
  let m: unknown;
  try { m = JSON.parse(text); } catch { return null; }
  if (!object(m)) return null;
  if (m.type === 'hello' || m.type === 'leave') return { type: m.type };
  if (!count(m.epoch)) return null;
  if (m.type === 'turn') {
    if (!count(m.seq) || !count(m.turn) || typeof m.hash !== 'string' || !seats(m.seats) || !object(m.actions) ||
      !Object.entries(m.actions).every(([c, a]) => isColor(c) && isAction(a))) return null;
    return m as Turn;
  }
  if (m.type === 'conflict') return m as Message;
  if (m.type === 'recover' || m.type === 'state') {
    if (typeof m.hash !== 'string') return null;
    if (m.type === 'recover') return typeof m.save === 'string' ? m as Message : null;
    if (m.save !== undefined && typeof m.save !== 'string') return null;
    if (!count(m.seq) || !count(m.turn) || typeof m.started !== 'boolean' || !seats(m.seats) ||
      !Array.isArray(m.submitted) || m.submitted.length > 4 || !m.submitted.every(isColor)) return null;
    return m as State;
  }
  if (!count(m.seq) || !isColor(m.color)) return null;
  if (m.type === 'seat' && validName(m.name) && typeof m.ready === 'boolean') return m as Request;
  if (m.type === 'submit' && count(m.turn) && (m.action === null || isAction(m.action))) return m as Request;
  return null;
}
