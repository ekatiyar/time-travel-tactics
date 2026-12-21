import { MAX_LANES, lanesOf } from './lanes.js';
import type { PlayerLanes } from './lanes.js';
import type { View } from './engine/index.js';

const GUTTER = 78;
const RIGHT = 16;
const LANE_H = 14;
const ROW_TOP = 18;
const ROW_H = MAX_LANES * LANE_H + 12;
const AXIS_H = 26;
const COMPACT_ROW = 17;
const COMPACT_TOP = 6;

export function chartHeight(players: number, expanded: boolean): number {
  return (expanded ? ROW_TOP + players * ROW_H : COMPACT_TOP + players * COMPACT_ROW) + AXIS_H;
}

const FOG_W = 80;

// Keep the axis near a dozen labels however far the horizon reaches.
function tickStep(span: number): number {
  if (span <= 12) return 1;
  if (span <= 60) return 5;
  if (span <= 150) return 10;
  const target = span / 12;
  const scale = 10 ** Math.floor(Math.log10(target));
  return [1, 2, 5, 10].find((n) => n * scale >= target)! * scale;
}

export type InstrumentRow = PlayerLanes & {
  top: number;
  laneY: (lane: number) => number;
};

export type Instrument = {
  height: number;
  horizon: number;
  colW: number;
  x: (t: number) => number;
  ticks: number[];
  locked: { x: number; w: number; before: number } | null;
  fog: { x: number; w: number; from: number } | null;
  left: number;
  right: number;
  top: number;
  bottom: number;
  rows: InstrumentRow[];
};

export function instrumentAt(view: View, width: number, expanded = true): Instrument {
  const horizon = Math.max(0, view.me.horizon);
  const running = view.outcome.status === 'running';

  const left = GUTTER + (view.tag ? 34 : 0);
  const before = view.tag?.lockedBefore ?? 0;
  const right = Math.max(width - RIGHT, left + 1);
  const colW = (right - left - (running ? Math.min(FOG_W, width / 8, (right - left) / 2) : 0)) / (horizon + 1);
  const x = (t: number): number => left + t * colW + colW / 2;

  const lanes = lanesOf(view);
  const rowHeight = expanded ? ROW_H : COMPACT_ROW;
  const inset = expanded ? ROW_TOP : COMPACT_TOP;
  const height = chartHeight(lanes.length, expanded);
  const rows = lanes.map((row, i) => {
    const top = inset + i * rowHeight;
    return { ...row, top, laneY: (lane: number): number => top + (expanded ? 14 + lane * LANE_H : 8) };
  });

  const step = Math.max(tickStep(horizon), Math.ceil(22 / colW));
  const ticks: number[] = [];
  for (let t = 0; t <= horizon; t += step) ticks.push(t);

  const fogX = x(horizon) + colW / 2;

  return {
    height,
    horizon,
    colW,
    x,
    ticks,
    locked: before ? { x: left, w: colW * before, before } : null,
    fog: running ? { x: fogX, w: Math.max(0, right - fogX), from: horizon + 1 } : null,
    left,
    right,
    top: 6,
    bottom: height - AXIS_H + 6,
    rows
  };
}
