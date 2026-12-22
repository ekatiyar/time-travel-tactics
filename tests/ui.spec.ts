import { script } from './helpers/match.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { Match } from '../play/src/engine/index.js';
import { action, createMatch, fillMatch, routeRoomStub, stateHash } from './helpers/browser.js';

declare global {
  interface Window {
    __historyCalls?: Array<{ state: unknown; title: string; url: string | null }>;
  }
}

// The simulated peers run real Sessions behind the stubbed channel.
const ROOM_STUB = `
import { makeRoom } from '/ui-fixture.js';
export const selfId = 'ui-player';
export function joinRoom() {
  const room = makeRoom(globalThis.__tbtt);
  const leave = room.leave;
  room.leave = () => {
    document.documentElement.dataset.leftRoom = 'yes';
    leave();
  };
  return room;
}
`;

type Options = { peers?: string[]; offline?: boolean; fragment?: string; remoteName?: string; hostOnly?: boolean };

let errors: string[] = [];
let blocked: string[] = [];

test.beforeEach(({ page }) => {
  errors = [];
  blocked = [];
  page.on('pageerror', (e) => errors.push(e.message));
});

test.afterEach(() => {
  expect(errors).toEqual([]);
  expect(blocked).toEqual([]);
});

async function open(page: Page, opts: Options = {}) {
  const server = test.info().project.use.baseURL ?? '';
  await page.route(/.*/, (route) => {
    const url = route.request().url();
    if (url.startsWith(server)) return route.continue();
    blocked.push(url);
    return route.abort();
  });
  await page.routeWebSocket(/.*/, (ws) => {
    blocked.push(ws.url());
    ws.close();
  });

  await routeRoomStub(page, {
    peers: opts.peers ?? ['stub-peer'], remoteName: opts.remoteName ?? 'Purple', hostOnly: opts.hostOnly,
  }, opts.offline ? null : ROOM_STUB);
  await page.goto('/index.html' + (opts.fragment ? '#' + opts.fragment : ''));
}

const INVITE = 'join=9cf1ab37000102030405060708090a0b';
const SAVED = 'X1:M2:sandbox:5x5:0:tst:CP|CHPH|C~Rook,P~Vale';
const BISHOP_STEALS = { C: 'DHHHHHH', P: 'HHHIAWI' };

async function waitForRoom(page: Page) {
  await expect.poll(() => page.evaluate(() => typeof window.__tbtt.views)).toBe('function');
}

async function preparePeers(page: Page) {
  await waitForRoom(page);
  await expect.poll(() => page.evaluate(() => window.__tbtt.views().every((view) => view !== null))).toBe(true);
  await page.evaluate(() => window.__tbtt.claim());
  await expect.poll(() => page.evaluate(() => window.__tbtt.views().every((view) => !!view?.localColor))).toBe(true);
  await page.evaluate(() => window.__tbtt.consent());
}

async function sitDown(page: Page, color = 'Coral') {
  if (new URL(page.url()).hash.startsWith('#resume=')) {
    await page.getByRole('button', { name: 'Resume game', exact: true }).click();
    await page.getByRole('button', { name: `Claim ${color}`, exact: true }).click();
    await preparePeers(page);
    await expect(page.locator('#play')).toBeVisible();
    return;
  }
  await expect(page.locator('#pickName')).toBeEditable();
  await page.locator('#pickName').fill('Rook');
  await preparePeers(page);
  await expect(page.locator('#btnReady')).toBeEnabled();
  await page.locator('#btnReady').click();
  await expect(page.locator('#play')).toBeVisible();
  await expect(page.locator('#btnCommit')).toBeEnabled();
}

async function startMatch(page: Page, opts: Options = {}) {
  await open(page, opts);
  await createMatch(page);
  await sitDown(page);
}

async function startBootstrap(page: Page) {
  await open(page, { remoteName: 'Bishop' });
  await createMatch(page, { mode: 'bootstrap' });
  await sitDown(page);
}

function deliver(page: Page, text: string, peerId = 'foreign') {
  return page.evaluate(([t, id]) => window.__tbtt.inject(t, id), [text, peerId] as const);
}
function peerCommit(page: Page, action: string) {
  return page.evaluate((value) => window.__tbtt.commit(value), action);
}
function boardTiles(cells: Locator) {
  return cells.evaluateAll((cells) => {
    const probe = document.createElement('i');
    probe.style.backgroundColor = 'var(--wall)';
    cells[0]!.append(probe);
    const wallColor = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return cells.map((cell) => ({
      wall: getComputedStyle(cell).backgroundColor === wallColor,
      spawn: cell.getAttribute('data-spawn'),
      key: !!cell.querySelector('.key-mark.center')
    }));
  });
}

function dots(page: Page) {
  return page.locator('#pending .pdot');
}
function dotOrder(page: Page) {
  return dots(page).evaluateAll((els) => els.map((e) => e.getAttribute('data-color')));
}
function dotStates(page: Page) {
  return dots(page).evaluateAll((els) => els.map((e) => e.getAttribute('data-state')));
}

async function commitTurn(page: Page, turn: number, mine: string, theirs: string) {
  await expect(page.locator('#turnInfo')).toContainText(`turn ${turn}`);
  await action(page, mine).click();
  await page.locator('#btnCommit').click();
  await expect(page.locator('#phaseShare')).toBeVisible();
  return () => peerCommit(page, theirs);
}

async function resolveTurn(page: Page, turn: number, mine: string, theirs: string) {
  const finishTurn = await commitTurn(page, turn, mine, theirs);
  await finishTurn();
  await expect(page.locator('#phaseShare')).toBeHidden();
  if (await page.locator('#phaseOver').isHidden()) await expect(page.locator('#btnCommit')).toBeEnabled();
}

// Bishop inverts forward on the center to steal from a recorded Rook.
async function playToKeySteal(page: Page) {
  await startBootstrap(page);
  for (let turn = 0; turn < BISHOP_STEALS.C.length; turn++) {
    await resolveTurn(page, turn, BISHOP_STEALS.C[turn]!, BISHOP_STEALS.P[turn]!);
  }
}

