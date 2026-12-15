import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { routeRoomStub } from './helpers/browser.js';

declare global {
  interface Window {
    __diagnosticConnection: {
      connectHost: () => void;
      fail: (error: string) => void;
    };
  }
}

const MATCH = 'M2:sandbox:5x5:0:tst:CP';
const INVITE = '#join=9cf1ab37000102030405060708090a0b';
const ROOM_STUB = `
import { makeRoom } from '/ui-fixture.js';
export const selfId = 'ui-player';
export function joinRoom({ appId }, roomId, callbacks) {
  const room = makeRoom(window.__tbtt);
  window.__diagnosticConnection = {
    connectHost: () => room.connectHost('delayed-host'),
    fail: (error) => callbacks?.onJoinError?.({ error, appId, roomId, peerId: 'unreachable-host' })
  };
  return room;
}
`;

test.use({ viewport: { width: 1024, height: 768 } });

async function open(page: Page, fragment = '') {
  const server = test.info().project.use.baseURL ?? '';
  await page.route(/.*/, (route) => route.request().url().startsWith(server) ? route.continue() : route.abort());
  await page.routeWebSocket(/.*/, (ws) => ws.close());
  await routeRoomStub(page, { peers: [], remoteName: 'Host' }, ROOM_STUB);
  await page.goto('/index.html' + fragment);
}

async function waitForRoom(page: Page) {
  await expect.poll(() => page.evaluate(() => typeof window.__diagnosticConnection)).toBe('object');
}

async function downloadDiagnostics(page: Page) {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download diagnostics', exact: true }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/\d{4}-\d{2}-\d{2}.*\.json$/);
  const text = await readFile(await download.path(), 'utf8');
  return { text, data: JSON.parse(text) };
}

test('copies and downloads diagnostics before opening a match', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await open(page);
  await page.getByText('Connection details', { exact: true }).click();

  const { data } = await downloadDiagnostics(page);
  expect(data).toMatchObject({
    build: expect.any(String), browser: expect.any(String), os: expect.any(String),
    viewport: { width: 1024, height: 768 }, events: expect.any(Array), replay: null,
  });
  await page.getByRole('button', { name: 'Copy diagnostics', exact: true }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).not.toBe('');
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(JSON.parse(copied)).toMatchObject({
    build: data.build, browser: data.browser, os: data.os, viewport: data.viewport, replay: null,
  });
});

test('offers retry after 20 seconds and still accepts a late host', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-10-01T12:00:00Z') });
  await page.clock.pauseAt(new Date('2026-10-01T12:01:00Z'));
  await open(page, INVITE);
  await page.clock.runFor(500);
  await waitForRoom(page);

  const retry = page.getByRole('button', { name: 'Retry', exact: true });
  await page.clock.fastForward(19_000);
  await expect(retry).toBeHidden();
  await page.clock.fastForward(1_000);
  await expect(retry).toBeVisible();
  await expect(page.getByRole('button', { name: 'Copy diagnostics', exact: true })).toBeVisible();
  const { data } = await downloadDiagnostics(page);
  expect(data.events).toEqual(expect.arrayContaining([
    expect.objectContaining({ event: 'join-timeout', at: expect.stringMatching(/^2026-10-01T12:01:/) }),
  ]));

  await page.evaluate(() => window.__diagnosticConnection.connectHost());
  await page.clock.runFor(500);
  await expect(page.locator('#btnReady')).toBeEnabled();
  await expect(retry).toBeHidden();
});

test('reports a negotiation failure, redacts private details and retries the same invitation', async ({ page }) => {
  await open(page, INVITE);
  await waitForRoom(page);

  const privateDetails = [
    '192.0.2.17', '2001:db8::42',
    'https://user:private-password@example.com/index.html#join=private-invite',
    'a=ice-ufrag:private-ufrag', 'a=ice-pwd:private-ice-password',
  ];
  await page.evaluate((details) => {
    const message = details.join('\n');
    const error = new TypeError(message);
    error.stack = `TypeError: ${message}\n    at setup (https://example.com/main.js:42:17)`;
    window.dispatchEvent(new ErrorEvent('error', { error, message }));
    window.dispatchEvent(new PromiseRejectionEvent('unhandledrejection', { promise: Promise.resolve(), reason: error }));
    window.__diagnosticConnection.fail('could not connect to peer after exchanging SDP; ' + message);
  }, privateDetails);

  const retry = page.getByRole('button', { name: 'Retry', exact: true });
  await expect(retry).toBeVisible();
  const { text, data } = await downloadDiagnostics(page);
  expect(data.replay).toBeNull();
  expect(data.events).toEqual(expect.arrayContaining([
    expect.objectContaining({ event: 'join-failed', reason: 'direct' }),
    expect.objectContaining({ event: 'error', kind: 'TypeError', stack: 'main.js:42:17' }),
    expect.objectContaining({ event: 'rejection', kind: 'TypeError', stack: 'main.js:42:17' }),
  ]));
  for (const detail of [...privateDetails, 'private-password', 'private-invite', 'private-ice-password']) {
    expect(text).not.toContain(detail);
  }

  await Promise.all([page.waitForEvent('load'), retry.click()]);
  await waitForRoom(page);
  await expect(page).toHaveURL(new RegExp(INVITE + '$'));
  await expect(retry).toBeHidden();
  await page.getByText('Connection details', { exact: true }).click();
  const afterRetry = await downloadDiagnostics(page);
  expect(afterRetry.data.replay).toBe(data.replay);
  expect(afterRetry.data.events).toEqual(expect.arrayContaining([
    expect.objectContaining({ event: 'join-failed', reason: 'direct' }),
  ]));
});

test('includes the nameless completed history in preview and after resuming', async ({ page }) => {
  await page.clock.install();
  const saved = `X1:${MATCH}|CHPH,CHPH|C~OfflineRook,P~OfflineVale`;
  await open(page, '#resume=' + encodeURIComponent(saved));
  await page.getByText('Connection details', { exact: true }).click();
  const preview = await downloadDiagnostics(page);
  expect(preview.data.replay).toBe(`X1:${MATCH}|CHPH,CHPH|`);
  expect(preview.text).not.toMatch(/OfflineRook|OfflineVale/);

  await page.getByRole('button', { name: 'Resume game', exact: true }).click();
  await waitForRoom(page);
  await expect(page.getByRole('button', { name: 'Claim Coral' })).toBeVisible();
  await page.getByText('Connection details', { exact: true }).click();
  expect((await downloadDiagnostics(page)).data.replay).toBe(preview.data.replay);
  await page.clock.fastForward(21_000);
  await expect(page.getByRole('button', { name: 'Retry' })).toBeHidden();
});

test('retry keeps the creator hosting the same lobby', async ({ page }) => {
  await open(page);
  await page.locator('#btnMake').click();
  await waitForRoom(page);
  await expect(page.locator('#pickName')).toBeVisible();
  const invitation = page.url();
  await page.evaluate(() => { document.documentElement.dataset.retryCheck = 'same-page'; });
  await page.evaluate(() => window.__diagnosticConnection.fail('handshake failed'));
  const retry = page.getByRole('button', { name: 'Retry' });
  await retry.click();
  await expect(retry).toBeHidden();
  await expect(page).toHaveURL(invitation);
  await expect(page.locator('html')).toHaveAttribute('data-retry-check', 'same-page');
  await expect(page.locator('#pickRows li[data-color="C"]')).toContainText('you · host');
});
