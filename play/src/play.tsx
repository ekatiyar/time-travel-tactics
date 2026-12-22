import { useEffect, useLayoutEffect, useMemo, useState } from 'preact/hooks';
import { Fragment } from 'preact';
import { COLORS, type Action, type TurnEvent } from './engine/index.js';
import { Board, Swatch } from './board.js';
import { ConnectionDetails, CopyButton, ResumeLink } from './connection.js';
import { direction, frontText, nameOf, sceneAt, tagEnded } from './scene.js';
import type { Session, SessionView } from './session.js';
import { Timeline } from './timeline.js';
import type { Theme } from './ui.js';

function eventText(view: SessionView, e: TurnEvent): string {
  const at = '(' + e.x + ',' + e.y + ')';
  if (e.kind === 'moved') return 'moved to ' + at + ' at t' + e.t;
  if (e.kind === 'held') return 'held ' + at;
  if (e.kind === 'inverted') {
    return 'turned around at ' + at + ', now walking ' + direction(e);
  }
  if (e.kind === 'blocked') {
    return 'was blocked by ' + (e.by ? nameOf(view, e.by) : 'someone') + ' and stayed at ' + at;
  }
  if (e.kind === 'grab') {
    return e.by
      ? 'took the key from ' + nameOf(view, e.by) + ' at ' + at + ' t' + e.t
      : 'picked up the key at ' + at + ' t' + e.t;
  }
  if (e.kind === 'lost') {
    return 'lost the key' + (e.by ? ' to ' + nameOf(view, e.by) : '') + ' at ' + at + ' t' + e.t;
  }
  return 'was stuck';
}

function Legend({ view }: { view: SessionView }) {
  return (
    <div class="legend" id="legend">
      <div>
        {view.roster.map((c) => (
          <span key={c}><Swatch color={c} />{nameOf(view, c)}</span>
        ))}
        <span><i class="direction-key forward" />forward</span>
        <span><i class="direction-key backward" />backward</span>
        <span><i class="direction-key mixed" />mixed directions</span>
      </div>
      <div>
        {view.mode === 'bootstrap' && <span><i class="key-key" />key</span>}
        {view.tag && <span><i class="it-key" />It</span>}
        {view.mode !== 'sandbox' && <span><i class="front-key" />front</span>}
        <span><i class="spawn-key" />spawn</span>
        <span>
          <i class="sw" style="width:6px;height:6px;background:var(--text-muted);opacity:.4" />
          earlier turns
        </span>
        <span>number on a body is its personal index</span>
        <span>a stack shows its first and last index</span>
      </div>
    </div>
  );
}

function Log({ view }: { view: SessionView }) {
  if (!view.events.length) {
    return <ul class="log" id="log"><li class="muted">No turns yet.</li></ul>;
  }
  const groups: { turn: number; rows: TurnEvent[] }[] = [];
  for (const e of view.events) {
    const last = groups[groups.length - 1];
    if (last && last.turn === e.turn) last.rows.push(e);
    else groups.push({ turn: e.turn, rows: [e] });
  }
  groups.reverse();

  return (
    <ul class="log" id="log">
      {groups.map((g, i) => (
        <Fragment key={g.turn}>
          {i > 0 && <li class="turnsep" />}
          {g.rows.map((e, j) => (
            <li key={e.color + ':' + j}>
              <span class="m">m{e.turn}</span>
              <Swatch color={e.color} />
              <span>
                <strong style="font-weight:500;color:var(--text-primary);">{nameOf(view, e.color)}</strong>
                {' '}{eventText(view, e)}
              </span>
            </li>
          ))}
        </Fragment>
      ))}
    </ul>
  );
}

function outcomeText(v: SessionView): string {
  const o = v.outcome;
  if (o.status === 'won') {
    const names = o.winners.map((c) => c === v.me.color ? 'You' : nameOf(v, c));
    const last = names.pop()!;
    return (names.length ? names.join(', ') + ' and ' + last : last) + ' won';
  }
  return 'Playing';
}
const LABEL: Record<Action, string> = {
  W: 'up', A: 'left', S: 'down', D: 'right', H: 'hold', I: 'invert'
};
const KEYS: Record<string, Action> = {
  ArrowUp: 'W', ArrowDown: 'S', ArrowLeft: 'A', ArrowRight: 'D',
  w: 'W', a: 'A', s: 'S', d: 'D', W: 'W', A: 'A', S: 'S', D: 'D'
};
const NET_LABEL: Record<string, string> = {
  offline: 'Offline', connecting: 'Connecting', live: 'Connected',
  failed: 'Connection failed'
};

function netState(v: SessionView): 'good' | 'warn' | 'bad' {
  if (v.status === 'offline' || v.status === 'failed') return 'bad';
  if (v.status !== 'live' || v.peersNeeded) return 'warn';
  return 'good';
}

const HISTORY_PRESETS = [0, 2, 4];

function dotFloor(): number {
  return parseFloat(getComputedStyle(document.documentElement)
    .getPropertyValue('--dot-floor')) || 0.14;
}