test.describe('setup screen', () => {
  test('opens match setup with a generated seed', async ({ page }) => {
    await open(page);
    await expect(page.getByRole('heading', { name: 'Time travel tactics' })).toBeVisible();
    await expect(page.locator('#paneNew')).toBeVisible();
    await expect(page.locator('#play')).toBeHidden();
    await page.getByText('Advanced', { exact: true }).click();
    await expect(page.locator('#fSeed')).not.toHaveValue('');
  });

  test('previews a custom 20 × 10 board and enables match creation', async ({ page }) => {
    await open(page);
    await page.getByText('Advanced', { exact: true }).click();
    await page.locator('#fW').fill('20');
    await page.locator('#fH').fill('10');
    await expect(page.locator('.preview-panel > .board-preview .cell')).toHaveCount(200);
    await expect(page.locator('#btnMake')).toBeEnabled();
  });

  test('defaults to Bootstrap on a Standard board with two players', async ({ page }) => {
    await open(page);
    await expect(page.locator('[data-mode="bootstrap"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[data-size="Standard"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[data-roster="CP"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('group', { name: 'Players', exact: true }).getByRole('button')).toHaveText(['2 players', '3 players', '4 players']);
    await expect(page.locator('details.advanced')).not.toHaveAttribute('open', '');
    await expect(page.locator('.preview-panel > .board-preview .cell')).toHaveCount(16 * 9);
    await expect(page.locator('.seed-option')).toHaveCount(3);
  });

  test('presets update exact previews', async ({ page }) => {
    await open(page);
    await page.locator('[data-size="Small"]').click();
    await expect(page.locator('.preview-panel > .board-preview .cell')).toHaveCount(9 * 7);
    await page.getByText('Advanced', { exact: true }).click();
    await page.locator('[data-size="Large"]').click();
    await expect(page.locator('.preview-panel > .board-preview .cell')).toHaveCount(24 * 13);
    await page.locator('#fW').fill('23');
    await expect(page.getByRole('heading', { name: 'Board size · Custom' })).toBeVisible();
    await page.locator('#fWall').fill('20');
    await page.locator('#fSeed').fill('preview-proof');
    const preview = await boardTiles(page.locator('.preview-panel > .board-preview .cell'));
    expect(preview).toHaveLength(23 * 13);
    expect(preview.some((cell) => cell.wall)).toBe(true);
    expect(preview.flatMap((cell, index) => cell.spawn ? [[index, cell.spawn]] : []))
      .toEqual([[24, 'C'], [274, 'P']]);
    expect(preview.flatMap((cell, index) => cell.key ? [index] : [])).toEqual([149]);
    await page.locator('#btnMake').click();
    await expect(page.locator('.lobby-preview .board-preview')).toBeVisible();
    expect(await boardTiles(page.locator('.lobby-preview .board-preview .cell'))).toEqual(preview);
    await sitDown(page);
    expect(await boardTiles(page.locator('#board .cell'))).toEqual(preview);
  });

  test('candidate selection preserves alternatives and Reroll replaces all three', async ({ page }) => {
    await open(page);
    const candidates = page.locator('.seed-option > span');
    const initial = await candidates.allTextContents();
    expect(new Set(initial).size).toBe(3);
    await page.getByRole('button', { name: 'Select seed 2', exact: true }).click();
    await expect(page.locator('#fSeed')).toHaveValue(initial[1]!);
    expect(await candidates.allTextContents()).toEqual(initial);
    await page.getByText('Advanced', { exact: true }).click();
    await page.locator('#fSeed').fill('custom-seed');
    expect(await candidates.allTextContents()).toEqual([initial[0], 'custom-seed', initial[2]]);
    await page.locator('#btnReroll').click();
    const rerolled = await candidates.allTextContents();
    expect(rerolled.every((seed, index) => seed !== initial[index])).toBe(true);
    await expect(page.getByRole('button', { name: 'Select seed 1', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#fSeed')).toHaveValue(rerolled[0]!);
  });

  test('invalid fields remove the preview until corrected', async ({ page }) => {
    await open(page);
    await page.getByText('Advanced', { exact: true }).click();
    await page.locator('#fW').fill('4');
    await expect(page.locator('#btnMake')).toBeDisabled();
    await expect(page.locator('.preview-panel > .board-preview')).toHaveCount(0);
    await expect(page.locator('#setupErr')).not.toHaveText('');
    await page.locator('#fW').fill('5');
    await expect(page.locator('#btnMake')).toBeEnabled();
    await expect(page.locator('.preview-panel > .board-preview .cell')).toHaveCount(5 * 9);
  });

  test('walls clamp to the selected board maximum and show actual density', async ({ page }) => {
    await open(page);
    await fillMatch(page, { w: '5', h: '5', seed: 'test', roster: 'CPTA', wall: '45' });
    await expect(page.locator('#fWall')).toHaveAttribute('max', '35');
    await expect(page.locator('#fWall')).toHaveValue('35');
    await expect(page.getByText('Maximum for this board: 35%.', { exact: true })).toBeVisible();
    await expect(page.getByText('Walls reduced to 35% for this board.', { exact: true })).toBeVisible();
    await expect(page.locator('.preview-summary')).toContainText('8 walls · 32.0% actual');
    await expect(page.locator('#btnMake')).toBeEnabled();

    await page.locator('#fW').fill('16');
    await page.locator('#fH').fill('9');
    await expect(page.locator('#fWall')).toHaveAttribute('max', '45');
    await expect(page.locator('#fWall')).toHaveValue('35');
    await expect(page.getByText('Walls reduced to 35% for this board.', { exact: true })).toHaveCount(0);
    await page.locator('#btnMake').click();
    await expect(page.locator('#pickCard .preview-summary')).toContainText('16 × 9');
    await expect(page.locator('#pickCard .preview-summary')).toContainText('seed test');
    await expect(page.locator('#pickRows li')).toHaveCount(4);
  });

  test('maximum boards render and keep seed controls usable at 45% walls', async ({ page }) => {
    await open(page);
    await fillMatch(page, { w: '64', h: '64', wall: '45', seed: 'maximum', roster: 'CPTA' });
    await expect(page.locator('.preview-panel > .board-preview .cell')).toHaveCount(4096);
    await expect(page.locator('#fWall')).toHaveAttribute('max', '45');
    await expect(page.locator('#btnMake')).toBeEnabled();
    await page.locator('#fSeed').fill('maximum-edited');
    await expect(page.locator('.preview-summary')).toContainText('seed maximum-edited');
    await page.locator('#btnReroll').click();
    await expect(page.locator('#fSeed')).not.toHaveValue('maximum-edited');
    await expect(page.locator('.seed-option .cell')).toHaveCount(3 * 4096);
    await expect(page.locator('#btnMake')).toBeEnabled();
  });

  test('roster and dimension edits reduce walls without restoring an earlier request', async ({ page }) => {
    await open(page);
    await fillMatch(page, { seed: 'test', roster: 'CPTA', wall: '45', w: '16', h: '9' });
    await page.locator('#fW').fill('5');
    await page.locator('#fH').fill('5');
    await expect(page.locator('#fWall')).toHaveValue('35');
    await expect(page.locator('#fWall')).toHaveAttribute('max', '35');
    await page.locator('[data-roster="CP"]').click();
    await expect(page.locator('#fWall')).toHaveValue('35');
    await expect(page.locator('#fWall')).toHaveAttribute('max', '45');
    await page.locator('#fWall').fill('45');
    await page.locator('[data-roster="CPTA"]').click();
    await expect(page.locator('#fWall')).toHaveValue('35');
    await expect(page.locator('#btnMake')).toBeEnabled();
  });

  test('seed edits, selection and reroll use the selected maximum and clamp candidates independently', async ({ page }) => {
    await open(page);
    await page.evaluate(() => {
      const seeds = ['cap0', 'cap12', 'cap61', 'cap28', 'cap1', 'cap2'];
      let index = 0;
      Math.random = () => (parseInt(seeds[index++ % seeds.length]!, 36) + 0.25) / 0x100000000;
    });
    await page.locator('#btnReroll').click();
    await fillMatch(page, { w: '5', h: '7', wall: '0', seed: 'cap0', roster: 'CPT' });
    await page.locator('#fWall').fill('45');
    await expect(page.locator('#fWall')).toHaveAttribute('max', '45');
    await expect(page.locator('#fWall')).toHaveValue('45');
    const candidates = page.locator('.seed-option');
    await expect(candidates.locator(':scope > span')).toHaveText(['cap0', 'cap12', 'cap61']);
    for (const [index, count] of [15, 14, 13].entries()) {
      const tiles = await boardTiles(candidates.nth(index).locator('.cell'));
      expect(tiles.filter((tile) => tile.wall)).toHaveLength(count);
    }
    await page.getByRole('button', { name: 'Select seed 2', exact: true }).click();
    await expect(page.locator('#fWall')).toHaveAttribute('max', '42');
    await expect(page.locator('#fWall')).toHaveValue('42');
    await expect(page.getByText('Walls reduced to 42% for this board.', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Select seed 1', exact: true }).click();
    await expect(page.locator('#fWall')).toHaveAttribute('max', '45');
    await expect(page.locator('#fWall')).toHaveValue('42');
    await page.locator('#fWall').fill('45');
    await page.locator('#fSeed').fill('cap61');
    await expect(page.locator('#fWall')).toHaveAttribute('max', '39');
    await expect(page.locator('#fWall')).toHaveValue('39');
    await page.locator('#fSeed').fill('cap0');
    await expect(page.locator('#fWall')).toHaveAttribute('max', '45');
    await expect(page.locator('#fWall')).toHaveValue('39');
    await page.locator('#fWall').fill('45');
    await page.locator('#btnReroll').click();
    await expect(page.locator('#fSeed')).toHaveValue('cap28');
    await expect(page.locator('#fWall')).toHaveAttribute('max', '42');
    await expect(page.locator('#fWall')).toHaveValue('42');
    await expect(page.getByText('Walls reduced to 42% for this board.', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Select seed 2', exact: true }).click();
    await expect(page.locator('#fWall')).toHaveAttribute('max', '45');
    await expect(page.locator('#fWall')).toHaveValue('42');
  });

  for (const invalid of ['', '-1', '1.5', '46']) {
    test(`invalid walls ${JSON.stringify(invalid)} stay invalid rather than clamping`, async ({ page }) => {
      await open(page);
      await fillMatch(page, { roster: 'CPTA', seed: 'test' });
      await page.locator('#fWall').fill(invalid);
      await expect(page.locator('#fWall')).toHaveValue(invalid);
      await expect(page.locator('#btnMake')).toBeDisabled();
      await expect(page.locator('.preview-panel > .board-preview')).toHaveCount(0);
      await expect(page.locator('#setupErr')).not.toHaveText('');
      await page.locator('#fWall').fill('35');
      await expect(page.locator('#btnMake')).toBeEnabled();
    });
  }

  test('the theme button toggles', async ({ page }) => {
    await open(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(page.locator('#btnTheme')).toHaveText('Light');

    await page.locator('#btnTheme').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(page.locator('#btnTheme')).toHaveText('Dark');
  });

  test('an oversized board is refused', async ({ page }) => {
    await open(page);
    await fillMatch(page, { w: '999' });
    await expect(page.locator('#btnMake')).toBeDisabled();
    await expect(page.locator('#setupErr')).toHaveText('board must be between 5x5 and 64x64');
    await expect(page.locator('#pickCard')).toBeHidden();
  });

  test('a wall density over 45 is refused', async ({ page }) => {
    await open(page);
    await fillMatch(page, { wall: '80' });
    await expect(page.locator('#btnMake')).toBeDisabled();
    await expect(page.locator('#setupErr')).toHaveText('wall density must be 0-45');
  });

  test('a seed with a space is refused', async ({ page }) => {
    await open(page);
    await fillMatch(page, { seed: 'two words' });
    await expect(page.locator('#btnMake')).toBeDisabled();
    await expect(page.locator('#setupErr')).toHaveText('seed must be 1-24 letters, digits, - or _');
  });

  test('waits for the host when an invitation has no live room', async ({ page }) => {
    await open(page, { peers: [], fragment: INVITE });
    await waitForRoom(page);
    await expect(page.locator('#pickWait')).toContainText('Looking for players');
    await expect(page.locator('#pickRows')).toHaveCount(0);
    await expect(page.locator('#btnReady')).toHaveCount(0);
    await expect(page.locator('#btnCopyJoin')).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp('#' + INVITE + '$'));
  });

  test('previews the saved board, names and completed turns before creating a room', async ({ page }) => {
    const fragment = 'resume=' + encodeURIComponent(SAVED);
    await open(page, { fragment });
    await expect(page.getByRole('button', { name: 'Resume game', exact: true })).toBeVisible();
    await expect(page.locator('#resumePreview')).toContainText('Rook');
    await expect(page.locator('#resumePreview')).toContainText('Vale');
    await expect(page.locator('#resumePreview')).toContainText('5 × 5');
    await expect(page.locator('#resumePreview')).toContainText('tst');
    await expect(page.locator('#resumePreview')).toContainText('1 completed turn');
    await expect(page.locator('#resumePreview .board-preview .cell')).toHaveCount(25);
    expect(await page.evaluate(() => typeof window.__tbtt.views)).toBe('undefined');
    expect(await page.evaluate(() => location.hash)).toBe('#' + fragment);

    await page.getByRole('button', { name: 'New match', exact: true }).click();
    await expect(page.locator('#paneNew')).toBeVisible();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('');
  });

  test('returns malformed recognized deep links to New match with an error', async ({ page }) => {
    await open(page, { fragment: 'join=' + encodeURIComponent('not-a-match') });
    await expect(page.locator('#paneNew')).toBeVisible();
    await expect(page.locator('#pickCard')).toHaveCount(0);
    await expect(page.locator('#setupErr')).toContainText('Invalid invitation');
  });

  test('keeps the invitation stable and copies a distinct link with completed turns', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.addInitScript(() => {
      window.__historyCalls = [];
      const replace = history.replaceState.bind(history);
      history.replaceState = (state, title, url) => {
        window.__historyCalls!.push({ state, title, url: url == null ? null : String(url) });
        replace(state, title, url);
      };
    });
    await open(page, { remoteName: 'Vale' });
    const historyLength = await page.evaluate(() => history.length);
    await createMatch(page);
    await expect.poll(() => page.evaluate(() => location.hash)).toMatch(/^#join=[0-9a-f]{32}$/);
    const invitation = page.url();
    await expect.poll(() => page.evaluate(() => window.__historyCalls?.length ?? 0)).toBe(1);

    await sitDown(page);
    await expect(page).toHaveURL(invitation);

    await resolveTurn(page, 0, 'H', 'H');
    await expect(page).toHaveURL(invitation);
    await page.locator('#netInfo').click();
    await expect(page.locator('#btnCopyPlay')).toHaveText('Copy invite link');
    await page.locator('#btnCopyPlay').click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(invitation);
    await page.locator('#btnCopyResume').click();
    const saved = 'X1:M2:sandbox:5x5:0:tst:CP|CHPH|C~Rook,P~Vale';
    await expect.poll(async () => {
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      return new URLSearchParams(new URL(copied).hash.slice(1)).get('resume');
    }).toBe(saved);
    expect(await page.evaluate(() => window.__historyCalls?.length)).toBe(1);
    expect(await page.evaluate(() => history.length)).toBe(historyLength);
  });

  test('New match resets the lobby and clears the fragment', async ({ page }) => {
    await open(page);
    const oldSeed = await page.locator('#fSeed').inputValue();
    await createMatch(page);
    await page.getByRole('button', { name: 'New match' }).click();
    await expect(page.locator('#pickCard')).toHaveCount(0);
    await expect(page.locator('#paneNew')).toBeVisible();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('');
    await expect(page.locator('#fSeed')).not.toHaveValue(oldSeed);
  });

  test('New match during play confirms before closing the session', async ({ page }) => {
    await startMatch(page);
    let prompt = '';
    page.once('dialog', async (dialog) => {
      prompt = dialog.message();
      await dialog.accept();
    });
    await page.getByRole('button', { name: 'New match' }).click();
    expect(prompt).toMatch(/new match/i);
    await expect(page.locator('#play')).toBeHidden();
    await expect(page.locator('#setup')).toBeVisible();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('');
  });

  test('cancelling New match keeps the active session and invitation', async ({ page }) => {
    await startMatch(page);
    const fragment = await page.evaluate(() => location.hash);
    page.once('dialog', async (dialog) => { await dialog.dismiss(); });
    await page.getByRole('button', { name: 'New match' }).click();
    await expect(page.locator('#play')).toBeVisible();
    await expect(page.locator('#setup')).toBeHidden();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe(fragment);
  });

  test('rejects malformed resume links without replacing their fragment', async ({ page }) => {
    const fragment = 'resume=' + encodeURIComponent('not-an-export');
    await open(page, { fragment });
    await expect(page.locator('#paneNew')).toBeVisible();
    await expect(page.locator('#setupErr')).toContainText('not an export');
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('#' + fragment);
  });

  test('rejects invalid percent encoding without replacing the fragment', async ({ page }) => {
    const fragment = 'resume=%E0%A4%A';
    await open(page, { fragment });
    await expect(page.locator('#paneNew')).toBeVisible();
    await expect(page.locator('#setupErr')).toContainText('malformed');
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('#' + fragment);
  });
});

test.describe('lobby', () => {
  test('automatically assigns the creator Coral and shows the roster', async ({ page }) => {
    await open(page);
    await createMatch(page);
    await expect(page.locator('#btnCopyJoin')).toHaveText('Copy invite link');
    await expect(page.locator('#pickRows li')).toHaveCount(2);
    await expect(page.locator('#pickRows li[data-color="C"]')).toContainText('Coral');
    await expect(page.locator('#pickRows li[data-color="C"]')).toContainText('you');
    await expect(page.locator('#pickRows li[data-color="C"]')).toContainText('host');
    await expect(page.locator('#pickName')).toHaveValue('Coral');
    await expect(page.locator('#pickName')).toBeEditable();
    await expect(page.locator('#btnReady')).toBeEnabled();
  });

  test('Ready is individual consent and can be withdrawn while seats are vacant', async ({ page }) => {
    await open(page, { peers: [] });
    await createMatch(page);
    await page.locator('#btnReady').click();
    await expect(page.locator('#btnReady')).toHaveText('Not ready');
    await expect(page.locator('#play')).toBeHidden();
    await page.locator('#btnReady').click();
    await expect(page.locator('#btnReady')).toHaveText('Ready');
  });

  test('changing your name clears your readiness', async ({ page }) => {
    await open(page, { peers: [] });
    await createMatch(page);
    await page.locator('#btnReady').click();
    await expect(page.locator('#btnReady')).toHaveText('Not ready');
    await page.locator('#pickName').fill('Rook');
    await expect(page.locator('#btnReady')).toHaveText('Ready');
    await expect(page.locator('#play')).toBeHidden();
  });

  test('switching colours updates an untouched default name', async ({ page }) => {
    await open(page, { peers: [] });
    await createMatch(page);
    await page.getByRole('button', { name: 'Choose Purple' }).click();
    expect(await page.locator('#pickName').inputValue()).toBe('Purple');
  });

  test('navigating away releases the room even if the browser caches the page', async ({ page }) => {
    await open(page);
    await createMatch(page);
    await expect(page.locator('#btnReady')).toBeEnabled();
    const invite = page.url();
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
    expect(await page.locator('html').getAttribute('data-left-room')).toBe('yes');
    await Promise.all([
      page.waitForEvent('load'),
      page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))),
    ]);
    await expect(page).toHaveURL(invite);
    await expect(page.locator('#btnReady')).toHaveCount(0);
  });

  test('the creator can choose an open colour and keeps their name', async ({ page }) => {
    await open(page, { peers: [] });
    await createMatch(page);
    await page.locator('#pickName').fill('Rook');
    await page.getByRole('button', { name: 'Choose Purple', exact: true }).click();
    await expect(page.locator('#pickRows li[data-color="P"]')).toContainText('you · host');
    await expect(page.locator('#pickRows li[data-color="C"] .seat-status')).toHaveText('Open seat');
    await expect(page.locator('#pickName')).toHaveValue('Rook');
    await expect(page.locator('#btnReady')).toHaveText('Ready');
  });

  test('opening and closing an invitation leaves its seat available', async ({ page }) => {
    await open(page);
    await createMatch(page);
    await waitForRoom(page);
    const purple = page.locator('#pickRows li[data-color="P"] .seat-status');
    await expect(purple).toHaveText('Open seat');
    await expect.poll(() => page.evaluate(() => window.__tbtt.views().map((view) => view?.localColor))).toEqual([null]);
    await page.evaluate(() => window.__tbtt.depart());
    await expect(purple).toHaveText('Open seat');
    await expect(page.locator('#btnReady')).toBeEnabled();
  });

  for (const claim of ['name', 'ready'] as const) {
    test(`a guest can claim a suggested seat by ${claim === 'name' ? 'editing their name' : 'pressing Ready'}`, async ({ page }) => {
      await open(page, { peers: [], fragment: INVITE, remoteName: 'Rook' });
      await waitForRoom(page);
      await page.evaluate(() => window.__tbtt.connectHost('fixture-host'));
      const purple = page.locator('#pickRows li[data-color="P"]');
      await expect(purple.locator('.seat-status')).toHaveText('Open seat');
      await expect(page.locator('#pickName')).toHaveValue('Purple');
      if (claim === 'name') await page.locator('#pickName').fill('Vale');
      else await page.locator('#btnReady').click();
      await expect(purple).toContainText('you');
      await expect(purple.locator('.seat-status')).toHaveText(claim === 'name' ? 'Not ready' : 'Ready');
      if (claim === 'name') await expect(page.locator('#pickName')).toHaveValue('Vale');
      await expect(page.locator('#play')).toBeHidden();
    });
  }

  test('the creator can remove a guest and reset readiness before play', async ({ page }) => {
    await open(page, { peers: ['stub-peer', 'stub-peer-2'] });
    await createMatch(page, { roster: 'CPTA' });
    await preparePeers(page);
    await page.locator('#btnReady').click();
    await page.getByRole('button', { name: 'Remove Purple', exact: true }).click();
    await expect(page.locator('#pickRows li[data-color="P"] .seat-status')).toHaveText('Open seat');
    await page.getByRole('button', { name: 'Reset lobby', exact: true }).click();
    await expect(page.locator('#btnReady')).toHaveText('Ready');
    await expect(page.locator('#play')).toBeHidden();
  });

  test('waits for every configured seat', async ({ page }) => {
    await open(page, { peers: ['one-peer'] });
    await createMatch(page, { roster: 'CPT' });
    await preparePeers(page);
    await page.locator('#btnReady').click();
    await expect(page.locator('#pickWait')).toContainText(/waiting/i);
    await expect(page.locator('#play')).toBeHidden();
  });

  test('reports a connection that never opened', async ({ page }) => {
    await open(page, { offline: true });
    await createMatch(page);
    await expect(page.locator('#pickWait')).toContainText('Could not connect.');
    await expect(page.locator('#btnReady')).toHaveCount(0);
  });

  test('shows the name and readiness of a peer who claimed Purple', async ({ page }) => {
    await open(page, { remoteName: 'Rival' });
    await createMatch(page);
    await preparePeers(page);
    await expect(page.locator('#pickRows li[data-color="P"]')).toContainText('Rival');
    await expect(page.locator('#pickRows li[data-color="P"]')).toContainText(/ready/i);
  });

  test('refuses a name with a space', async ({ page }) => {
    await open(page);
    await createMatch(page);
    await page.locator('#pickName').fill('my name');
    await expect(page.locator('#nameErr')).toHaveText(
      'Use 1–12 letters, digits, hyphens, or underscores.');
    await expect(page.locator('#btnReady')).toBeDisabled();
    await page.locator('#pickName').fill('Rook');
    await expect(page.locator('#nameErr')).toHaveText('');
    await expect(page.locator('#btnReady')).toBeEnabled();
  });

  test('copies the invite link', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await open(page);
    await createMatch(page);
    await expect(page.locator('#btnCopyJoin')).toHaveText('Copy invite link');
    await page.locator('#btnCopyJoin').click();
    await expect(page.locator('#btnCopyJoin')).toHaveText('Copied');
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(page.url());
  });

  test('does not report Copied when the clipboard rejects', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async () => { throw new Error('clipboard denied'); } }
      });
    });
    await open(page);
    await createMatch(page);
    await page.locator('#btnCopyJoin').click();
    expect(await page.locator('#btnCopyJoin').textContent()).not.toBe('Copied');
    await expect(page.locator('#copyErr')).toContainText(/copy|clipboard/i);
  });
});

