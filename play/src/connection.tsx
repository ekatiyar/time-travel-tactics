import { useEffect, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { diagnostics } from './diagnostics.js';
import { plural } from './scene.js';
import type { Session, SessionView } from './session.js';
import type { ChannelStatus } from './transport.js';

export function CopyButton(
  { id, value, label }:
  { id: string; value: string | (() => string); label: string }
) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  return (
    <>
      <button
        id={id}
        onClick={async () => {
          setState('idle');
          try {
            await navigator.clipboard.writeText(typeof value === 'function' ? value() : value);
            setState('copied');
            setTimeout(() => { setState('idle'); }, 1200);
          } catch {
            setState('failed');
          }
        }}
      >
        {state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : label}
      </button>
      {state === 'failed' && (
        <div id={typeof value === 'function' ? 'diagnosticsCopyErr' : 'copyErr'} class="err">{typeof value === 'function' ? 'Use Download diagnostics instead.' : id === 'btnCopyResume' ? 'Select and copy this saved game link.' : 'Could not copy the link. Copy it from the address bar.'}
          {id === 'btnCopyResume' && typeof value === 'string' && <input readOnly value={value} onFocus={e => e.currentTarget.select()} />}</div>
      )}
    </>
  );
}

function downloadDiagnostics() {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([diagnostics.json()], { type: 'application/json' }));
  link.download = 'tactics-' + new Date().toISOString().replaceAll(':', '-') + '.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function ConnectionDetails({ view, children, pending, onRetry, sharing }: {
  view?: SessionView; children?: ComponentChildren; pending?: ChannelStatus; onRetry?: () => void; sharing?: ComponentChildren;
}) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (view) diagnostics.record('phase', { phase: view.phase, peers: view.peers.length });
  }, [view?.phase, view?.peers.length]);
  const joining = !!pending || view?.phase === 'connecting';
  useEffect(() => {
    setSlow(false);
    if (!joining) return;
    const timer = setTimeout(() => {
      diagnostics.record('join-timeout');
      setSlow(true);
    }, 20_000);
    return () => clearTimeout(timer);
  }, [joining]);
  const status = pending?.state ?? view?.status;
  const failed = status === 'failed' || status === 'offline';
  const retry = (failed && !children) || (joining && slow);
  const controls = <div class="diagnostic-actions">
    {retry && <button onClick={() => {
      diagnostics.record('retry');
      diagnostics.flush();
      if (onRetry) onRetry(); else location.reload();
    }}>Retry</button>}
    <CopyButton id="copyDiagnostics" value={() => diagnostics.json()} label="Copy diagnostics" />
    <button onClick={downloadDiagnostics}>Download diagnostics</button>
  </div>;
  if (retry) return <div class="connection">
    {!failed && <p role="status">Still trying to connect. Check that everyone has the same link open.</p>}
    {controls}
  </div>;
  return <details class="connection">
    <summary aria-label="Connection details">{children ?? 'Connection details'}</summary>
    <div class="connection-panel">
      {view && <p class="sec">{plural(view.peers.length, 'peer')} connected · {view.phase}</p>}
      {view?.detail && <p>{view.detail}</p>}
      {sharing && view && <p id="hashInfo" class="mono">state {view.hash}</p>}
      {sharing}
      {controls}
    </div>
  </details>;
}

export function ResumeLink({ session }: { session: Session }) {
  const url = new URL(location.href);
  url.hash = 'resume=' + encodeURIComponent(session.export());
  if (url.href.length > 64_000) return <p class="err">This game is too long for a resume link.</p>;
  return <CopyButton id="btnCopyResume" value={url.href} label="Copy resume link" />;
}
