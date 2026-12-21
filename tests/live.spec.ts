import { randomBytes } from 'node:crypto';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import type { Action } from '../play/src/engine/index.js';
import { action, createMatch, fillMatch, stateHash } from './helpers/browser.js';

type Trace = { direction: 'sent' | 'received'; data: string; peer?: string | string[] };
type Packet = {
  type: string; turn?: number; color?: string; action?: string | null; submitted?: string[]; save?: string;
};

declare global {
  interface Window {
    __wire: Trace[];
    __peerId: string;
  }
}

const LIVE = 60_000;
const RESOLVE = 30_000;
const INVITE = /^join=[0-9a-f]{32}$/;

// Wrap the room in place because its callbacks are accessors.
function wireTap(file: string): string {
  return `
import { joinRoom as real, selfId } from './${file}?real';
export * from './${file}?real';

export function joinRoom(config, roomId, callbacks) {
  window.__peerId = selfId;
  const room = real(config, roomId, callbacks);
  const make = room.makeAction.bind(room);
  room.makeAction = (ns, cfg) => {
    const action = make(ns, cfg);
    const send = action.send.bind(action);
    action.send = (data, options) => {
      window.__wire.push({ direction: 'sent', data: String(data), peer: options?.target });
      return send(data, options);
    };
    const receive = Object.getOwnPropertyDescriptor(action, 'onMessage');
    Object.defineProperty(action, 'onMessage', {
      ...receive,
      set(handler) {
        receive.set.call(action, handler && ((data, context) => {
          window.__wire.push({ direction: 'received', data: String(data), peer: context.peerId });
          return handler(data, context);
        }));
      },
    });
    return action;
  };
  return room;
}
`;
}

let contexts: BrowserContext[] = [];
let errors: string[] = [];

test.beforeEach(() => {
  contexts = [];
  errors = [];
});

test.afterEach(async ({}, info) => {
  if (info.status !== info.expectedStatus || errors.length) {
    // A failed join can leave the two browsers in different phases.
    await Promise.allSettled(contexts.map(async (context, i) => {
      const [page] = context.pages();
      if (!page) return;
      const [download] = await Promise.all([
        page.waitForEvent('download', { timeout: 3000 }),
        page.getByText('Download diagnostics', { exact: true }).dispatchEvent('click', {}, { timeout: 2000 }),
      ]);
      await info.attach(`peer-${i + 1}.json`, { path: await download.path(), contentType: 'application/json' });
    }));
  }
  await Promise.all(contexts.map((c) => c.close()));
  contexts = [];
  expect(errors).toEqual([]);
});

async function open(browser: Browser, label: string, fragment = ''): Promise<Page> {
  const context = await browser.newContext();
  contexts.push(context);
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(`page ${label}: ${e.message}`));
  await page.addInitScript(() => { window.__wire = []; });

  // The wire tap loads the real Trystero chunk through the ?real URL.
  await page.route(/\/dist\/[^/?]+\.js(\?|$)/, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/main.js') || url.searchParams.has('real')) return route.continue();
    const file = url.pathname.split('/').pop() ?? '';
    return route.fulfill({ contentType: 'text/javascript', body: wireTap(file) });
  });
  await page.goto('/index.html' + (fragment ? '#' + fragment : ''));
  return page;
}

function dotStates(page: Page): Promise<Record<string, string>> {
  return page.locator('#pending .pdot').evaluateAll(
    (els) => Object.fromEntries(els.map((e) => [e.dataset.color ?? '', e.dataset.state ?? '']))
  );
}

async function wireOf(page: Page, direction: Trace['direction']) {
  return (await page.evaluate(() => window.__wire))
    .filter((entry) => entry.direction === direction)
    .map(({ data, peer }) => ({ packet: JSON.parse(data) as Packet, peer }));
}

function seat(page: Page, color: string) {
  return page.locator(`#pickRows li[data-color="${color}"]`);
}

async function readyAs(page: Page, color: string, name: string) {
  const input = seat(page, color).locator('#pickName');
  await expect(input).toBeEnabled({ timeout: LIVE });
  await input.fill(name);
  await expect(seat(page, color).locator('.seat-tags')).toContainText('you', { timeout: LIVE });
  await page.locator('#btnReady').click();
}

async function copyFragment(page: Page, label: string) {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.bringToFront();
  const details = page.locator('#play details.connection');
  const toggle = details.locator('summary');
  const wasClosed = await details.isVisible() && (await details.getAttribute('open')) === null;
  if (wasClosed) await toggle.click();
  const button = page.getByRole('button', { name: label, exact: true });
  await expect(button).toBeVisible();
  const id = await button.getAttribute('id');
  await button.click();
  await expect(page.locator(`#${id}`)).toHaveText('Copied');
  const clipboard = await page.evaluate(() => navigator.clipboard.readText());
  if (wasClosed) await toggle.click();
  return new URL(clipboard).hash.slice(1);
}

