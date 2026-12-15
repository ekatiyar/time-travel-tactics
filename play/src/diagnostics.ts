import type { Match } from './engine/index.js';

const revision = '$Format:%h$';
const limit = 512 * 1024;
const encoder = new TextEncoder();
const eventsKey = 'tbtt.events';
const replayKey = 'tbtt.replay';
type Store = Pick<Storage, 'getItem' | 'setItem'>;
type Fields = Record<string, string | number | boolean | null>;

function environment() {
  const ua = globalThis.navigator?.userAgent ?? '';
  const browser = ua.match(/(?:Edg|Firefox|FxiOS|CriOS|Chrome|Version)\/[\d.]+/g) ?? [];
  return {
    build: revision.startsWith('$') ? 'development' : revision,
    browser: (browser.at(-1) ?? 'unknown').replace('Version/', 'Safari/'),
    os: ua.match(/Android|iPhone|iPad|Windows|Mac OS X|Linux/)?.[0] ?? 'unknown',
    viewport: { width: globalThis.innerWidth, height: globalThis.innerHeight }
  };
}

export class Diagnostics {
  private lines: string[] = [];
  private bytes = 0;
  private pending?: ReturnType<typeof setTimeout>;
  private replay: string | null = null;

  constructor(private storage: Store | null) {
    try {
      this.replay = storage?.getItem(replayKey) ?? null;
      const saved = storage?.getItem(eventsKey);
      if (saved) {
        const lines = saved.split('\n');
        for (const line of lines) JSON.parse(line);
        this.lines = lines;
        this.bytes = encoder.encode(saved).length + 1;
      }
    } catch { /* Storage can be disabled or contain a partial log. */ }
  }

  private save(key: string, value: string) {
    try { this.storage?.setItem(key, value); }
    catch { this.storage = null; }
  }

  // Callers supply labels and counters only. Never pass wire payloads or user input.
  record(event: string, data: Fields = {}) {
    const line = JSON.stringify({ at: new Date().toISOString(), event, ...data });
    this.lines.push(line);
    this.bytes += encoder.encode(line).length + 1;
    while (this.bytes > limit) this.bytes -= encoder.encode(this.lines.shift()!).length + 1;
    if (this.storage && !this.pending) this.pending = setTimeout(() => this.flush(), 250);
  }

  flush() {
    if (!this.pending) return;
    clearTimeout(this.pending);
    this.pending = undefined;
    this.save(eventsKey, this.lines.join('\n'));
  }

  error(source: 'error' | 'rejection' | 'session-error' | 'load-error', error: unknown) {
    // Exception messages and source URLs can contain names, credentials and invitations.
    let kind = 'Error', stack: string | null = null;
    try {
      if (error instanceof Error) {
        const name = error.name;
        if (typeof name === 'string' && /^(Type|Range|Syntax|Reference|URI|Eval|Aggregate)?Error$/.test(name)) kind = name;
        const frames = error.stack?.replace(error.message, '').split('\n') ?? [];
        const location = /^(?:\s*at\s+|[^@]*@).*\/(main|(?:chunk|dist)-[A-Z0-9]{8})\.js:(\d{1,8}):(\d{1,8})\)?$/;
        stack = frames.filter(frame => location.test(frame)).slice(0, 16)
          .map(frame => frame.replace(location, '$1.js:$2:$3')).join('\n') || null;
      }
    } catch { /* Rejection objects can throw on property access. */ }
    this.record(source, { kind, stack });
  }

  history(match: Match) {
    this.replay = match.export();
    this.save(replayKey, this.replay);
  }

  json() {
    this.flush();
    const events = this.lines.map(line => JSON.parse(line));
    return JSON.stringify({ ...environment(), events, replay: this.replay }, null, 2);
  }
}

function tabStorage() {
  try { return globalThis.sessionStorage ?? null; }
  catch { return null; }
}

export const diagnostics = new Diagnostics(tabStorage());