test('an invalid seed can be replaced by another valid candidate', async ({ page }) => {
  await open(page);
  await page.getByText('Advanced', { exact: true }).click();
  await page.locator('#fSeed').fill('bad seed');
  await expect(page.locator('#btnMake')).toBeDisabled();
  await page.getByRole('button', { name: 'Select seed 2', exact: true }).click();
  await expect(page.locator('#btnMake')).toBeEnabled();
  await expect(page.locator('.preview-panel > .board-preview')).toBeVisible();
});

test('resuming creates a fresh invitation and lets players reclaim their saved colours', async ({ page }) => {
  await open(page, { fragment: 'resume=' + encodeURIComponent(SAVED) });
  await sitDown(page, 'Purple');
  await expect(page).toHaveURL(/#join=[0-9a-f]{32}$/);
  await expect(page.locator('#youAre')).toHaveText('Vale');
  await expect(page.locator('#board .tokslot[data-key="P/0"]')).toHaveAttribute('data-tile', '3,3');
  await expect(page.locator('#turnInfo')).toHaveText('turn 1');
  await page.locator('#logToggle').click();
  await expect(page.locator('#log')).toContainText('Rook held (1,1)');
});

test('a confirmed departure keeps play interactive until a replacement reclaims the seat', async ({ page }) => {
  await startMatch(page, { remoteName: 'Vale' });
  await page.evaluate(() => window.__tbtt.depart());
  await expect(page.locator('#netInfo')).toContainText('Purple disconnected');
  const finishTurn = await commitTurn(page, 0, 'D', 'H');
  await expect(page.locator('#turnInfo')).toHaveText('turn 0');
  await expect(page.locator('#btnUndo')).toBeVisible();

  await page.evaluate(() => window.__tbtt.connectGuest('replacement'));
  await expect.poll(() => page.evaluate(() => window.__tbtt.views().map((view) => view?.localColor))).toEqual([null]);
  await page.evaluate(() => window.__tbtt.claimGuest('replacement', 'P'));
  await expect.poll(() => page.evaluate(() => window.__tbtt.views().map((view) => view?.localColor))).toEqual(['P']);
  await finishTurn();
  await expect(page.locator('#turnInfo')).toHaveText('turn 1');
  await page.locator('#logToggle').click();
  await expect(page.locator('#log')).toContainText('Vale held (3,3)');
});

test('an original invitation loads the host history before offering disconnected seats', async ({ page }) => {
  await open(page, { peers: [], fragment: INVITE });
  await waitForRoom(page);
  await page.evaluate((saved) => window.__tbtt.connectHost('fixture-host', saved),
    'X1:M2:sandbox:5x5:0:tst:CP|CDPH,CHPH,CHPH|C~Rook,P~Vale');
  await expect(page.locator('#pickRows li[data-color="P"]')).toContainText('Vale');
  await page.getByRole('button', { name: 'Claim Purple', exact: true }).click();
  await expect(page.locator('#turnInfo')).toHaveText('turn 3');
  await expect(page.locator('#youAre')).toHaveText('Vale');
  await page.locator('#logToggle').click();
  await expect(page.locator('#log')).toContainText('Rook moved to (2,1) at t1');
  await expect(page).toHaveURL(new RegExp('#' + INVITE + '$'));
});

test('two rooms with identical board settings get different invitations', async ({ page }) => {
  await open(page, { peers: [] });
  await createMatch(page);
  await expect(page).toHaveURL(/#join=[0-9a-f]{32}$/);
  const first = page.url();
  await page.getByRole('button', { name: 'New match', exact: true }).click();
  await createMatch(page);
  await expect(page).toHaveURL(/#join=[0-9a-f]{32}$/);
  expect(page.url()).not.toBe(first);
});

for (const [roster, peers] of [['CPT', ['peer-p', 'peer-t']], ['CPTA', ['peer-p', 'peer-t', 'peer-a']]] as const) {
  test(`${roster.length} players can play when guests only connect to the host`, async ({ page }) => {
    await open(page, { peers: [...peers], hostOnly: true });
    await createMatch(page, { roster });
    await sitDown(page);
    await expect(dots(page)).toHaveCount(roster.length);
    await expect(page.locator('#turnInfo')).toHaveText('turn 0');
    await page.locator('#btnCommit').click();
    await page.evaluate(async (guestColors) => {
      for (const color of guestColors) await window.__tbtt.commit('H', color);
    }, roster.slice(1));
    await expect(page.locator('#turnInfo')).toHaveText('turn 1');
  });
}

for (const [size, width] of [['desktop', 1280], ['narrow', 390]] as const) {
  for (const theme of ['dark', 'light'] as const) {
    test(`setup and lobby layout ${size} ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await open(page, { peers: [] });
      if (theme === 'light') await page.locator('#btnTheme').click();
      await expect(page.locator('.preview-panel > .board-preview')).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: join(tmpdir(), `tbtt-stage3-setup-${size}-${theme}.png`), fullPage: true });
      await createMatch(page);
      await expect(page.locator('#pickName')).toHaveValue('Coral');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: join(tmpdir(), `tbtt-stage3-lobby-${size}-${theme}.png`), fullPage: true });
      await page.locator('#pickName').focus();
      await page.keyboard.press('Tab');
      await expect(page.getByRole('button', { name: 'Choose Purple', exact: true })).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(page.locator('#btnReady')).toBeFocused();
    });
  }
}

test.describe('play screen', () => {
  test('draws the board and names the seat', async ({ page }) => {
    await startMatch(page);
    await expect(page.locator('#setup')).toBeHidden();
    await expect(page.locator('#board .cell')).toHaveCount(25);
    await expect(page.locator('#youAre')).toHaveText('Rook');
    await expect(page.locator('#youAt')).toHaveText('p0 · t0 · forward');
    await expect(page.locator('#turnInfo')).toHaveText('turn 0');
    await expect(page.locator('#hashInfo')).toBeHidden();
    await expect(page.locator('#netInfo')).toHaveText('Connected');
    await expect(page.locator('#log')).toBeHidden();
    await page.locator('#logToggle').click();
    await expect(page.locator('#legend')).toContainText('Rook');
    await expect(page.locator('#log li')).toHaveText('No turns yet.');
    await expect(page.locator('#phasePick')).toBeVisible();
    await expect(page.locator('#phaseShare')).toBeHidden();
    await expect(page.locator('#phaseOver')).toBeHidden();
    await expect(page.locator('#pending')).toHaveAttribute(
      'title', 'Priority this turn: Rook › Purple. Still choosing: You, Purple.');
  });

  test('preselects Hold and follows a board arrow', async ({ page }) => {
    await startMatch(page);
    await expect(page.locator('#btnCommit')).toHaveText('Commit hold');
    await expect(action(page, 'H')).toHaveClass(/sel/);

    await action(page, 'D').click();
    await expect(page.locator('#btnCommit')).toHaveText('Commit right');
    await expect(action(page, 'D')).toHaveCSS('outline-width', '2px');
    await expect(action(page, 'H')).not.toHaveClass(/sel/);
  });

  test('disables a move off the board', async ({ page }) => {
    await startMatch(page, { remoteName: 'Rival' });
    await resolveTurn(page, 0, 'A', 'H');
    await resolveTurn(page, 1, 'W', 'H');
    await expect(action(page, 'W')).toHaveCount(0);
    await expect(action(page, 'A')).toHaveCount(0);
    await page.locator('#youAt').click();
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('a');
    await expect(page.locator('#btnCommit')).toHaveText('Commit hold');
    await expect(action(page, 'D')).toBeVisible();
  });

  test('a submitted action can be withdrawn before the final submission', async ({ page }) => {
    await startMatch(page);
    await action(page, 'D').click();
    await page.locator('#btnCommit').click();

    await expect(page.locator('#phaseShare')).toBeVisible();
    await expect(page.locator('#phasePick')).toBeHidden();
    await expect(page.locator('#pending')).toHaveAttribute('title', /Still choosing: Purple\./);
    await expect.poll(() => dotStates(page)).toEqual(['done', 'choosing']);
    await expect(page.locator('#btnUndo')).toBeVisible();

    await page.locator('#btnUndo').click();
    await expect(page.locator('#phasePick')).toBeVisible();
    await expect(page.locator('#phaseShare')).toBeHidden();
    await expect(page.locator('#btnCommit')).toHaveText('Commit hold');
  });

  test('a resume link includes completed turns only while an action is submitted', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await startMatch(page, { remoteName: 'Vale' });
    await resolveTurn(page, 0, 'H', 'H');
    const invitation = page.url();
    await commitTurn(page, 1, 'D', 'H');
    await page.locator('#netInfo').click();
    await page.locator('#btnCopyResume').click();
    await expect.poll(async () => {
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      return new URLSearchParams(new URL(copied).hash.slice(1)).get('resume');
    }).toBe(SAVED);
    await expect(page).toHaveURL(invitation);
  });

  test('shows commitment status throughout the turn, including the local player', async ({ page }) => {
    await startMatch(page, { remoteName: 'Vale' });
    await expect(page.locator('#pending')).toHaveAttribute('title', /Still choosing: You, Vale\./);
    await expect.poll(() => dotStates(page)).toEqual(['choosing', 'choosing']);

    await peerCommit(page, 'H');
    await expect(page.locator('#pending')).toHaveAttribute('title', /Still choosing: You\./);
    await expect.poll(() => dotStates(page)).toEqual(['choosing', 'done']);

    await action(page, 'D').click();
    await page.locator('#btnCommit').click();
    await expect(page.locator('#turnInfo')).toHaveText('turn 1');
    await expect.poll(() => dotStates(page)).toEqual(['choosing', 'choosing']);
  });

  test('Space commits only from general gameplay focus', async ({ page }) => {
    await startMatch(page);
    await page.locator('#youAt').click();
    await page.keyboard.press('Space');
    await expect(page.locator('#phaseShare')).toBeVisible();
  });

  test('Space on an interactive control does not commit', async ({ page }) => {
    await startMatch(page);
    await action(page, 'H').focus();
    await page.keyboard.press('Space');
    await page.locator('#sl').focus();
    await page.keyboard.press('Space');
    await expect(page.locator('#phasePick')).toBeVisible();
    await expect(page.locator('#phaseShare')).toBeHidden();
  });

  test('keyboard arrows and WASD select legal moves and Escape resets to Hold', async ({ page }) => {
    await startMatch(page);
    await page.locator('#youAt').click();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('#btnCommit')).toHaveText('Commit right');
    await page.keyboard.press('w');
    await expect(page.locator('#btnCommit')).toHaveText('Commit up');
    await page.keyboard.press('Escape');
    await expect(page.locator('#btnCommit')).toHaveText('Commit hold');
  });

  test('a resolved turn moves the board, the log and the status line', async ({ page }) => {
    await startMatch(page, { remoteName: 'Rival' });
    await resolveTurn(page, 0, 'D', 'H');

    await expect(page.locator('#turnInfo')).toContainText('turn 1');
    await expect(page.locator('#youAt')).toHaveText('p1 · t1 · forward');
    await page.locator('#logToggle').click();
    await expect(page.locator('#log li')).toHaveCount(2);
    await expect(page.locator('#log .m')).toHaveText(['m0', 'm0']);
    await expect(page.locator('#log')).toContainText('Rook moved to (2,1) at t1');
    await expect(page.locator('#log')).toContainText('Rival held (3,3)');
    await expect(page.locator('#legend')).toContainText('Rival');
    await expect(page.locator('#phasePick')).toBeVisible();
    await expect(page.locator('#slo')).toHaveText('t1');
  });

  test('the world turn slider scrubs the playhead back', async ({ page }) => {
    await startMatch(page);
    await resolveTurn(page, 0, 'D', 'H');
    await expect(page.locator('#slo')).toHaveText('t1');

    await expect(page.locator('#board .tok')).toHaveCount(2);
    await expect(page.locator('#board .trail')).toHaveCount(2);

    await page.locator('#sl').press('Home');
    await expect(page.locator('#slo')).toHaveText('t0');
    await expect(page.locator('#board .tok')).toHaveCount(2);
    await expect(page.locator('#board .trail')).toHaveCount(0);
    await expect(page.locator('#board .tok').first()).toHaveAttribute('title', /world turn 0/);

    await page.locator('#sl').press('End');
    await expect(page.locator('#slo')).toHaveText('t1');
    await expect(page.locator('#board .trail')).toHaveCount(2);
  });

  test('the history control drops the trail', async ({ page }) => {
    await startMatch(page);
    await resolveTurn(page, 0, 'D', 'H');
    await expect(page.locator('#board .trail')).toHaveCount(2);

    await expect(page.locator('#rd button.on')).toHaveText('1');
    await page.locator('#rd button[data-back="0"]').click();
    await expect(page.locator('#rd button.on')).toHaveText('0');
    await expect(page.locator('#rd button[data-back="0"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#board .trail')).toHaveCount(0);
    await expect(page.locator('#board .tok')).toHaveCount(2);
  });

  test('messages from a foreign peer leave the active seat in place', async ({ page }) => {
    await startMatch(page);
    await deliver(page, JSON.stringify({ type: 'seat', epoch: 1, seq: 1, color: 'C', name: 'Thief', ready: true }));
    await expect(page.locator('#play')).toBeVisible();
    await expect(page.locator('#youAre')).toHaveText('Rook');
    await expect(page.locator('#btnCommit')).toBeEnabled();
  });

  test('the dot row names both seats in priority order', async ({ page }) => {
    await startMatch(page);
    await expect(dots(page)).toHaveCount(2);
    await expect.poll(() => dotOrder(page)).toEqual(['C', 'P']);
    await expect(page.locator('#pending')).toHaveAttribute('title', /Priority this turn: Rook \u203a Purple\./);
  });

  test('the roster names the other seat before any turns resolve', async ({ page }) => {
    await startMatch(page, { remoteName: 'Rival' });
    await expect(page.locator('#pending')).toHaveAttribute('title', /Rival/);
    await page.locator('#logToggle').click();
    await expect(page.locator('#legend')).toContainText('Rival');
    await expect(page.locator('#log')).toHaveText('No turns yet.');
  });

  test('the log separates entries from different turns', async ({ page }) => {
    await startMatch(page, { remoteName: 'Rival' });
    await resolveTurn(page, 0, 'H', 'H');
    await page.locator('#logToggle').click();
    await expect(page.locator('#log li.turnsep')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await resolveTurn(page, 1, 'H', 'H');
    await page.locator('#logToggle').click();
    await expect(page.locator('#log li.turnsep')).toHaveCount(1);
    await expect(page.locator('#log li')).toHaveCount(5);
  });

  test('switching theme redraws trail opacity', async ({ page }) => {
    await startMatch(page, { remoteName: 'Rival' });
    await resolveTurn(page, 0, 'H', 'H');
    await resolveTurn(page, 1, 'H', 'H');
    await resolveTurn(page, 2, 'H', 'H');
    await page.locator('#rd button[data-back="2"]').click();
    const faded = page.locator('#board .trail').last();
    await expect(faded).toHaveAttribute('style', /opacity: 0\.22/);

    await page.locator('#btnTheme').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(faded).toHaveAttribute('style', /opacity: 0\.14/);
  });

  test('keeps a repeated-inversion token inside a fixed oval', async ({ page }) => {
    await open(page, { fragment: 'resume=' + encodeURIComponent(
      'X1:M2:sandbox:5x5:0:tst:CP|CIPH,CIPH,CIPH,CIPH|C~Rook,P~Vale'
    ) });
    await sitDown(page);

    const token = page.locator('#board .tok-many');
    await expect(token).toHaveCount(1);
    await expect(token).toHaveText('0 … 4');
    await expect(token).toHaveAttribute('title', /index 0/);
    await expect(token).toHaveAttribute('title', /index 4/);
    await expect(token).toHaveAttribute('aria-label', /index 0/);
    await expect(token).toHaveAttribute('aria-label', /index 4/);
    await expect(token).toHaveCSS('text-overflow', 'ellipsis');
    const geometry = await token.evaluate((node) => {
      const tokenBox = node.getBoundingClientRect();
      const slotBox = node.parentElement!.getBoundingClientRect();
      return {
        width: tokenBox.width, height: tokenBox.height,
        within: tokenBox.left >= slotBox.left && tokenBox.right <= slotBox.right
      };
    });
    expect(geometry.width).toBeGreaterThan(geometry.height);
    expect(geometry.within).toBe(true);
  });

  test('marks forward and mixed bodies using world direction', async ({ page }) => {
    await resume(page, INVERTED);

    const forward = page.locator('#board .tok[data-direction="forward"]');
    const mixed = page.locator('#board .tok[data-direction="mixed"]');
    await expect(forward).toHaveCount(1);
    await expect(forward).toHaveAttribute('aria-label', /walking forward/);
    await expect(mixed).toHaveCount(1);
    await expect(mixed).toHaveAttribute('aria-label', /walking forward/);
    await expect(mixed).toHaveAttribute('aria-label', /walking backward/);

    const trail = page.locator('#board .trail[data-direction="forward"]');
    await expect(trail).toHaveCount(2);
    await expect(trail.first()).toHaveAttribute('title', /walking forward/);
    await expect(page.locator('#strip .time-head[data-direction="backward"]')).toHaveCount(1);

    await expect(mixed).toHaveCSS('background-image', /gradient/);
    await page.locator('#btnTheme').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(mixed).toHaveCSS('background-image', /gradient/);
  });

  test('shows both indices in a two-body label', async ({ page }) => {
    await open(page, { fragment: 'resume=' + encodeURIComponent(
      'X1:M2:sandbox:5x5:0:tst:CP|CIPH|C~Rook,P~Vale'
    ) });
    await sitDown(page);
    const token = page.locator('#board .tok-many');
    await expect(token).toHaveText('0·1');
    await expect(token).toHaveAttribute('title', /index 0/);
    await expect(token).toHaveAttribute('title', /index 1/);
    await expect(token).toHaveAttribute('aria-label', /index 0/);
    await expect(token).toHaveAttribute('aria-label', /index 1/);
  });

  test('marks backward timeline dots', async ({ page }) => {
    await startMatch(page, { remoteName: 'Vale' });
    await resolveTurn(page, 0, 'H', 'I');
    await expect(page.locator('#strip .time-head[data-direction="backward"]')).toHaveCount(1);
  });

  test('keeps another player forward when the viewer inverts', async ({ page }) => {
    await startMatch(page, { remoteName: 'Vale' });
    await expect(page.locator('#board .tok[data-direction="forward"]')).toHaveCount(2);
    await resolveTurn(page, 0, 'I', 'H');
    await expect(page.locator('#board .tok[data-direction="mixed"]')).toHaveCount(1);
    await expect(page.locator('#board .tok[data-direction="forward"]')).toHaveCount(1);
  });

  test('keeps every index in the full token descriptions', async ({ page }) => {
    await open(page, { fragment: 'resume=' + encodeURIComponent(
      'X1:M2:sandbox:5x5:0:tst:CP|CIPH,CIPH,CIPH,CIPH|C~Rook,P~Vale'
    ) });
    await sitDown(page);
    const token = page.locator('#board .tok-many');
    for (const index of [0, 1, 2, 3, 4]) {
      await expect(token).toHaveAttribute('title', new RegExp('index ' + index + '\\b'));
      await expect(token).toHaveAttribute('aria-label', new RegExp('index ' + index + '\\b'));
    }
  });

  test('uses filled markers for forward bodies', async ({ page }) => {
    await startMatch(page);
    const forward = page.locator('#board .tok[data-direction="forward"]');
    await expect(forward).toHaveCount(2);
    await expect(forward.first()).toHaveAttribute('aria-label', /forward/);
    const dark = await forward.first().evaluate((node) => {
      const style = getComputedStyle(node);
      return { background: style.backgroundColor, border: style.borderStyle };
    });
    expect(dark.background).not.toMatch(/rgba?\(0, 0, 0(?:, 0)?\)/);
    expect(dark.border).toBe('solid');
    await page.locator('#btnTheme').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    const light = await forward.first().evaluate((node) => {
      const style = getComputedStyle(node);
      return { background: style.backgroundColor, border: style.borderStyle };
    });
    expect(light.background).not.toMatch(/rgba?\(0, 0, 0(?:, 0)?\)/);
    expect(light.border).toBe('solid');
  });

  test('pins trails in the corner without offsetting a focused token', async ({ page }) => {
    // Coral holds at (0,0) so a trail and a current token share the corner.
    await open(page, { fragment: 'resume=' + encodeURIComponent(
      'X1:M2:sandbox:5x5:0:tst:CP|CAPH,CWPH,CHPH|C~Rook,P~Vale'
    ) });
    await sitDown(page);

    const cell = page.locator('#board .cell').first();
    await expect(cell.locator('.trail-cluster.corner')).toHaveCount(1);
    const geometry = await page.locator('#board').evaluate((node) => {
      const cellNode = node.querySelector('.cell')!;
      const box = cellNode.getBoundingClientRect();
      const token = node.querySelector('.tokslot[data-tile="0,0"] .tok')!.getBoundingClientRect();
      const trails = cellNode.querySelector('.trail-cluster')!.getBoundingClientRect();
      const center = (r: DOMRect, axis: 'x' | 'y') => axis === 'x'
        ? r.left + r.width / 2 : r.top + r.height / 2;
      // Measure the distance from the circle's center to the nearest point on the trail.
      const cx = center(token, 'x'), cy = center(token, 'y'), r = token.width / 2;
      const near = (lo: number, hi: number, v: number) => Math.max(lo, Math.min(hi, v));
      const px = near(trails.left, trails.right, cx), py = near(trails.top, trails.bottom, cy);
      const overlap = Math.hypot(px - cx, py - cy) < r;
      return {
        dx: Math.abs(center(token, 'x') - center(box, 'x')),
        dy: Math.abs(center(token, 'y') - center(box, 'y')),
        corner: center(trails, 'x') > center(box, 'x') && center(trails, 'y') < center(box, 'y'),
        overlap
      };
    });
    expect(geometry.dx).toBeLessThan(1);
    expect(geometry.dy).toBeLessThan(1);
    expect(geometry.corner).toBe(true);
    expect(geometry.overlap).toBe(false);
  });

  test('the history presets grow with the horizon', async ({ page }) => {
    await open(page, { remoteName: 'Vale' });
    await createMatch(page);
    await sitDown(page);
    await expect(page.locator('#rd button')).toHaveText(['0']);
    for (let turn = 0; turn < 6; turn++) await resolveTurn(page, turn, 'H', 'H');
    await expect(page.locator('#rd button')).toHaveText(['0', '2', '4', '6']);
    await expect(page.locator('#rd button.on')).toHaveText('6');
    await expect(page.locator('#rd button[data-back="6"]')).toHaveAttribute('aria-pressed', 'true');
    await page.locator('#rd button[data-back="2"]').click();
    await resolveTurn(page, 6, 'H', 'H');
    await expect(page.locator('#rd button.on')).toHaveText('2');
    await expect(page.locator('#rd button')).toHaveText(['0', '2', '4', '7']);
  });

  test('history starts at zero before any turns are reached', async ({ page }) => {
    await startMatch(page);
    await expect(page.locator('#rd button')).toHaveText(['0']);
    await expect(page.locator('#rd button.on')).toHaveText('0');
  });

  test('the state hash moves with the match', async ({ page }) => {
    await startMatch(page, { remoteName: 'Vale' });
    await page.locator('#netInfo').click();
    const before = await stateHash(page);
    await expect(page.locator('#hashInfo')).toBeVisible();
    await page.locator('#netInfo').click();
    await resolveTurn(page, 0, 'D', 'H');
    await page.locator('#netInfo').click();
    const after = await stateHash(page);
    expect(after).not.toBe(before);
    await expect(page.locator('#hashInfo')).toHaveText('state ' + after);
  });
});

// (2,1) after a D from the spawn; (1,1) holds Coral's t0 body.
const INVERTED = 'X1:M2:sandbox:5x5:0:tst:CP|CDPH,CIPH|C~Rook,P~Vale';

async function resume(page: Page, log: string) {
  await open(page, { fragment: 'resume=' + encodeURIComponent(log) });
  await sitDown(page);
  await expect(page.locator('#play')).toBeVisible();
}

const at = (page: Page, x: number, y: number) => page.locator('#board .cell').nth(y * 5 + x);

test.describe('board targets', () => {
  test('paints one arrow per legal move', async ({ page }) => {
    await startMatch(page);
    const targets = page.locator('#board .cell[data-act]');
    await expect(targets).toHaveCount(4);
    await expect.poll(
      () => targets.evaluateAll((els) => els.map((e) => e.getAttribute('data-act')).sort())
    ).toEqual(['A', 'D', 'S', 'W']);
    await expect(targets.locator('.tgt')).toHaveText(['↑', '←', '→', '↓']);
    await expect(at(page, 2, 1)).toHaveAttribute('data-act', 'D');
  });

  test('Hold and Invert have no board arrows', async ({ page }) => {
    await startMatch(page);
    await expect(page.locator('#board .cell[data-act="H"]')).toHaveCount(0);
    await expect(page.locator('#board .cell[data-act="I"]')).toHaveCount(0);
    await expect(at(page, 1, 1)).not.toHaveAttribute('data-act', /./);
    await expect(at(page, 1, 1).locator('.tgt')).toHaveCount(0);
  });

  test('clicking a target selects that action', async ({ page }) => {
    await startMatch(page);
    await at(page, 2, 1).click();
    await expect(page.locator('#btnCommit')).toHaveText('Commit right');
    await expect(action(page, 'D')).toHaveCSS('outline-width', '2px');
  });

  test('an occupied tile greys out with its reason and no readout', async ({ page }) => {
    await resume(page, INVERTED);
    const blocked = at(page, 1, 1);
    await expect(blocked).toHaveAttribute('title', 'Blocked by occupied');
    await expect(blocked).not.toHaveAttribute('data-act', /./);
    await expect(blocked.locator('.tgt')).toHaveCount(0);
    await expect(blocked).toHaveCSS('opacity', '0.55');
    await expect(page.locator('#board .cell[data-act]')).toHaveCount(3);
  });

  test('a wall behind a move stays a wall and offers nothing', async ({ page }) => {
    await open(page, { remoteName: 'Vale' });
    await createMatch(page, { seed: 'w2', wall: '20' });
    await sitDown(page);
    await resolveTurn(page, 0, 'S', 'H');

    const wall = at(page, 1, 3);
    await expect(wall).not.toHaveAttribute('data-act', /./);
    await expect(wall.locator('.tgt')).toHaveCount(0);
    await expect(wall).toHaveCSS('opacity', '0.38');
    await expect(page.locator('#board .cell[data-act]')).toHaveCount(3);
  });
});

test.describe('priority dots', () => {
  test('the dots follow the current turn’s priority order', async ({ page }) => {
    await resume(page, INVERTED);
    await expect.poll(() => dotOrder(page)).toEqual(['P', 'C']);
    await expect(page.locator('#pending')).toHaveAttribute(
      'title', /^Priority this turn: Vale › Rook\./);
  });

  test('a dot flips to done when its player commits', async ({ page }) => {
    await startMatch(page);
    await expect.poll(() => dotStates(page)).toEqual(['choosing', 'choosing']);
    await page.locator('#btnCommit').click();
    await expect.poll(() => dotStates(page)).toEqual(['done', 'choosing']);
    await expect(dots(page).first()).toHaveAttribute('data-color', 'C');
  });
});

test.describe('play overlays', () => {
  for (const width of [390, 1280]) {
    test(`the log opens and dismisses at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await startMatch(page, { remoteName: 'Vale' });
      await expect(page.locator('#actions')).toBeVisible();
      await expect(page.locator('#log')).toBeHidden();
      await expect(page.locator('#strip')).toBeVisible();
      await expect(page.locator('#btnCopyResume')).toBeHidden();
      await expect(page.locator('#copyDiagnostics')).toBeHidden();

      await page.locator('#logToggle').click();
      await expect(page.locator('#log')).toBeVisible();
      await expect(page.locator('#legend')).toContainText('Vale');
      await page.keyboard.press('Escape');
      await expect(page.locator('#log')).toBeHidden();

      await page.locator('#logToggle').click();
      await page.mouse.click(2, 2);
      await expect(page.locator('#log')).toBeHidden();
      await expect(page.locator('#actions #btnCommit')).toBeInViewport({ ratio: 1 });
    });
  }

  test.describe('touch input', () => {
    test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

    test('chooses, commits, withdraws and opens overlays by touch', async ({ page }) => {
      await startMatch(page);
      await action(page, 'D').tap();
      await expect(page.locator('#btnCommit')).toHaveText('Commit right');
      await action(page, 'H').tap();
      await expect(page.locator('#btnCommit')).toHaveText('Commit hold');
      await action(page, 'I').tap();
      await expect(action(page, 'I')).toHaveAttribute('aria-pressed', 'true');
      await page.locator('#btnCommit').tap();
      await expect.poll(() => dotStates(page)).toEqual(['done', 'choosing']);

      await page.locator('#btnUndo').tap();
      await expect.poll(() => dotStates(page)).toEqual(['choosing', 'choosing']);
      await page.locator('#logToggle').tap();
      await expect(page.locator('#log')).toBeVisible();
      await page.touchscreen.tap(2, 2);
      await expect(page.locator('#log')).toBeHidden();

      await resolveTurn(page, 0, 'H', 'H');
      await page.locator('#timelineToggle').tap();
      const chart = page.locator('#instrument svg');
      await expect(chart).toBeVisible();
      const [first] = await chartColumns(chart);
      await page.touchscreen.tap(first!.x, first!.y);
      await expect(page.locator('#slo')).toHaveText('t0');
      await page.touchscreen.tap(2, 2);
      await expect(page.locator('#instrument')).toBeHidden();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    });
  });
});

function chartColumns(chart: Locator) {
  return chart.evaluate((svg) => {
    const box = svg.getBoundingClientRect();
    const ticks = [...svg.querySelectorAll('text')].filter((el) => /^t\d+$/.test(el.textContent ?? ''));
    return ticks.map((tick) => ({ x: box.x + Number(tick.getAttribute('x')), y: box.y + 12 }));
  });
}

test.describe('expanded timeline', () => {
  test('holding the world turn slider opens the timeline', async ({ page }) => {
    await startMatch(page);
    await expect(page.locator('#instrument')).toHaveCount(0);
    await expect(page.locator('#scrim')).toHaveCount(0);

    await page.locator('#sl').hover();
    await page.mouse.down();
    await expect(page.locator('#instrument')).toBeVisible();
    await expect(page.locator('#scrim')).toBeVisible();
    await expect(page.locator('#instrument svg')).toHaveAttribute('aria-label', /world turns t0 to t0/);

    await page.mouse.up();
    await expect(page.locator('#instrument')).toHaveCount(0);
    await expect(page.locator('#scrim')).toHaveCount(0);
  });

  test('the timeline keeps its label size and row height as lanes appear', async ({ page }) => {
    await open(page);
    await createMatch(page, { w: '7', h: '7' });
    await sitDown(page);

    const raise = async () => {
      await page.locator('#sl').hover();
      await page.mouse.down();
      await expect(page.locator('#instrument')).toBeVisible();
    };
    const metrics = async () => {
      await raise();
      const out = {
        tick: await page.locator('#instrument text').first().evaluate(
          (el) => getComputedStyle(el).fontSize),
        rows: await page.locator('#instrument svg').evaluate((el) => Number(el.getAttribute('height')))
      };
      await page.mouse.up();
      return out;
    };

    const before = await metrics();
    const mine = ['D', 'H', 'I', 'S', 'I', 'H'];
    for (let turn = 0; turn < mine.length; turn++) {
      await resolveTurn(page, turn, mine[turn]!, 'H');
    }
    await expect(page.locator('#board .tokslot')).toHaveCount(3);

    const after = await metrics();
    expect(after.tick).toBe('10px');
    expect(after).toEqual(before);

    await raise();
    const geom = await page.locator('#instrument svg').evaluate((svg) => {
      const ticks = [...svg.querySelectorAll('text')]
        .filter((t) => /^t\d+$/.test(t.textContent ?? ''));
      return {
        columns: ticks.length,
        pitch: Number(ticks[1]!.getAttribute('x')) - Number(ticks[0]!.getAttribute('x')),
        focus: svg.querySelector('rect[fill="var(--accent-br)"]')!.getBoundingClientRect().width
      };
    });
    expect(geom.columns).toBe(3);
    expect(geom.focus).toBeCloseTo(geom.pitch, 1);
    await page.mouse.up();
  });

  test('the timeline shades unexplored turns beyond the horizon', async ({ page }) => {
    await open(page, { remoteName: 'Vale' });
    await createMatch(page);
    await sitDown(page);
    for (let turn = 0; turn < 4; turn++) await resolveTurn(page, turn, 'H', 'H');
    await page.locator('#sl').hover();
    await page.mouse.down();
    await expect(page.locator('#instrument')).toBeVisible();
    await expect(page.locator('#instrument rect[fill="url(#tl-fog)"]')).toHaveCount(1);
    await expect(page.locator('#instrument rect[fill="url(#tl-fog)"] title')).toHaveText('unexplored · t5 onward');
    await expect(page.locator('#instrument svg')).toHaveAttribute('aria-label', /world turns t0 to t4/);
    await page.mouse.up();
  });

  test('clicks and drags along chart columns without entering unexplored turns', async ({ page }) => {
    await startMatch(page);
    for (let turn = 0; turn < 3; turn++) await resolveTurn(page, turn, 'H', 'H');
    const toggle = page.locator('#timelineToggle');
    const chart = page.locator('#instrument svg');
    const focus = page.locator('#slo');
    await toggle.click();
    await expect(chart).toBeVisible();
    const columns = await chartColumns(chart);
    expect(columns).toHaveLength(4);
    const [first, second, third] = columns;

    await page.mouse.click(first!.x, first!.y);
    await expect(focus).toHaveText('t0');
    await expect(chart).toBeVisible();
    await page.mouse.move(second!.x, second!.y);
    await page.mouse.down();
    await expect(focus).toHaveText('t1');
    await page.mouse.move(third!.x, third!.y, { steps: 3 });
    await expect(focus).toHaveText('t2');
    await page.mouse.up();

    const fog = await chart.locator('rect[fill="url(#tl-fog)"]').boundingBox();
    expect(fog).not.toBeNull();
    await page.mouse.click(fog!.x + fog!.width / 2, fog!.y + 6);
    await expect(focus).toHaveText('t2');
    await expect(chart).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(chart).toBeHidden();
    await toggle.click();
    await toggle.click();
    await expect(chart).toBeHidden();
  });
});

test.describe('layout', () => {
  test('player history rows align markers for the same world turn', async ({ page }) => {
    await startMatch(page, { remoteName: 'Vale' });
    await resolveTurn(page, 0, 'D', 'H');
    await resolveTurn(page, 1, 'D', 'H');

    const rows = page.locator('#strip .history-row');
    await expect(rows).toHaveCount(2);
    const columns = await rows.locator('.time-head').evaluateAll(
      (markers) => markers.map((marker) => marker.getAttribute('cx')));
    expect(columns).toHaveLength(2);
    expect(columns[0]).toBe(columns[1]);
  });

  test('the connection dot follows the channel', async ({ page }) => {
    await startMatch(page);
    await expect(page.locator('#netInfo .dot')).toHaveAttribute('data-state', 'good');
    await expect(page.locator('#netInfo')).toHaveText('Connected');
  });
});

test.describe('turn animation', () => {
  test('reduced motion skips token animations', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await startMatch(page, { remoteName: 'Vale' });
    await expect(page.locator('#board')).toHaveClass(/noanim/);
    await resolveTurn(page, 0, 'D', 'H');
    await expect(page.locator('#youAt')).toHaveText('p1 · t1 · forward');
    await expect(page.locator('#board .tokslot[data-motion]')).toHaveCount(0);
  });

  type Flight = { key: string | null; tile: string | null; moving: boolean; snapped: boolean };

  // A snapped token can retain data-motion. Measure its position between tiles.
  function flight(page: Page, from: readonly [number, number], to: readonly [number, number], ms: number) {
    return page.evaluate(([f, t, span]) => new Promise<Flight>((done) => {
      const board = document.querySelector('#board')!;
      const cells = board.querySelectorAll('.cell');
      const w = Number(getComputedStyle(board).getPropertyValue('--bw'));
      const leftOf = (p: readonly number[]) => cells[p[1]! * w + p[0]!]!.getBoundingClientRect().left;
      const lo = Math.min(leftOf(f), leftOf(t));
      const hi = Math.max(leftOf(f), leftOf(t));
      const out: Flight = { key: null, tile: null, moving: false, snapped: false };
      const until = performance.now() + span;
      const step = (): void => {
        const slot = board.querySelector<HTMLElement>('.tokslot[data-motion="slide"]');
        if (slot) {
          out.key = slot.dataset.key ?? null;
          out.tile = slot.dataset.tile ?? null;
          const left = slot.getBoundingClientRect().left;
          if (left > lo + 1 && left < hi - 1) out.moving = true;
          if (board.querySelector('.bodies')!.classList.contains('snap')) out.snapped = true;
        }
        if (performance.now() < until) requestAnimationFrame(step);
        else done(out);
      };
      requestAnimationFrame(step);
    }), [from, to, ms] as const);
  }

  function motionEnd(page: Page) {
    return page.locator('#board .bodies.staged').evaluate((bodies) => {
      const ms = (v: string) => v.split(',').map((part) => {
        const n = parseFloat(part) || 0;
        return part.trim().endsWith('ms') ? n : n * 1000;
      });
      let worst = 0;
      let where = '';
      const bid = (name: string, end: number, el: Element, pseudo: string | null) => {
        if (end <= worst) return;
        worst = end;
        const cls = typeof el.className === 'string' ? el.className : (el as SVGElement).className.baseVal;
        where = '.' + cls.trim().split(/\s+/).join('.') + (pseudo ?? '') + ' ' + name;
      };
      const look = (el: Element, pseudo: string | null) => {
        const st = getComputedStyle(el, pseudo ?? undefined);
        if (st.animationName !== 'none') {
          const delay = ms(st.animationDelay);
          const dur = ms(st.animationDuration);
          st.animationName.split(',').forEach((name, i) => {
            bid(name.trim(), (delay[i % delay.length] ?? 0) + (dur[i % dur.length] ?? 0), el, pseudo);
          });
        }
        if (!pseudo && el.classList.contains('tokslot') && st.transitionProperty !== 'none') {
          const delay = ms(st.transitionDelay);
          const dur = ms(st.transitionDuration);
          st.transitionProperty.split(',').forEach((name, i) => {
            bid(name.trim(), (delay[i % delay.length] ?? 0) + (dur[i % dur.length] ?? 0), el, pseudo);
          });
        }
      };
      for (const el of bodies.querySelectorAll('*')) {
        look(el, null);
        look(el, '::before');
        look(el, '::after');
      }
      return { worst, where };
    });
  }

  function slidKeys(page: Page) {
    return page.locator('#board .tokslot[data-motion="slide"]')
      .evaluateAll((els) => els.map((e) => e.dataset.key).sort());
  }

  function delayOf(page: Page, key: string) {
    return page.locator(`#board .tokslot[data-key="${key}"]`)
      .evaluate((el) => getComputedStyle(el).transitionDelay);
  }

  test('a one-notch scrub slides', async ({ page }) => {
    await startMatch(page, { remoteName: 'Vale' });
    await resolveTurn(page, 0, 'D', 'H');
    await resolveTurn(page, 1, 'D', 'H');
    await page.keyboard.press('Escape');
    await expect(page.locator('#board .tokslot[data-motion]')).toHaveCount(0);

    await page.locator('#sl').press('ArrowLeft');
    await expect(page.locator('#slo')).toHaveText('t1');
    await expect.poll(() => slidKeys(page)).toEqual(['C/0']);
  });

  test('a second scrub inside the motion window still slides', async ({ page }) => {
    await startMatch(page, { remoteName: 'Vale' });
    await resolveTurn(page, 0, 'D', 'H');
    await resolveTurn(page, 1, 'D', 'H');
    await resolveTurn(page, 2, 'D', 'H');
    await page.keyboard.press('Escape');

    await page.locator('#sl').press('ArrowLeft');
    await page.waitForTimeout(300); // Let the first slide start before scrubbing again.
    await page.locator('#sl').press('ArrowLeft');
    expect(await flight(page, [3, 1], [2, 1], 300))
      .toEqual({ key: 'C/0', tile: '2,1', moving: true, snapped: false });
  });

  test('a resolved turn slides the token between tiles', async ({ page }) => {
    await startMatch(page, { remoteName: 'Vale' });
    await resolveTurn(page, 0, 'D', 'H');
    await page.keyboard.press('Escape');
    await expect(page.locator('#board .tokslot[data-motion]')).toHaveCount(0);

    // Coral's slot changes render order when priority rotates.
    const finishTurn = await commitTurn(page, 1, 'D', 'H');
    await finishTurn();
    // Sample through the 250 ms delay and 400 ms slide.
    expect(await flight(page, [2, 1], [3, 1], 750))
      .toEqual({ key: 'C/0', tile: '3,1', moving: true, snapped: false });
  });

  test('both legs of a split colour slide', async ({ page }) => {
    await open(page, { remoteName: 'Vale' });
    await createMatch(page, { w: '7', h: '7' });
    await sitDown(page);
    // Coral inverts on (3,1) and walks back down; the second S is the first turn both legs step.
    const mine = ['D', 'D', 'I', 'S', 'S'];
    for (let turn = 0; turn < mine.length; turn++) {
      await resolveTurn(page, turn, mine[turn]!, 'H');
    }

    await expect(page.locator('#slo')).toHaveText('t0');
    await expect.poll(() => slidKeys(page)).toEqual(['C/0', 'C/1']);
  });

  // Coral's legs share (3,1) at t2 and occupy (2,1) and (3,2) at t1.
  async function playToTheSplit(page: Page) {
    await open(page);
    await createMatch(page, { w: '7', h: '7' });
    await sitDown(page);
    const mine = ['D', 'D', 'I', 'S'];
    for (let turn = 0; turn < mine.length; turn++) {
      await resolveTurn(page, turn, mine[turn]!, 'H');
    }
  }

  test('the leg parting from the inversion tile travels off it', async ({ page }) => {
    await playToTheSplit(page);

    const split = page.locator('#board .tokslot[data-motion="split"]');
    await expect(split).toHaveCount(1);
    await expect(split).toHaveAttribute('data-key', 'C/1');
    await expect(split).toHaveAttribute('data-tile', '3,2');
    expect(await split.evaluate((el) => [
      getComputedStyle(el).animationName,
      getComputedStyle(el).animationDelay,
      el.style.getPropertyValue('--px'),
      el.style.getPropertyValue('--py')
    ])).toEqual(['slot-split', '0.25s', '0', '-1']);
    const last = await motionEnd(page);
    expect(last.worst, last.where).toBeLessThanOrEqual(1200);

    await page.keyboard.press('Escape');
    await expect(page.locator('#board .tokslot[data-motion]')).toHaveCount(0);
  });

  test('a merging leg travels to the inversion tile and its temporary element clears', async ({ page }) => {
    await playToTheSplit(page);
    await page.keyboard.press('Escape');
    await expect(page.locator('#board .tokslot[data-motion]')).toHaveCount(0);

    // Preact removes the merging leg's element. A temporary copy animates the merge.
    await page.locator('#sl').press('ArrowRight');
    await expect(page.locator('#slo')).toHaveText('t2');
    const ghost = page.locator('#board .tokslot.ghost');
    await expect(ghost).toHaveCount(1);
    await expect(ghost).toHaveAttribute('data-motion', 'merge');
    await expect(ghost).toHaveAttribute('aria-hidden', 'true');
    expect(await ghost.evaluate((el) => [
      getComputedStyle(el).animationName,
      el.style.getPropertyValue('--px'),
      el.style.getPropertyValue('--py')
    ])).toEqual(['slot-merge', '0', '1']);

    await page.keyboard.press('Escape');
    await expect(page.locator('#board .tokslot.ghost')).toHaveCount(0);
  });

  test('turn resolution staggers motions and scrubbing starts them together', async ({ page }) => {
    await startMatch(page, { remoteName: 'Vale' });
    await resolveTurn(page, 0, 'D', 'H');
    const bodies = page.locator('#board .bodies');
    await expect(bodies).toHaveClass(/staged/);
    await expect.poll(() => slidKeys(page)).toEqual(['C/0']);
    expect(await delayOf(page, 'C/0')).toBe('0.25s');

    await resolveTurn(page, 1, 'I', 'H');
    const inverting = page.locator('#board .tokslot[data-motion="invert"] .tok');
    await expect(inverting).toHaveCount(1);
    expect(await inverting.evaluate((el) => getComputedStyle(el).animationDelay)).toBe('0.65s');

    await page.locator('#sl').press('ArrowLeft');
    await expect(page.locator('#slo')).toHaveText('t0');
    await expect(bodies).not.toHaveClass(/staged/);
    // Computed style reports a delay for each of the two transitions.
    expect(await delayOf(page, 'C/0')).toBe('0s, 0s');
  });

  test('the inversion animation finishes at the two-body token’s width', async ({ page }) => {
    await startMatch(page, { remoteName: 'Vale' });
    await resolveTurn(page, 0, 'D', 'H');
    await resolveTurn(page, 1, 'I', 'H');

    await expect(page.locator('#board .tokslot[data-motion="invert"]')).toHaveCount(1);
    // The slot keeps its key after the motion attribute clears.
    const slot = page.locator('#board .tokslot[data-key="C/0"]');
    const tok = slot.locator('.tok');
    await expect(tok).toHaveClass(/tok-many/);
    await expect(tok).toHaveAttribute('data-direction', 'mixed');
    expect(await tok.evaluate((el) => getComputedStyle(el).animationName)).toBe('tok-settle');
    const last = await motionEnd(page);
    expect(last.worst, last.where).toBeLessThanOrEqual(1200);

    const ended = await tok.evaluate((el) => {
      for (const a of el.getAnimations()) a.finish();
      return getComputedStyle(el).width;
    });
    await page.keyboard.press('Escape');
    await expect(page.locator('#board .tokslot[data-motion]')).toHaveCount(0);
    expect(await tok.evaluate((el) => getComputedStyle(el).width)).toBe(ended);
  });

  test('losing the key while blocked plays the bounce and the fade together', async ({ page }) => {
    await startBootstrap(page);
    const mine = 'DAISIS', theirs = 'IIIIAA';
    for (let turn = 0; turn < mine.length; turn++) {
      await resolveTurn(page, turn, mine[turn]!, theirs[turn]!);
    }

    const blocked = page.locator('#board .tokslot[data-key="C/2"]');
    await expect(blocked).toHaveAttribute('data-motion', 'bounce');
    await expect(blocked).toHaveAttribute('data-key-motion', 'lost');
    const thief = page.locator('#board .tokslot[data-key="P/4"]');
    await expect(thief).toHaveAttribute('data-key-motion', 'grab');
    await expect(thief).toHaveAttribute('data-motion', 'slide');
  });

  test('a front keeps its element as the world turn advances', async ({ page }) => {
    await playToKeySteal(page);

    const front = page.locator('#board .frontslot');
    await expect(front).toHaveAttribute('data-key', 'P#0');
    await front.evaluate((el) => { (el as HTMLElement & { tag?: number }).tag = 7; });

    await resolveTurn(page, BISHOP_STEALS.C.length, 'D', 'H');
    await expect(front).toHaveAttribute('data-key', 'P#0');
    expect(await front.evaluate((el) => (el as HTMLElement & { tag?: number }).tag)).toBe(7);
  });

  test('staged key-transfer motions finish inside the animation window', async ({ page }) => {
    await playToKeySteal(page);
    await expect(page.locator('#board .frontslot')).toHaveCount(1);
    // The motion layer clears after 1,200 ms.
    const last = await motionEnd(page);
    expect(last.worst, last.where).toBeLessThanOrEqual(1200);
  });

  test('a scene rebuild mid-animation leaves the running sequence alone', async ({ page }) => {
    await startMatch(page, { remoteName: 'Vale' });
    await resolveTurn(page, 0, 'D', 'H');
    const slot = page.locator('#board .tokslot[data-key="C/0"]');
    await expect(slot).toHaveAttribute('data-motion', 'slide');

    // Committing rebuilds the scene. Dispatch clicks directly to avoid skipping the animation on pointerdown.
    await action(page, 'D').dispatchEvent('click');
    await page.locator('#btnCommit').dispatchEvent('click');
    await expect(page.locator('#phaseShare')).toBeVisible();

    await expect(slot).toHaveAttribute('data-motion', 'slide');
    await expect(page.locator('#board .bodies')).toHaveClass(/staged/);
  });

  test('the key mark holds its start frame until its turn in the sequence', async ({ page }) => {
    await startBootstrap(page);
    await resolveTurn(page, 0, 'D', 'H');
    const slot = page.locator('#board .tokslot[data-key-motion="grab"]');
    await expect(slot).toHaveCount(1);
    // Backwards fill holds the key mark at its source during the 650 ms delay.
    expect(await slot.locator('.key-mark').evaluate(
      (el) => getComputedStyle(el).animationFillMode)).toBe('both');
    expect(await slot.evaluate(
      (el) => getComputedStyle(el, '::before').animationFillMode)).toBe('both');
  });
});

