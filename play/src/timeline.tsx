import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { JSX } from 'preact';
import { COLORS, type ViewBody } from './engine/index.js';
import { chartHeight, instrumentAt } from './instrument.js';
import { describe, direction, frontText, nameOf, plural, tagEnded } from './scene.js';
import type { SessionView } from './session.js';

const TICK = 'font-family:var(--mono);font-size:10px;pointer-events:none;';
const ROW_LABEL = 'font-size:12px;fill:var(--text-primary);pointer-events:none;';
const ROW_SUB = 'font-family:var(--mono);font-size:11px;fill:var(--text-secondary);pointer-events:none;';

type TimelineProps = {
  view: SessionView;
  focusT: number;
  lookBack: number;
  expanded: boolean;
  onScrub: (turn: number) => void;
};

export function Timeline(props: TimelineProps) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = box.current!;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const count = props.view.roster.length;
  return <div class="history-space" style={{ height: chartHeight(count, false) }}>
    <div ref={box} class="history-chart" style={{ height: chartHeight(count, props.expanded) }}
      id={props.expanded ? 'instrument' : 'strip'}>
      {width > 0 && <Chart {...props} width={width} />}
    </div>
  </div>;
}

function Chart({ view, focusT: focus, lookBack, width, expanded, onScrub }: TimelineProps & {width: number}) {
  const { height: H, horizon, colW, x, ticks, fog, locked, left, right, top, bottom, rows } =
    useMemo(() => instrumentAt(view, width, expanded), [view, width, expanded]);
  const lo = Math.max(0, focus - lookBack);

  function marker(b: ViewBody, y: number) {
    const hex = COLORS[b.color].hex;
    const radius = b.live ? (expanded ? 5.5 : 4) : (expanded ? 3.5 : 2.5);
    return (
      <g key={b.p}>
        {b.it && <circle class="it-ring" cx={x(b.t)} cy={y} r={radius + (b.live ? 3 : 2)}
          stroke="var(--it)" stroke-width="1.5" fill="none" pointer-events="none" />}
        <circle class={b.live ? 'time-head' : undefined} data-direction={direction(b)}
          cx={x(b.t)} cy={y} r={radius} fill={b.dir === 1 ? hex : 'var(--surface-1)'}
          stroke={hex} stroke-width={b.live ? 2.5 : expanded ? 1.5 : 1}>
          <title>{describe(view, b)}</title>
        </circle>
      </g>
    );
  }

  function scrub(e: JSX.TargetedPointerEvent<SVGSVGElement>) {
    const svg = e.currentTarget;
    const t = Math.floor((e.clientX - svg.getBoundingClientRect().left - left) / colW);
    if (t < 0 || t > horizon) return;
    if (e.type === 'pointerdown') svg.setPointerCapture(e.pointerId);
    if (svg.hasPointerCapture(e.pointerId) && t !== focus) onScrub(t);
  }

  return (
    <svg width={width} height={H} viewBox={`0 0 ${width} ${H}`} role="img" onPointerDown={scrub} onPointerMove={scrub}
      aria-label={"Every player's bodies across world turns t0 to t" + horizon}>
      <defs>
        <pattern id="tl-fog" width="8" height="8" patternUnits="userSpaceOnUse"
          patternTransform="rotate(45)">
          <rect width="8" height="8" fill="var(--surface-1)" />
          <rect width="1.5" height="8" fill="var(--border)" />
        </pattern>
        {/* Names are player-supplied, so the label block is clipped to its gutter. */}
        <clipPath id="tl-gutter">
          <rect x="0" y="0" width={left - (view.tag ? 39 : 5)} height={H} />
        </clipPath>
      </defs>

      {locked && (
        <rect class="locked-history" x={locked.x} y={top} width={locked.w} height={bottom - top}
          fill="var(--text-muted)" fill-opacity="0.28">
          <title>{locked.before === 1 ? 'Locked · t0' : 'Locked · t0–t' + (locked.before - 1)}</title>
        </rect>
      )}
      <rect x={x(lo) - colW / 2} y={top} width={colW * (focus - lo + 1)} height={bottom - top}
        fill="var(--text-secondary)" opacity="0.07" />
      <rect x={x(focus) - colW / 2} y={top} width={Math.max(colW, 2)} height={bottom - top}
        fill="var(--accent-br)" opacity="0.16" />
      {fog && (
        <rect x={fog.x} y={top} width={fog.w} height={bottom - top} rx="3" fill="url(#tl-fog)">
          <title>{'unexplored · t' + fog.from + ' onward'}</title>
        </rect>
      )}

      {ticks.map((t) => (
        <g key={t}>
          <line x1={x(t)} x2={x(t)} y1={top} y2={bottom} stroke="var(--border)" opacity="0.5" />
          <text x={x(t)} y={H - 8} text-anchor="middle"
            style={TICK + 'fill:' + (t === focus ? 'var(--text-primary)' : 'var(--text-muted)')}>
            t{t}
          </text>
        </g>
      ))}

      {rows.map((r, i) => {
        const hex = COLORS[r.color].hex;
        const laneY = (lane: number) => r.laneY(lane) - r.top;
        const lastLeg = r.legs[r.legs.length - 1];
        // Past your horizon a player has no live body, so the newest one you can see stands in.
        const newest = r.live ?? lastLeg?.bodies[lastLeg.bodies.length - 1] ?? null;
        const live = r.live;
        const liveY = laneY(r.legs.find((leg) => live && leg.bodies.includes(live))?.lane ?? 0);
        const fronts = view.fronts.filter(f => f.color === r.color && f.t <= horizon);
        return (
          <g class="history-row" key={r.color} style={{ transform: `translateY(${r.top}px)` }}>
            {expanded && i > 0 && (
              <line x1={left} x2={right} y1="-3" y2="-3"
                stroke="var(--border)" />
            )}
            <g clip-path="url(#tl-gutter)">
              <circle cx="8" cy={laneY(0) - (expanded ? 4 : 0)} r="4.5" fill={hex} />
              <text x="18" y={laneY(0) + (expanded ? 0 : 4)}
                style={ROW_LABEL + (r.color === view.me.color ? 'font-weight:600;' : '')}>
                {nameOf(view, r.color)}
              </text>
              {expanded && newest && (
                <text x="3" y={laneY(0) + 14} style={ROW_SUB + (r.live ? '' : 'opacity:.45;')}>
                  {'p' + newest.p + ' · ' + (newest.dir === 1 ? 'fwd' : 'back')}
                  <title>{describe(view, newest)}</title>
                </text>
              )}
              {expanded && r.scrolledOff > 0 && (
                <text x="3" y={laneY(0) + 26} style={ROW_SUB}>
                  {'+' + r.scrolledOff + ' earlier'}
                  <title>
                    {nameOf(view, r.color) + ': '
                      + plural(r.scrolledOff, 'earlier leg') + ' above this window'}
                  </title>
                </text>
              )}
            </g>

            {view.tag && (
              <text class="tag-score" data-color={r.color} x={left - 9} y={laneY(0) + (expanded ? 0 : 4)}
                text-anchor="end" aria-label={nameOf(view, r.color) + ' score ' + view.tag.scores[r.color]}>
                {view.tag.scores[r.color]}
              </text>
            )}
            {!expanded && view.bodies.map(b => b.color === r.color && !b.live && marker(b, laneY(0) - 3 * b.dir))}
            {expanded && r.legs.map((leg, j) => {
              const ly = laneY(leg.lane);
              const first = leg.bodies[0]!;
              const last = leg.bodies[leg.bodies.length - 1]!;
              const fade = j === r.legs.length - 1 ? 1 : 0.55;
              const prev = j > 0 ? r.legs[j - 1]! : null;
              const from = prev ? laneY(prev.lane) : ly;
              const prevLast = prev?.bodies[prev.bodies.length - 1];
              const stub = Math.min(26, colW * 0.5);
              return (
                <g key={j}>
                  <line x1={x(first.t)} x2={x(last.t)} y1={ly} y2={ly}
                    stroke={hex} stroke-width="2" opacity={fade} />
                  {leg.brokenBefore ? (
                    // The unseen inversion joins these legs beyond the hatch.
                    <g stroke={hex} stroke-width="2.5" stroke-dasharray="3 4"
                      stroke-linecap="round" opacity={Math.min(fade, 0.7)}>
                      {prevLast && (
                        <line x1={x(prevLast.t) + 4} x2={x(prevLast.t) + 4 + stub}
                          y1={from} y2={from} />
                      )}
                      <line x1={x(first.t) + 4} x2={x(first.t) + 4 + stub} y1={ly} y2={ly} />
                    </g>
                  ) : prev ? (
                    // Fold away from the new heading to join bodies at the same world turn.
                    <path
                      d={`M${x(first.t)},${from}`
                        + `a7,${(ly - from) / 2} 0 0 ${first.dir === 1 ? 0 : 1} 0,${ly - from}`}
                      fill="none" stroke={hex} stroke-width="2.5" opacity={fade}
                    />
                  ) : null}
                  {leg.bodies.map(b => !b.live && marker(b, ly))}
                </g>
              );
            })}

            {live && marker(live, liveY)}
            {fronts.map((f, index) => (
              <g key={index} class="front-tick" fill={hex} aria-label={frontText(view, f)}
                transform={`translate(${x(f.t)},${expanded ? 4 : 8})`}>
                <title>{frontText(view, f)}</title>
                <path d="M-4,3 L0,-4 L4,3 Z" />
                {expanded && f.target && !tagEnded(view) &&
                  <text class="front-eta" x="6" y="3" style={ROW_SUB}>{f.gap}</text>}
              </g>
            ))}
          </g>
        );
      })}
    </svg>
  );
}
