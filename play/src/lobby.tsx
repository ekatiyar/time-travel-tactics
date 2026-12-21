import { useState } from 'preact/hooks';
import { COLORS, previewBoard, validName, type BoardPreviewData, type Color, type Match } from './engine/index.js';
import { BoardPreview, Swatch } from './board.js';
import { ConnectionDetails, CopyButton, ResumeLink } from './connection.js';
import { plural } from './scene.js';
import type { Session, SessionView } from './session.js';

export type SavedGame = { match: Match; names: Partial<Record<Color, string>> };

function lobbyStatus(v: SessionView): string {
  if (v.status === 'failed' || v.status === 'offline') return 'Could not connect.';
  if (v.phase === 'connecting') return 'Starting connection…';
  if (v.phase === 'mismatch') return 'Saved game recovery required.';
  if (v.phase === 'full') return 'Match full. All seats are occupied.';
  if (v.started) return 'Choose your colour to return to play.';
  const missing = v.seats.filter((s) => !s.present).length;
  if (missing) return 'Waiting for ' + plural(missing, 'player') + '.';
  return 'Waiting for everyone to be ready.';
}

export function Lobby({ session, view, link, onNew, name, setName, creator, onRetry }: {
  creator: boolean; onRetry?: () => void;
  session: Session; view: SessionView; link: string; onNew: () => void;
  name: string | null; setName: (name: string | null) => void;
}) {
  const [notice, setNotice] = useState('');
  const v = view, local = v.seats.find((s) => s.isLocal);
  const historical = v.started;
  const [selection, select] = useState<Color | null>(null);
  const selected = !local && selection && v.seats.some(s => s.color === selection && s.canClaim) ? selection : v.suggested;
  const typed = name ?? local?.name ?? (selected ? COLORS[selected].name : '');
  const admin = creator && !historical && v.localId && v.localId === v.hostId;
  const badName = !historical && !validName(typed.trim());
  const preview: BoardPreviewData = { w: v.w, h: v.h, roster: v.roster, walls: v.walls, spawns: v.spawns,
    center: v.center, keyAtCenter: v.mode === 'bootstrap' };
  return <section id="pickCard" class="card lobby-card">
    <div class="lobby-head">
      <div><h2>{historical ? 'Resume the match' : 'Match lobby'}</h2>
        <p class="sec">{historical ? 'Claim your colour to continue.' : 'Choose a colour, then edit your name or press Ready.'}</p></div>
      <div class="lobby-actions">
        {v.phase !== 'mismatch' && <CopyButton id="btnCopyJoin" value={link} label="Copy invite link" />}
        {(historical || v.error) && <ResumeLink session={session} />}
        {admin && <button onClick={() => {
          session.reset(); setName(null);
        }}>Reset lobby</button>}
        <button id="btnNewLobby" onClick={onNew}>New match</button>
      </div>
    </div>
    <div class="lobby-grid">
      <div>
        <ul id="pickRows" class="lobby-roster" aria-label="Players">
          {v.seats.map((seat) => <li key={seat.color} data-color={seat.color} class={'lobby-seat' + (seat.isLocal ? ' local' : '')}>
            <div class="seat-heading"><Swatch color={seat.color} /><strong>{COLORS[seat.color].name}</strong>
              <span class="seat-tags">{[seat.isLocal ? 'you' : '', seat.isHost ? 'host' : ''].filter(Boolean).join(' · ')}</span></div>
            {seat.color === selected && !historical ? <label class="seat-name" for="pickName">Name
              <input id="pickName" maxLength={12} disabled={!v.canEditName} value={typed} aria-invalid={badName} aria-describedby="nameErr"
                onInput={(e) => {
                  const text = e.currentTarget.value; setName(text); setNotice('');
                  if (validName(text.trim())) {
                    const result = session.join(text.trim(), seat.color); if (!result.ok) setNotice(result.error ?? 'Could not update name.');
                  } else if (local) session.ready(false);
                }} />
            </label> : <div class="seat-name">{seat.name || ''}</div>}
            <div class={'seat-status' + (seat.ready ? ' ready' : '')}>{seat.present ? historical ? 'Connected' : seat.ready ? 'Ready' : 'Not ready' : historical ? 'Disconnected · seat available' : 'Open seat'}</div>
            {admin && seat.present && !seat.isLocal && <button onClick={() => session.remove(seat.color)}>Remove {COLORS[seat.color].name}</button>}
            {seat.canClaim && (historical || seat.color !== selected) && <button class="claim-seat" onClick={() => {
              if (!historical && !local) { select(seat.color); return; }
              const r = historical ? session.requestSeat(seat.color)
                : session.join(name?.trim() || COLORS[seat.color].name, seat.color);
              setNotice(r.error ?? '');
            }}>{historical ? 'Claim' : 'Choose'} {COLORS[seat.color].name}</button>}
          </li>)}
        </ul>
        {selected && !historical && <p id="nameErr" class="err" role="alert">{badName ? 'Use 1–12 letters, digits, hyphens, or underscores.' : ''}</p>}
        <p id="pickWait" class="lobby-status" role="status">{lobbyStatus(v)}</p>
        <p id="pickErr" class="err" role="alert">{notice || v.error || v.detail || ''}</p>
        {v.hostId && selected && !historical && v.phase !== 'mismatch' && <button id="btnReady" class="primary ready-button" disabled={!v.canReady || badName}
          aria-pressed={!!local?.ready} onClick={() => { const r = session.ready(!local?.ready, selected, typed.trim()); setNotice(r.error ?? ''); }}>
          {local?.ready ? 'Not ready' : 'Ready'}
        </button>}
        <ConnectionDetails view={v} onRetry={onRetry} />
        {v.hostId && v.hostId === v.localId && !local && <p class="sec">You are hosting. You can choose any available seat.</p>}
      </div>
      <div class="lobby-preview"><BoardPreview board={preview} label="Board layout and fixed spawns" />
        <p class="preview-summary">{v.tag && 'Tag · '}{v.w} × {v.h} · {v.walls.length} walls · <span class="mono">seed {v.seed}</span>{historical && ' · Saved turn ' + v.turn}</p>
      </div>
    </div>
  </section>;
}

export function ResumePreview({ saved, resume, cancel }: { saved: SavedGame; resume: () => void; cancel: () => void }) {
  const { match, names } = saved, config = match.config();
  return <section id="resumePreview" class="card lobby-card">
    <h2>Saved game</h2>
    <p>{config.mode[0]!.toUpperCase() + config.mode.slice(1)} · {config.w} × {config.h} · {config.wallPct}% walls · seed {config.seed}</p>
    <p>{plural(match.currentTurn(), 'completed turn')}</p>
    <div class="lobby-preview"><BoardPreview board={previewBoard(config)} label="Saved board layout and spawns" /></div>
    <ul>{config.roster.map(c => <li key={c}><Swatch color={c} /> {names[c] ?? COLORS[c].name}</li>)}</ul>
    <div class="lobby-actions">
      <button id="btnResume" class="primary" onClick={resume}>Resume game</button>
      <button onClick={cancel}>New match</button>
    </div>
  </section>;
}