test.describe('bootstrap', () => {
  for (const { viewer, claim, roster, text } of [
    { viewer: 'C', claim: 'Coral', roster: ['C', 'P'], text: 'You and Bishop won' },
    { viewer: 'P', claim: 'Purple', roster: ['C', 'P'], text: 'Rook and You won' },
    { viewer: 'T', claim: 'Teal', roster: ['C', 'P', 'T'], text: 'Rook and Bishop won' },
  ]) {
    test(`shared victory names every winner for viewer ${viewer}`, async ({ page }) => {
      const match = Match.fromConfig({ mode: 'bootstrap', w: 7, h: 7, wallPct: 0, seed: 'test', roster });
      const coral = 'DDHHDHAIHHSIIAAHH';
      const purple = 'WWAWDDSIIISSHHHHH';
      script(match, { C: coral, P: purple, ...(viewer === 'T' ? { T: 'H'.repeat(coral.length) } : {}) });
      const exported = match.export({ C: 'Rook', P: 'Bishop', T: 'Knight' });
      await open(page, { peers: viewer === 'T' ? ['stub-peer', 'stub-peer-2'] : ['stub-peer'],
        fragment: 'resume=' + encodeURIComponent(exported) });
      await sitDown(page, claim);
      await expect(page.locator('#phaseOver')).toBeVisible();
      await expect(page.locator('#phaseOver')).toHaveText(text);
      await expect(page.locator('#turnInfo')).toHaveText(text + ' at turn 17');
      await expect(page.locator('#btnCommit')).toBeHidden();
    });
  }

  test('a key carried home at t0 wins the match', async ({ page }) => {
    await startBootstrap(page);
    await resolveTurn(page, 0, 'D', 'H');
    await page.locator('#logToggle').click();
    await expect(page.locator('#log')).toContainText('Rook picked up the key at (2,1) t1');
    await page.keyboard.press('Escape');
    const keyMark = page.locator('#board .key-mark');
    await expect(keyMark).toHaveCount(1);
    await expect(keyMark).toHaveAttribute('data-side', '0,1');

    await resolveTurn(page, 1, 'I', 'H');
    await resolveTurn(page, 2, 'H', 'H');

    await expect(page.locator('#phaseOver')).toBeVisible();
    await expect(page.locator('#phaseOver')).toHaveText('You won');
    await expect(page.locator('#turnInfo')).toHaveText('You won at turn 3');
    await expect(page.locator('#phasePick')).toBeHidden();
    await expect(page.locator('#phaseShare')).toBeHidden();
    await expect(page.locator('#pending')).toHaveCount(0);
    await expect(action(page, 'D')).toBeHidden();
    await expect(page.locator('#btnCommit')).toBeHidden();
  });

  test('shows the number of key incarnations on each side', async ({ page }) => {
    await resume(page,
      'X1:M2:bootstrap:7x7:0:test:CP|CDPH,CSPH,CSPH,CIPH,CDPH,CAPH,CIPH|C~Rook,P~Vale');

    const mark = page.locator('#board .key-mark[data-side="1,0"]');
    await expect(mark).toHaveCount(1);
    await expect(mark).toHaveAttribute('data-count', '3');
    await expect(mark).toHaveAttribute('aria-label', '3 keys on side 1,0');
  });

  test('a steal from a recorded body shows a front until it reaches the holder', async ({ page }) => {
    await playToKeySteal(page);

    await page.locator('#logToggle').click();
    await expect(page.locator('#log')).toContainText('Bishop took the key from Rook at (2,2) t1');
    await page.keyboard.press('Escape');
    const title = 'reaches you in 4 turns';
    const front = page.locator('#board .frontslot');
    await expect(front).toHaveCount(1);
    await expect(front.locator('.front-mark')).toHaveAttribute('title', title);
    await expect(page.locator('#board .front-mark')).toHaveCount(1);
    const offset = await page.locator('#board').evaluate((node) => {
      const slot = node.querySelector('.frontslot')!.getBoundingClientRect();
      const cell = node.querySelectorAll('.cell')[1 * 5 + 2]!.getBoundingClientRect();
      return { dx: Math.abs(slot.left - cell.left), dy: Math.abs(slot.top - cell.top) };
    });
    expect(offset.dx).toBeLessThan(2);
    expect(offset.dy).toBeLessThan(2);
    const tick = page.locator('#strip .front-tick');
    await expect(tick).toHaveCount(1);
    await expect(tick.locator('title')).toHaveText(title);
    await expect(page.locator('#strip .front-eta')).toHaveCount(0);
    await page.locator('#timelineToggle').click();
    await expect(page.locator('#instrument .front-eta')).toHaveText('4');

    const keyMark = page.locator('#board .key-mark');
    await expect(keyMark).toHaveCount(1);
    await expect(keyMark).toHaveAttribute('data-side', '0,1');
  });

  test('the timeline hides a front beyond the viewer’s horizon', async ({ page }) => {
    const match = Match.fromConfig({ mode: 'bootstrap', w: 5, h: 5, wallPct: 0, seed: 'tst', roster: ['C', 'P', 'T'] });
    script(match, { ...BISHOP_STEALS, T: 'I'.repeat(BISHOP_STEALS.C.length) });
    expect(match.view('C').fronts).toMatchObject([{ color: 'P', t: 3 }]);
    const saved = match.export({ C: 'Rook', P: 'Bishop', T: 'Knight' });
    await open(page, { peers: ['stub-peer', 'stub-peer-2'], fragment: 'resume=' + encodeURIComponent(saved) });
    await sitDown(page, 'Teal');
    await expect(page.locator('#strip .front-tick')).toHaveCount(0);
    await page.locator('#timelineToggle').click();
    await expect(page.locator('#instrument svg')).toHaveAttribute('aria-label', /world turns t0 to t0/);
    await expect(page.locator('#instrument .front-tick, #instrument .front-eta')).toHaveCount(0);
  });

  test('the legend lists the key and fronts only in bootstrap', async ({ page }) => {
    await startBootstrap(page);
    await page.locator('#logToggle').click();
    const legend = page.locator('#legend');
    await expect(legend.locator('.key-key')).toHaveCount(1);
    await expect(legend.locator('.front-key')).toHaveCount(1);
    await expect(legend.locator('.spawn-key')).toHaveCount(1);
  });

  test('the sandbox legend has no key entry', async ({ page }) => {
    await startMatch(page);
    await page.locator('#logToggle').click();
    await expect(page.locator('#legend .key-key')).toHaveCount(0);
    await expect(page.locator('#legend .spawn-key')).toHaveCount(1);
    await expect(page.locator('#board .key-mark')).toHaveCount(0);
  });

  test('outlines each spawn in its colour and shows the key at the center', async ({ page }) => {
    await startBootstrap(page);
    const cells = page.locator('#board .cell');
    const at = (x: number, y: number) => cells.nth(y * 5 + x);
    await expect(at(2, 2).locator('.key-mark.center')).toHaveCount(1);
    await expect(at(1, 1)).toHaveAttribute('data-spawn', 'C');
    await expect(at(3, 3)).toHaveAttribute('data-spawn', 'P');
    await expect(page.locator('#board .cell[data-spawn]')).toHaveCount(2);
  });
});

