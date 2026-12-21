import { useLayoutEffect, useMemo, useState } from 'preact/hooks';
import { Match, previewBoard, TAG_DEFAULTS, type ConfigInput, type TagSettings } from './engine/index.js';
import { BoardPreview } from './board.js';

function randomSeed(): string {
  return Math.floor(Math.random() * 0x100000000).toString(36).slice(0, 6);
}
function messageOf(e: unknown): string {
  return e instanceof Error && e.message ? e.message : String(e);
}

type Form = { mode: string; w: string; h: string; wallPct: string; roster: string } & Record<keyof TagSettings, string>;
const TAG_FIELDS = [['window', 'Minimum window'], ['finalTurn', 'Final world turn'], ['maxRounds', 'Max rounds']] as const;
const SIZES = [{ name: 'Small', w: 9, h: 7 }, { name: 'Standard', w: 16, h: 9 }, { name: 'Large', w: 24, h: 13 }];

export function SetupCard({ onMatch, initialError }: { onMatch: (m: Match) => void; initialError: string }) {
  const [seeds, setSeeds] = useState(() => [randomSeed(), randomSeed(), randomSeed()]);
  const [selected, setSelected] = useState(0);
  const [form, setForm] = useState<Form>(() => ({
    mode: 'bootstrap', w: '16', h: '9', wallPct: '11', roster: 'CP',
    window: String(TAG_DEFAULTS.window), finalTurn: String(TAG_DEFAULTS.finalTurn), maxRounds: String(TAG_DEFAULTS.maxRounds)
  }));
  const [error, setError] = useState(initialError);
  const [wallNotice, setWallNotice] = useState('');
  const seed = seeds[selected]!;
  const layout = useMemo(() => {
    try {
      for (const key of ['w', 'h', 'wallPct'] as const) {
        if (!/^\d+$/.test(form[key])) throw new Error('Use whole numbers for dimensions and walls.');
      }
      const config: ConfigInput = { mode: form.mode, w: +form.w, h: +form.h, wallPct: +form.wallPct,
        seed: seed.trim(), roster: form.roster.split('') };
      if (form.mode === 'tag') {
        config.tag = { window: +form.window, finalTurn: +form.finalTurn, maxRounds: +form.maxRounds };
      }
      const board = previewBoard(config);
      config.wallPct = Math.min(config.wallPct, board.maxWallPct);
      const candidates = seeds.map((seed, i) => {
        if (i === selected) return board;
        try { return previewBoard({ ...config, seed }); } catch { return null; }
      });
      return { config, board, candidates, error: '' };
    } catch (e) { return { config: null, board: null, candidates: [], error: messageOf(e) }; }
  }, [form, seeds, selected]);

  useLayoutEffect(() => {
    if (layout.config && +form.wallPct > layout.config.wallPct) {
      const wallPct = String(layout.config.wallPct);
      setForm((old) => ({ ...old, wallPct }));
      setWallNotice('Walls reduced to ' + wallPct + '% for this board.');
    }
  }, [form.wallPct, layout.config?.wallPct]);

  function update(key: keyof Form | 'seed', value: string) {
    setError(''); setWallNotice('');
    if (key === 'seed') {
      setSeeds((old) => old.map((seed, i) => i === selected ? value : seed));
      return;
    }
    setForm((f) => ({ ...f, [key]: value }));
  }
  function chooseSize(w: number, h: number) {
    setError(''); setWallNotice(''); setForm((f) => ({ ...f, w: String(w), h: String(h) }));
  }
  function reroll() {
    setSeeds([randomSeed(), randomSeed(), randomSeed()]); setSelected(0); setError(''); setWallNotice('');
  }
  const preset = SIZES.find((s) => s.w === +form.w && s.h === +form.h);
  const input = (key: keyof Form | 'seed') => (e: { currentTarget: HTMLInputElement }) => update(key, e.currentTarget.value);
  return (
    <div id="paneNew" class="intro-grid">
      <section class="card setup-controls">
        <h2>Choose a mode</h2>
        <div class="mode-cards" role="group" aria-label="Mode">
          <button data-mode="bootstrap" aria-pressed={form.mode === 'bootstrap'} class="mode-card" onClick={() => update('mode', 'bootstrap')}>
            <strong>Bootstrap</strong><span>Bring the key home to t0.</span>
          </button>
          <button data-mode="tag" aria-pressed={form.mode === 'tag'} class="mode-card" onClick={() => update('mode', 'tag')}>
            <strong>Tag</strong><span>Spend the least time as It.</span>
          </button>
          <button data-mode="sandbox" aria-pressed={form.mode === 'sandbox'} class="mode-card" onClick={() => update('mode', 'sandbox')}>
            <strong>Sandbox</strong><span>Practice moving and inverting.</span>
          </button>
        </div>
        <h2 class="players-heading">Board size {!preset && <span class="mono">· Custom</span>}</h2>
        <div class="preset-buttons" role="group" aria-label="Board size">
          {SIZES.map((s) => <button key={s.name} data-size={s.name} aria-pressed={preset?.name === s.name}
            onClick={() => chooseSize(s.w, s.h)}>{s.name}<small>{s.w} × {s.h}</small></button>)}
        </div>
        <h2 class="players-heading">Players</h2>
        <div class="player-buttons" role="group" aria-label="Players">
          {['CP', 'CPT', 'CPTA'].map((roster) => <button key={roster} data-roster={roster}
            aria-pressed={form.roster === roster} onClick={() => update('roster', roster)}>{roster.length} players</button>)}
        </div>
        <details class="advanced">
          <summary>Advanced</summary>
          <div class="grid2">
            <div>
              <label class="f">Width <input id="fW" type="number" min="5" max="64" step="1" value={form.w} onInput={input('w')} /></label>
              <label class="f">Height <input id="fH" type="number" min="5" max="64" step="1" value={form.h} onInput={input('h')} /></label>
              <label class="f">Walls (%) <input id="fWall" type="number" min="0" max={layout.board?.maxWallPct ?? 45} step="1" value={form.wallPct} onInput={input('wallPct')} /></label>
              {layout.board && <p class="sec">Maximum for this board: {layout.board.maxWallPct}%.</p>}
              {wallNotice && <p class="sec" role="status">{wallNotice}</p>}
            </div>
            <div>
              <label class="f">Seed <input id="fSeed" type="text" maxLength={24} value={seed} onInput={input('seed')} /></label>
              {form.mode === 'tag' && TAG_FIELDS.map(([key, label]) => (
                <label class="f" key={key}>{label}
                  <input type="number" min="1" max="999" step="1" value={form[key]} onInput={input(key)} />
                </label>
              ))}
            </div>
          </div>
        </details>
      </section>
      <section class="card preview-panel">
        <div class="preview-head"><h2>Board preview</h2><span class="mono">{form.w} × {form.h}</span></div>
        {layout.board ? <BoardPreview board={layout.board} /> : <div class="preview-invalid">Enter valid settings to preview the board.</div>}
        <div class="seed-options" role="group" aria-label="Seed candidates">
          {seeds.map((seed, i) => <button key={i} class="seed-option" aria-label={'Select seed ' + (i + 1)}
            aria-pressed={selected === i} onClick={() => { setSelected(i); setError(''); setWallNotice(''); }}>
            {layout.candidates[i] && <BoardPreview board={layout.candidates[i]!} label={'Seed ' + (i + 1) + ' preview'} />}
            <span>{seed || 'Empty seed'}</span>
          </button>)}
          <button id="btnReroll" onClick={reroll}>Reroll</button>
        </div>
        {layout.board && <p class="preview-summary">{form.w} × {form.h} · {form.roster.length} players · {layout.board.walls.length} walls · {(100 * layout.board.walls.length / (layout.board.w * layout.board.h)).toFixed(1)}% actual<br />
          <span class="mono">seed {seed}</span></p>}
        <p id="setupErr" class="err" role="alert">{layout.error || error}</p>
        <button id="btnMake" class="primary create-match" disabled={!layout.config} onClick={() => {
          if (layout.config) onMatch(Match.fromConfig(layout.config));
        }}>Create match</button>
      </section>
    </div>
  );
}
