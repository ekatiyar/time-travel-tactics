# Time travel tactics

[Play on GitHub Pages](https://ekatiyar.github.io/time-travel-tactics/) or [read the rules and controls](docs/playing.md).

## Run locally

Use Node 22. Run `npm ci`, then `npm run dev`. Open the address printed by esbuild. Changes rebuild on save.

For a standalone build, run `npm run build` and serve `play/` with `node tools/serve.mjs play`. Open <http://127.0.0.1:5173>.

## Test

Install Chromium once with `npx playwright install chromium`.

- `npm run typecheck` checks TypeScript.
- `npm test` runs the Node and Chromium UI tests. Run either suite with `npm run test:node` or `npm run test:ui`.
- `npm run test:live` tests multiplayer over WebRTC using public Nostr relays. It needs internet access.

## Project notes

- [Prototype status](docs/prototypes.md)
- [Game design](docs/time-travel-tactics-design-doc.md)
- [Open questions](docs/open-questions.md)
- [Interface mockups](mockups/index.html) (open locally)