test.describe('Tag', () => {
  test.use({ reducedMotion: 'reduce' });

  for (const stopped of [true, false]) {
    test(stopped ? 'keeps the final Tag front inspectable without an incoming warning or ETA'
      : 'shows the incoming Tag warning and ETA while the match is running', async ({ page }) => {
      const m = Match.fromConfig({ mode: 'tag', w: 5, h: 5, wallPct: 0, seed: 'tag1', roster: ['C', 'P'],
        tag: { window: 10, finalTurn: 30, maxRounds: stopped ? 4 : 5 } });
      script(m, { C: 'SWIH', P: 'WSIH' });
      const saved = m.export({ C: 'Rook', P: 'Vale' });
      await open(page, { fragment: 'resume=' + encodeURIComponent(saved) });
      await sitDown(page, 'Purple');

      const title = stopped ? 'tag stopped at world turn 2' : 'reaches you in 1 turn';
      const warning = page.locator('#frontChip');
      if (stopped) {
        await expect(page.locator('#phaseOver')).toContainText('You won');
        await expect.soft(warning).toHaveCount(0);
      } else {
        await expect(page.locator('#phaseOver')).toBeHidden();
        await expect(warning).toHaveText(title);
      }

      await page.locator('#sl').press('End');
      await expect(page.locator('#slo')).toHaveText('t2');
      const mark = page.locator('#board .front-mark');
      await expect(mark).toBeVisible();
      await expect.soft(mark).toHaveAttribute('title', title);
      const compact = page.locator('#strip .front-tick');
      await expect(compact).toBeVisible();
      await expect.soft(compact.locator('title')).toHaveText(title);

      await page.locator('#timelineToggle').click();
      const expanded = page.locator('#instrument .front-tick');
      await expect(expanded).toBeVisible();
      await expect.soft(expanded.locator('title')).toHaveText(title);
      if (stopped) await expect(expanded.locator('.front-eta')).toHaveCount(0);
      else await expect(expanded.locator('.front-eta')).toHaveText('1');
    });
  }

  test('validates advanced settings and carries the seeded preview into play', async ({ page }) => {
    await open(page, { remoteName: 'Vale' });
    await fillMatch(page, { mode: 'tag', seed: 'tag1' });
    const window = page.getByRole('spinbutton', { name: 'Minimum window', exact: true });
    const final = page.getByRole('spinbutton', { name: 'Final world turn', exact: true });
    const rounds = page.getByRole('spinbutton', { name: 'Max rounds', exact: true });
    await expect(window).toHaveValue('10');
    await expect(final).toHaveValue('30');
    await expect(rounds).toHaveValue('60');
    await window.fill('0');
    await expect(page.locator('#btnMake')).toBeDisabled();
    await window.fill('2');
    await final.fill('2');
    await rounds.fill('10');

    const preview = page.locator('.preview-panel > .board-preview .cell');
    await expect(preview).toHaveCount(25);
    await expect(preview.nth(12)).toHaveAttribute('data-spawn', 'C');
    await expect(preview.nth(12).locator('.preview-spawn.it-ring')).toHaveCount(1);
    const tiles = await boardTiles(preview);
    await page.locator('#btnMake').click();
    const lobby = page.locator('.lobby-preview .board-preview .cell');
    await expect(lobby.nth(12).locator('.preview-spawn.it-ring')).toHaveCount(1);
    expect(await boardTiles(lobby)).toEqual(tiles);
    await sitDown(page);
    expect(await boardTiles(page.locator('#board .cell'))).toEqual(tiles);

    const ring = page.locator('#board .tok.it-ring');
    await expect(ring).toHaveCount(1);
    await expect(page.locator('#board [data-tile="2,2"] .tok.it-ring')).toHaveCount(1);
    await resolveTurn(page, 0, 'H', 'W');
    await expect(ring).toHaveCount(1);
    await expect(page.locator('#board [data-tile="3,2"] .tok.it-ring')).toHaveCount(1);
    await expect(page.locator('#strip .tag-score[data-color="P"]')).toHaveText('1');
    await resolveTurn(page, 1, 'H', 'H');
    await expect(page.locator('#phaseOver')).toContainText('Vale won');
    await expect(page.locator('#strip .tag-score[data-color="C"]')).toHaveText('2');
  });

  test('shows It stack counts and preserves the mixed direction marker', async ({ page }) => {
    const m = Match.fromConfig({ mode: 'tag', w: 5, h: 5, wallPct: 0, seed: 'tag1', roster: ['C', 'P'] });
    script(m, { C: 'HI', P: 'HH' });
    await resume(page, m.export({ C: 'Rook', P: 'Vale' }));

    const stack = page.locator('#board .tokslot[data-tile="2,2"]');
    await expect(stack.locator('.tok.it-ring')).toHaveAttribute('data-direction', 'mixed');
    await expect(stack.locator('.it-count')).toHaveText('2');
    await expect(page.locator('#strip .tag-score[data-color="C"]')).toHaveText('3');
    await page.locator('#timelineToggle').click();
    await expect(page.locator('#instrument .tag-score[data-color="C"]')).toHaveText('3');
  });

  test('distinguishes being It now from sharing a tile with an earlier It body', async ({ page }) => {
    const m = Match.fromConfig({ mode: 'tag', w: 5, h: 5, wallPct: 0, seed: 'tag', roster: ['C', 'P'] });
    script(m, { C: 'D', P: 'H' });
    await resume(page, m.export({ C: 'Rook', P: 'Vale' }));
    await expect(page.locator('#youAre .it-ring')).toHaveCount(1);
    await resolveTurn(page, 1, 'I', 'H');
    await expect(page.locator('#youAre .it-ring')).toHaveCount(0);
    await expect(page.locator('#board [data-tile="2,1"] .it-count')).toHaveText('1');
    await expect(page.locator('#strip .tag-score[data-color="C"]')).toHaveText('1');
  });

  test('shades the actual lock in both timeline views and keeps it inspectable', async ({ page }) => {
    const m = Match.fromConfig({ mode: 'tag', w: 5, h: 5, wallPct: 0, seed: 'tag1', roster: ['C', 'P'],
      tag: { window: 1, finalTurn: 30, maxRounds: 60 } });
    script(m, { C: 'HI', P: 'HH' });
    await resume(page, m.export({ C: 'Rook', P: 'Vale' }));
    await expect(action(page, 'H')).toBeDisabled();
    await expect(action(page, 'I')).toBeEnabled();
    await expect(page.locator('#board .cell[data-act]')).toHaveCount(0);
    await expect(page.locator('#strip .locked-history')).toHaveCount(0);

    await resolveTurn(page, 2, 'I', 'H');

    await expect(action(page, 'H')).toBeEnabled();
    await expect(action(page, 'I')).toBeDisabled();
    async function lockedColumn(chart: Locator) {
      const lock = chart.locator('.locked-history');
      await expect(lock).toHaveCount(1);
      await expect(chart.locator('rect[fill="url(#tl-fog)"]')).toHaveCount(1);
      const columns = await chartColumns(chart);
      const shade = await lock.boundingBox();
      expect(shade).not.toBeNull();
      expect(columns).toHaveLength(2);
      expect(shade!.x).toBeLessThan(columns[0]!.x);
      expect(shade!.x + shade!.width).toBeGreaterThan(columns[0]!.x);
      expect(shade!.x + shade!.width).toBeLessThan(columns[1]!.x);
      return columns[0]!;
    }

    await lockedColumn(page.locator('#strip svg'));
    await page.locator('#timelineToggle').click();
    const column = await lockedColumn(page.locator('#instrument svg'));
    await page.mouse.click(column.x, column.y);
    await expect(page.locator('#slo')).toHaveText('t0');
    await expect(page.locator('#board [data-tile="2,2"] .tok.it-ring')).toHaveCount(1);
  });
});

