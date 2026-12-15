import { useCallback, useEffect, useState } from 'preact/hooks';
import { diagnostics } from './diagnostics.js';
import { Match } from './engine/index.js';
import { newRoomId, PeerChannel, type RoomLoader } from './transport.js';
import { Session } from './session.js';
import { ConnectionDetails } from './connection.js';
import { SetupCard } from './setup.js';
import { Lobby, ResumePreview, type SavedGame } from './lobby.js';
import { PlayScreen } from './play.js';

export type Theme = 'dark' | 'light';
const THEME_KEY = 'tbtt-theme';

export function readTheme(): Theme {
  try {
    return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export function applyTheme(t: Theme): void {
  document.documentElement.setAttribute('data-theme', t);
  try { localStorage.setItem(THEME_KEY, t); } catch { /* storage off */ }
}

type Startup = { match?: Match; room?: string; saved?: SavedGame; error?: string };

function startupFromLink(): Startup {
  const raw = location.hash.slice(1);
  if (raw.startsWith('join=')) {
    const room = raw.slice(5);
    return /^[0-9a-f]{32}$/.test(room) ? { room } : { error: 'Invalid invitation.' };
  }
  if (!raw.startsWith('resume=')) return {};
  try {
    const saved = Match.fromExport(decodeURIComponent(raw.slice(7)));
    if (!saved.ok) return { error: saved.error };
    diagnostics.history(saved.value.match);
    return { saved: saved.value };
  } catch { return { error: 'The match link is malformed.' }; }
}

export function App({ loadRoom }: { loadRoom: RoomLoader }) {
  const [theme, setTheme] = useState<Theme>(readTheme);
  const [startup, setStartup] = useState<Startup>(startupFromLink);
  const [live, setLive] = useState<Session | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [, setTick] = useState(0);
  const redraw = useCallback(() => setTick(n => n + 1), []);

  function open(initial: Startup, room = initial.room ?? newRoomId()) {
    live?.close();
    history.replaceState(null, '', '#join=' + room);
    const channel = PeerChannel('tbtt-' + room, loadRoom);
    const common = { channel, diagnostics, onChange: redraw };
    setLive(initial.saved
      ? new Session({ ...common, entry: 'resume', ...initial.saved })
      : initial.match
        ? new Session({ ...common, entry: 'create', match: initial.match })
        : new Session({ ...common, entry: 'join' }));
    setStartup(initial);
    setName(null);
  }
  useEffect(() => { if (startup.room) open(startup); }, []);
  useEffect(() => {
    if (!live) return;
    const leave = () => live.close();
    const restore = (e: PageTransitionEvent) => { if (e.persisted) location.reload(); };
    window.addEventListener('pagehide', leave);
    window.addEventListener('pageshow', restore);
    return () => {
      window.removeEventListener('pagehide', leave);
      window.removeEventListener('pageshow', restore);
      live.close();
    };
  }, [live]);

  const view = live?.view();
  function newMatch() {
    if (view?.started && !window.confirm('Start a new match? The current match will be left.')) return;
    live?.close();
    setLive(null); setStartup({}); setName(null);
    history.replaceState(null, '', location.pathname + location.search);
  }
  function toggleTheme() {
    const next: Theme = theme === 'light' ? 'dark' : 'light'; applyTheme(next); setTheme(next);
  }
  if (live && view && (view.phase === 'playing' || view.phase === 'ended')) {
    return <PlayScreen session={live} view={view} link={location.href}
      onNew={newMatch} theme={theme} onTheme={toggleTheme} />;
  }
  return <div class="wrap intro-wrap">
    <header class="intro-header"><h1>Time travel tactics</h1>
      <button id="btnTheme" title="Switch between dark and light" onClick={toggleTheme}>{theme === 'light' ? 'Dark' : 'Light'}</button></header>
    <main id="setup">
      {!live && (startup.saved
        ? <ResumePreview saved={startup.saved} resume={() => open(startup)} cancel={newMatch} />
        : <SetupCard initialError={startup.error ?? ''} onMatch={match => open({ match })} />)}
      {!live && <ConnectionDetails />}
      {live && !view && <section id="pickCard" class="card lobby-card">
        <p id="pickWait" role="status">{live.status.state === 'failed' ? 'Could not connect.' :
          live.status.peers.length ? 'Looking for the host…' : 'Looking for players…'}</p>
        <p id="pickErr" class="err">{live.status.detail}</p>
        <ConnectionDetails pending={live.status} />
        <button id="btnNewLobby" onClick={newMatch}>New match</button>
      </section>}
      {live && view && <Lobby creator={!!startup.match} session={live} view={view} link={location.href}
        onRetry={!startup.room && (!view.started || !view.localColor) ? () => open(startup, location.hash.slice(6)) : undefined}
        onNew={newMatch} name={name} setName={setName} />}
    </main>
  </div>;
}