function Dots({ view }: { view: SessionView }) {
  const order = view.priority.length ? view.priority : view.roster;
  const still = view.uncommitted.map((c) => c === view.me.color ? 'You' : nameOf(view, c));
  const text = 'Priority this turn: ' + order.map((c) => nameOf(view, c)).join(' › ') + '.'
    + (still.length ? ' Still choosing: ' + still.join(', ') + '.' : ' All actions are in.');
  return (
    <div id="pending" class="dots" title={text} aria-label={text}>
      {order.map((c) => (
        <i
          key={c} class="pdot" data-color={c}
          data-state={view.uncommitted.includes(c) ? 'choosing' : 'done'}
          style={{ background: COLORS[c].hex }}
        />
      ))}
    </div>
  );
}

type PlayProps = {
  session: Session; view: SessionView; link: string; onNew: () => void;
  theme: Theme; onTheme: () => void;
};

export function PlayScreen({ session, view, link, onNew, theme, onTheme }: PlayProps) {
  const v = view;

  const [pick, setPick] = useState<Action | null>(null);
  const [actionError, setActionError] = useState('');
  const [scrub, setScrub] = useState<{ turn: number; t: number } | null>(null);
  const maxBack = v.me.horizon;
  const [lookBack, setLookBack] = useState<number | null>(null);
  const [panel, setPanel] = useState<'log' | 'timeline' | 'slider' | null>(null);
  const raised = panel === 'timeline' || panel === 'slider';
  const scrubTo = (t: number) => setScrub({ turn: v.turn, t });

  const back = Math.min(lookBack ?? maxBack, maxBack);
  const focusT = Math.min(scrub && scrub.turn === v.turn ? scrub.t : v.me.t, v.me.horizon);
  const done = !v.uncommitted.includes(v.me.color);
  const over = v.outcome.status !== 'running';
  const forced = !over && v.actions.every(a => a.reason !== null);
  const it = v.tag && v.bodies.some(b => b.color === v.me.color && b.live && b.it);
  const reasons = new Map(v.actions.map(o => [o.action, o.reason]));

  useEffect(() => {
    document.body.classList.add('playing');
    return () => { document.body.classList.remove('playing'); };
  }, []);

  useLayoutEffect(() => {
    function outside(e: PointerEvent) {
      if (!(e.target instanceof Element)) return;
      if (!e.target.closest('.connection')) document.querySelector('details.connection[open]')?.removeAttribute('open');
      if (panel === 'log' && !e.target.closest('#logPanel, #logToggle')) setPanel(null);
      if (raised && !e.target.closest('.history-chart, #timelineToggle, #sl')) setPanel(null);
    }
    function release() {
      setPanel(current => current === 'slider' ? null : current);
    }
    document.addEventListener('pointerdown', outside);
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    return () => {
      document.removeEventListener('pointerdown', outside);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
    };
  }, [panel]);

  const names = v.roster.map((c) => v.names[c] ?? '').join(',');
  const scene = useMemo(
    () => sceneAt(v, focusT, back, v.canCommit, dotFloor()),
    [v.hash, v.me.color, focusT, back, v.canCommit, theme, names]
  );
  const resolved = useMemo(
    () => v.events.filter((e) => e.turn === v.turn - 1),
    [v.hash, v.turn]
  );

  // Prefer hold, then invert, so Commit always names a legal action.
  const active: Action | null = !v.canCommit ? null
    : pick && reasons.get(pick) === null ? pick
      : reasons.get('H') === null ? 'H' : reasons.get('I') === null ? 'I' : null;

  function aim(a: Action) {
    if (!v.canCommit || reasons.get(a) !== null) return;
    setPick(a);
  }

  function commit() {
    if (!active) return;
    const r = session.commit(active);
    if (!r.ok) { setActionError(r.error ?? 'commit failed'); return; }
    setActionError('');
    setPick(null);
  }

  function undo() {
    const r = session.withdraw();
    setActionError(r.ok ? '' : r.error ?? 'could not take it back');
  }

  useLayoutEffect(() => {
    function onKey(e: KeyboardEvent): void {
      const details = document.querySelector('details.connection[open]');
      if (e.key === 'Escape' && (panel || details)) {
        details?.removeAttribute('open');
        setPanel(null);
        e.preventDefault();
        return;
      }
      if (panel || details) return;
      const target = e.target;
      if (target instanceof HTMLElement && target.closest(
        'input, textarea, select, button, summary, a, [contenteditable="true"], [role="button"], [role="slider"]'
      )) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === 'Enter' || e.key === ' ') {
        if (active) { commit(); e.preventDefault(); }
        return;
      }
      if (e.key === 'Escape') {
        if (done) { if (v.canChange) undo(); } else setPick(null);
        e.preventDefault();
        return;
      }
      if (done || over) return;
      const k = KEYS[e.key];
      if (k) { aim(k); e.preventDefault(); }
    }
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); };
  });

  const c = COLORS[v.me.color];
  const net = NET_LABEL[v.status] ?? v.status;
  const threat = !tagEnded(v) && v.fronts.find((f) => f.target === v.me.color);
  const presets = [...new Set([...HISTORY_PRESETS, maxBack].filter((n) => n <= maxBack))]
    .sort((a, b) => a - b);

  const sharing = <>
    <CopyButton id="btnCopyPlay" value={link} label="Copy invite link" />
    <ResumeLink session={session} />
  </>;
  return (
    <div id="play" class="play">
      <div class="hud">
        <strong id="youAre">
          <span class={it ? 'pill it-ring' : 'pill'} title={it ? 'It' : undefined}
            style={{ background: c.hex, color: c.ink }}>{nameOf(v, v.me.color)}</span>
        </strong>
        <span id="youAt" class="mono">
          p{v.me.p} · t{v.me.t} · {direction(v.me)}
        </span>
        {threat && (
          <span class="warnchip" id="frontChip" title={frontText(v, threat)}>
            <i class="tri" style={{ '--front-color': COLORS[threat.color].hex }} />
            {frontText(v, threat)}
          </span>
        )}
        <span class="spacer" />
        <span class="mono" id="turnInfo">
          {over ? outcomeText(v) + ' at turn ' + v.turn : 'turn ' + v.turn}
        </span>
        <ConnectionDetails view={v} sharing={sharing}><span class="mono" id="netInfo">
          <i class="dot" data-state={netState(v)} />
          {(v.peersNeeded ? v.seats.filter(s => !s.present).map(s => COLORS[s.color].name).join(', ') + ' disconnected' : net)}
        </span></ConnectionDetails>
        <button id="logToggle" aria-expanded={panel === 'log'} aria-controls="logPanel"
          onClick={() => setPanel(panel === 'log' ? null : 'log')}>Log</button>
        {panel === 'log' && <section id="logPanel" aria-label="Activity log">
          <h2>Activity log</h2>
          <Log view={v} />
          <Legend view={v} />
          <p class="keyhint">Arrows or WASD to move · Enter or Space to commit · Esc to clear</p>
        </section>}
        <button id="btnTheme" title="Switch between dark and light" onClick={onTheme}>
          {theme === 'light' ? 'Dark' : 'Light'}
        </button>
        <button id="btnNewPlay" onClick={onNew}>New match</button>
      </div>

      <div class="stagearea">
        <div class="boardframe">
          <Board view={v} scene={scene} turn={v.turn} events={resolved}
            picked={active} onPick={v.canCommit ? aim : null} />
        </div>
        {raised && <div id="scrim" />}
      </div>

      <footer class="dock">
        <Timeline view={v} focusT={focusT} lookBack={back} expanded={raised} onScrub={scrubTo} />
        <div class="dockrow">
          <button id="timelineToggle" aria-expanded={raised}
            onClick={() => setPanel(raised ? null : 'timeline')}>
            World history {raised ? '▾' : '▴'}
          </button>
          <input type="range" id="sl" aria-label="World turn" min={0} max={v.me.horizon} value={focusT} step={1}
            style={{ '--fill': (v.me.horizon ? focusT * 100 / v.me.horizon : 0) + '%' }}
            onPointerDown={() => { if (!raised) setPanel('slider'); }}
            onInput={e => scrubTo(+e.currentTarget.value)} />
          <span class="mono" id="slo">t{focusT}</span>
          <div class="seg" id="rd" role="group" aria-label="Earlier turns shown">
            {presets.map(n => (
              <button key={n} data-back={n} class={n === back ? 'on' : ''}
                title={'Show ' + n + ' earlier turns'} aria-pressed={n === back}
                onClick={() => setLookBack(n)}>{n}</button>
            ))}
          </div>
          <div id="actions">
            {over ? <div id="phaseOver"><h3>{outcomeText(v)}</h3></div> : <>
              <Dots view={v} />
              {forced ? <span class="mono">Stuck</span> : done ? <div id="phaseShare">
                <button id="btnUndo" disabled={!v.canChange} onClick={undo}>Change my action</button>
              </div> : <div id="phasePick">
                {(['H', 'I'] as const).map(a => (
                  <button key={a} data-act={a} id={a === 'I' ? 'btnInvert' : undefined}
                    class={active === a ? 'sel' : ''} aria-pressed={active === a}
                    disabled={!v.canCommit || reasons.get(a) !== null} title={reasons.get(a) ?? undefined}
                    onClick={() => aim(a)}>{a === 'H' ? 'Hold' : 'Turn around'}</button>
                ))}
                <button id="btnCommit" class="primary" disabled={!active} onClick={commit}>
                  {active ? 'Commit ' + LABEL[active] : 'Commit'}
                </button>
              </div>}
            </>}
          </div>
        </div>
        {(actionError || v.error) && <div class="err" role="alert" id="netErr">{actionError || v.error}</div>}
      </footer>
    </div>
  );
}