async function createRoom(page: Page, mode: string, roster = 'CP') {
  await createMatch(page, { mode, seed: randomBytes(6).toString('hex'), roster });
  const invite = await copyFragment(page, 'Copy invite link');
  expect(invite).toMatch(INVITE);
  return invite;
}

async function commit(page: Page, key: Action) {
  await action(page, key).click();
  await page.locator('#btnCommit').click();
}

async function expectTurn(pages: Page[], turn: number) {
  await Promise.all(pages.map((page) => expect(page.locator('#turnInfo')).toHaveText(`turn ${turn}`, { timeout: LIVE })));
  const hashes = await Promise.all(pages.map(stateHash));
  expect(new Set(hashes).size, `turn ${turn}: the pages disagree on the state hash`).toBe(1);
}

async function playActions(a: Page, b: Page, turn: number, actA: Action, actB: Action, end = false) {
  await expectTurn([a, b], turn);
  await commit(a, actA);
  await commit(b, actB);
  if (end) {
    await Promise.all([a, b].map((page) => expect(page.locator('#phaseOver')).toBeVisible({ timeout: RESOLVE })));
    expect(await stateHash(a)).toBe(await stateHash(b));
  } else await expectTurn([a, b], turn + 1);
}

async function expectPosition(page: Page, color: 'C' | 'P', tile: string) {
  await expect(page.locator(`#board [data-key="${color}/0"]`)).toHaveAttribute('data-tile', tile);
}

async function reclaim(page: Page, color: 'Coral' | 'Purple', name: string) {
  await page.getByRole('button', { name: `Claim ${color}`, exact: true }).click({ timeout: LIVE });
  await expect(page.locator('#youAre')).toHaveText(name, { timeout: LIVE });
  await expect(page.locator('#btnReady')).toBeHidden();
}

test('only the host receives an unresolved guest choice over real relays', async ({ browser }) => {
  test.setTimeout(180_000);
  const a = await open(browser, 'A');
  const invite = await createRoom(a, 'sandbox', 'CPT');
  const b = await open(browser, 'B', invite);
  await expect(b.locator('#pickRows li')).toHaveCount(3, { timeout: LIVE });
  await expect(b.locator('#pickRows .seat-tags').filter({ hasText: /\byou\b/ })).toHaveCount(0);
  await expect(seat(a, 'P').locator('.seat-status')).toHaveText('Open seat');
  await readyAs(a, 'C', 'Rook');
  await readyAs(b, 'P', 'Vale');
  const c = await open(browser, 'C', invite);
  await readyAs(c, 'T', 'Ash');
  await expectTurn([a, b, c], 0);

  await commit(b, 'A');
  await expect(b.locator('#phaseShare')).toBeVisible();
  await expect.poll(() => dotStates(c)).toEqual({ C: 'choosing', P: 'done', T: 'choosing' });
  const host = await a.evaluate(() => window.__peerId);
  const guest = await b.evaluate(() => window.__peerId);
  const choice = { type: 'submit', turn: 0, color: 'P', action: 'A' };
  expect(await wireOf(b, 'sent')).toContainEqual({ packet: expect.objectContaining(choice), peer: host });
  expect(await wireOf(a, 'received')).toContainEqual({ packet: expect.objectContaining(choice), peer: guest });
  const observed = await wireOf(c, 'received');
  expect(observed.filter(({ packet }) => packet.type === 'submit' || packet.action !== undefined)).toEqual([]);
  const status = observed.find(({ packet }) => packet.type === 'state' && packet.submitted?.includes('P'));
  expect(status).toBeDefined();
  expect(status?.packet.save).toBeUndefined();
  await expectTurn([a, b, c], 0);

  await b.getByRole('button', { name: 'Change my action' }).click();
  await expect.poll(() => dotStates(c)).toEqual({ C: 'choosing', P: 'choosing', T: 'choosing' });
  await commit(b, 'H');
  await expect.poll(() => dotStates(c)).toEqual({ C: 'choosing', P: 'done', T: 'choosing' });
  await commit(a, 'H');
  await commit(c, 'H');
  await expectTurn([a, b, c], 1);
  await expectPosition(b, 'P', '3,3');
});

