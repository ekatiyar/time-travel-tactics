import { build } from 'esbuild';
import type { Page } from '@playwright/test';
import type { RoomOptions } from '../ui-fixture.js';

const MATCH = { mode: 'sandbox', w: '5', h: '5', wall: '0', seed: 'tst', roster: 'CP' };

export async function fillMatch(page: Page, cfg: Partial<typeof MATCH> = {}) {
  const c = { ...MATCH, ...cfg };
  await page.locator(`[data-mode="${c.mode}"]`).click();
  await page.getByText('Advanced', { exact: true }).click();
  await page.locator('#fW').fill(c.w);
  await page.locator('#fH').fill(c.h);
  await page.locator('#fSeed').fill(c.seed);
  await page.locator(`[data-roster="${c.roster}"]`).click();
  await page.locator('#fWall').fill(c.wall);
}

export async function createMatch(page: Page, cfg?: Partial<typeof MATCH>) {
  await fillMatch(page, cfg);
  await page.locator('#btnMake').click();
}

export function action(page: Page, key: string) {
  const region = key === 'H' || key === 'I' ? '#actions' : '#board';
  return page.locator(`${region} [data-act="${key}"]`);
}

export async function stateHash(page: Page): Promise<string> {
  const info = await page.locator('#hashInfo').textContent();
  const hash = /state ([0-9a-f]{4})/.exec(info ?? '')?.[1];
  if (!hash) throw new Error(`no state hash in "${info}"`);
  return hash;
}

let fixture: Promise<string> | undefined;

export async function routeRoomStub(page: Page, options: RoomOptions, script: string | null) {
  await page.addInitScript((options) => {
    window.__tbtt = options as Window['__tbtt'];
  }, options);

  // The Trystero chunk has a content-hashed name.
  await page.route('**/dist/*.js', (route) => {
    if (route.request().url().endsWith('/main.js')) return route.continue();
    return script === null ? route.abort() : route.fulfill({ contentType: 'text/javascript', body: script });
  });
  const source = fixture ??= build({ entryPoints: ['tests/ui-fixture.ts'], bundle: true, format: 'esm', write: false })
    .then((result) => result.outputFiles[0]!.text);
  await page.route('**/ui-fixture.js', async (route) => {
    return route.fulfill({ contentType: 'text/javascript', body: await source });
  });
}