test('game diagnostics include only completed turns and identify protocol errors', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await startMatch(page, { remoteName: 'PrivateRival' });
  await resolveTurn(page, 0, 'H', 'H');
  await commitTurn(page, 1, 'D', 'A');
  await deliver(page, 'private-packet', 'stub-peer');
  await page.locator('#netInfo').click();
  await page.getByRole('button', { name: 'Copy diagnostics' }).click();
  await expect(page.locator('#copyDiagnostics')).toHaveText('Copied');
  const text = await page.evaluate(() => navigator.clipboard.readText());
  expect(text).not.toMatch(/PrivateRival|Rook|private-packet|nonce|#resume/);
  const { replay, events } = JSON.parse(text);
  expect(replay).toBe('X1:M2:sandbox:5x5:0:tst:CP|CHPH|');
  expect(events).toEqual(expect.arrayContaining([
    expect.objectContaining({ event: 'resolved', turn: 1, hash: await stateHash(page), ms: expect.any(Number) }),
    expect.objectContaining({ event: 'rejected', reason: 'invalid envelope' })
  ]));
});

test('connection controls fit a phone screen during play', async ({ page }) => {
  await startMatch(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.locator('#netInfo').click();
  await expect(page.getByRole('button', { name: 'Download diagnostics' })).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
});

for (const motion of ['reduce', 'no-preference'] as const) {
  test('stuck feedback with motion preference ' + motion, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: motion });
    await open(page, { fragment: 'resume=' + encodeURIComponent('X1:M2:sandbox:5x5:0:abc:CP|CHPW,CHPA,CIPI|C~Rook,P~Vale') });
    await sitDown(page);
    await resolveTurn(page, 3, 'D', 'W');
    await expect(page.locator('#stuckNotice')).toHaveText('Stuck!');
    await expect(page.locator('#youAt')).toContainText('p3 · t2');
    await expect(page.locator('#board [data-tile="1,1"].stuck-pulse')).toHaveCount(motion === 'reduce' ? 0 : 1);
    await expect(page.locator('#stuckNotice')).toBeHidden();
    await expect(page.locator('.stuck-pulse')).toHaveCount(0);
    await page.locator('#logToggle').click();
    await expect(page.locator('#log')).toContainText('Rook was stuck');
  });
}