test('a bootstrap win is reported on both sides over real relays', async ({ browser }) => {
  const a = await open(browser, 'A');
  const invite = await createRoom(a, 'bootstrap');
  const b = await open(browser, 'B', invite);
  await Promise.all([readyAs(a, 'C', 'Rook'), readyAs(b, 'P', 'Vale')]);

  await playActions(a, b, 0, 'D', 'H');
  await a.locator('#logToggle').click();
  await expect(a.locator('#log')).toBeVisible();
  await expect(a.locator('#log')).toContainText('Rook picked up the key at (2,1) t1');
  await a.locator('#logToggle').click();
  await playActions(a, b, 1, 'I', 'H');
  await playActions(a, b, 2, 'H', 'H', true);
  await expect(a.locator('#phaseOver h3')).toHaveText('You won');
  await expect(b.locator('#phaseOver h3')).toHaveText('Rook won');
});

test('Tag peers reach the same scores and win over real relays', async ({ browser }) => {
  const a = await open(browser, 'A');
  await fillMatch(a, { mode: 'tag', seed: 'tag1' });
  await a.getByRole('spinbutton', { name: 'Final world turn', exact: true }).fill('2');
  await a.locator('#btnMake').click();
  const invite = await copyFragment(a, 'Copy invite link');
  expect(invite).toMatch(INVITE);
  const b = await open(browser, 'B', invite);
  await Promise.all([readyAs(a, 'C', 'Rook'), readyAs(b, 'P', 'Vale')]);

  await playActions(a, b, 0, 'H', 'W');
  await playActions(a, b, 1, 'H', 'H', true);

  await expect(a.locator('#phaseOver h3')).toHaveText('Vale won');
  await expect(b.locator('#phaseOver h3')).toHaveText('You won');
  for (const page of [a, b]) {
    await expect(page.locator('#strip .tag-score[data-color="C"]')).toHaveText('2');
    await expect(page.locator('#strip .tag-score[data-color="P"]')).toHaveText('1');
  }
});

test('the surviving guest hosts and keeps its pending choice when Coral rejoins', async ({ browser }) => {
  test.setTimeout(180_000);
  const a = await open(browser, 'A');
  const invite = await createRoom(a, 'sandbox');
  const b = await open(browser, 'B', invite);
  await Promise.all([readyAs(a, 'C', 'Rook'), readyAs(b, 'P', 'Vale')]);
  await playActions(a, b, 0, 'H', 'H');
  await playActions(a, b, 1, 'H', 'H');
  expect(await copyFragment(b, 'Copy invite link')).toBe(invite);
  const boundaryHash = await stateHash(b);

  await commit(b, 'A');
  await expect(a.locator('#pending .pdot[data-color="P"]')).toHaveAttribute('data-state', 'done');
  await a.context().close();
  await expect(b.locator('#netInfo')).toContainText('Coral disconnected', { timeout: LIVE });
  await expect(b.locator('#play')).toBeVisible();
  await expect(b.locator('#phaseShare')).toBeVisible();

  const c = await open(browser, 'C', invite);
  await reclaim(c, 'Coral', 'Rook');
  await expectTurn([b, c], 2);
  expect(await stateHash(c)).toBe(boundaryHash);
  await commit(c, 'H');
  await expectTurn([b, c], 3);
  await expectPosition(b, 'P', '2,3');
});

test('a copied save previews completed history and resumes in a fresh real room', async ({ browser }) => {
  test.setTimeout(180_000);
  const a = await open(browser, 'A');
  const invite = await createRoom(a, 'sandbox');
  const b = await open(browser, 'B', invite);
  await Promise.all([readyAs(a, 'C', 'Rook'), readyAs(b, 'P', 'Vale')]);
  await playActions(a, b, 0, 'D', 'H');
  const savedHash = await stateHash(a);
  await commit(a, 'S');
  const save = await copyFragment(a, 'Copy resume link');
  expect(save).toMatch(/^resume=.+/);

  const c = await open(browser, 'C', save);
  const preview = c.locator('#resumePreview');
  await expect(preview).toBeVisible();
  await expect(preview).toContainText('Rook');
  await expect(preview).toContainText('Vale');
  await expect(preview).toContainText(/1 completed turn|saved turn 1/i);
  await expect(preview.getByRole('button', { name: 'New match', exact: true })).toBeVisible();
  await c.getByRole('button', { name: 'Resume game', exact: true }).click();
  const restoredInvite = await copyFragment(c, 'Copy invite link');
  expect(restoredInvite).toMatch(INVITE);
  expect(restoredInvite).not.toBe(invite);

  await reclaim(c, 'Coral', 'Rook');
  const d = await open(browser, 'D', restoredInvite);
  await reclaim(d, 'Purple', 'Vale');
  await expectTurn([c, d], 1);
  expect(await stateHash(c)).toBe(savedHash);
  await expect(c.locator('#phaseShare')).toBeHidden();
  await playActions(c, d, 1, 'H', 'H');
  await expectPosition(c, 'C', '2,1');
  await expect(a.locator('#turnInfo')).toHaveText('turn 1');
  await expect(a.locator('#phaseShare')).toBeVisible();
});
