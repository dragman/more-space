# more-space

Rust + WebAssembly + Vite simulation project.

## Prerequisites
- Rust (`rustup`; pinned via `rust-toolchain.toml`)
- `wasm-pack`
- Node.js (`.nvmrc`)
- npm

## Setup
```bash
nvm use
npm install
cargo install wasm-pack
```

Optional check:
```bash
rustup show active-toolchain
```

## Daily dev
Full local loop (test + typecheck + wasm build + dev server):
```bash
npm run dev:full
```

Fast loop (skip tests/typecheck):
```bash
npm run wasm && npm run dev
```

## Useful commands
```bash
npm run verify      # cargo test -q + typecheck
npm run wasm        # rebuild pkg/
npm run wasm:dev    # debug wasm build (keeps debuginfo)
npm run dev         # vite dev server
npm run typecheck   # ts check
cargo test -q       # rust tests + ts-rs binding sync
npm run build:local # wasm + frontend build
```

## Generated outputs
- `pkg/`: wasm artifacts from `wasm-pack`
- `www/bindings/`: TypeScript types from Rust (`ts-rs`)

Do not manually edit `www/bindings/*`.

## Troubleshooting
If TS commands fail with old Node syntax:
```bash
nvm use
npm run typecheck
```

If `nvm` complains about `npm_config_prefix`:
```bash
unset npm_config_prefix
nvm use
npx tsc --noEmit
```

If frontend behavior/types look stale:
```bash
npm run verify
npm run wasm
```
Then restart `npm run dev`.

## VS Code wasm debugging (Rust source breakpoints)
1. Install VS Code extension: `WebAssembly DWARF Debugging`.
2. Build debug wasm:
```bash
npm run wasm:dev
```
3. Start dev server:
```bash
npm run dev
```
4. Open the app in Chromium-based browser DevTools from VS Code debug session.
5. Hard refresh (`Cmd+Shift+R`) after each wasm rebuild.

Notes:
- Rust source debugging depends on DWARF info in wasm; this repo enables that for `wasm-pack --dev`.
- Release builds (`npm run wasm`) are still optimized for production and do not include debug-focused settings.

## Offline headless playtesting (legacy baseline)

```bash
cargo run --release --bin playtest -- run --seed 42 --max-turns 60 --timeline
cargo run --release --bin playtest -- batch --seed-start 0 --runs 10 > runs.jsonl
```

The native runner emits one JSON report per line and stops when team 0 has
extracted, died or reached the turn cap. Legacy AI uses some hidden state;
this is a baseline, not a fair player agent. Recovered cargo is not extracted
cargo; a native event ledger separates extracted, lost and still-carried value.
The optional timeline contains controlled-team unit paths and decision records,
not full replay data or a player-visible observation. No network or inference required.
See [the implementation plan](docs/headless-playtesting.md) for remaining work.
