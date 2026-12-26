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

## Offline headless playtesting

```bash
cargo run --release --bin playtest -- run --seed 42 --max-turns 60 --timeline
cargo run --release --bin playtest -- batch --seed-start 0 --runs 10 > runs.jsonl
```

The native runner emits one JSON report per line and stops when team 0 has
extracted, died or reached the turn cap. The default fleet AI uses visible contacts,
its own sensor beliefs and canonical formation orders. Recovered cargo is not extracted
cargo; a native event ledger separates extracted, lost and still-carried value.
The optional timeline contains controlled-team unit paths and decision records,
not full replay data or a player-visible observation. No network or inference required.
All native encounter modes use the same fleet planner as live rivals. Select a deterministic
profile using `--profile` (`--agent` remains a compatibility spelling). The default
`fleet-ai` preserves the live doctrine; extraction-first, explorer, opportunist,
cautious, greedy, hunter and selective-hunter are preference presets, not separate
controllers. Profiles deliberately do not reproduce the experimental singleton agents'
movement, looting or extraction behaviour.

Routine CI checks a small canonical batch and repeatability. The scheduled/manual
workflow runs a canonical batch only. Larger research jobs are local and independent:

```bash
cargo build --release --bin playtest
python3 scripts/run_sim.py run --profiles fleet-ai opportunist --seeds 20 --out results/paired
python3 scripts/run_sim.py ecosystem --population mixed --profiles cautious hunter --seeds 10 --out results/mixed
python3 scripts/run_sim.py campaign --profiles fleet-ai --fitting salvage --strategy balanced --expeditions 50 --seeds 5 --out results/progression
```

Each completed seed/profile is written atomically, and repeating the same command skips
completed reports if the commit, binary and configuration match. Separate fitting,
strategy, cash-only and module-enabled runs use different output directories.
The rival-economy sweep remains available via `scripts/run_rival_economy.py`.
The legacy singleton policies and their migration-only matched comparison have been removed.

## Persistent deployments

```bash
cargo run --release --bin playtest -- campaign --seed 42 --expeditions 10 --profile opportunist
```

The playable 3D campaign starts aboard an inspectable capital ship with a scout, a dreadnaught escort and 200 credits. The capital ship has its own carrier model and retains the existing dreadnaught fitting rules. Launch expeditions using escorts, or explicitly choose All in to deploy the capital ship with any selected escorts. Destruction or abandonment of the capital ship ends the campaign, even if other ships survive. Native fleet/economy experiments retain their existing starting portfolios. Extracted loot
converts to credits at 1:1. Repairs cost 2 credits/HP; replacement scout and
dreadnaught hulls cost 100 and 160. The native campaign automatically repairs
when affordable and tries to restore the two-ship roster. Unextracted ships
and cargo are forfeited on explicit abandonment or headless turn-cap expiry.
These are provisional balance constants. Ship identity and damage persist
between encounters; encounter unit IDs are local. Four durable rivals rotate into encounters,
repair, fit and replace hulls from their own ledgers, and settle their own cargo.
Cash pressure influences their tactics; there are no launch fees. Insolvent rivals
stay dormant. If the player leaves, remaining rivals finish independently (up to 90 more turns).
The WASM campaign API supports deployment, commands, settlement, repair and
purchase. Open `campaign-3d.html` for the native Babylon campaign: select
ships in the hangar, deploy, issue move/hold or queued waypoint orders, charge gravity drives, and
settle an expedition before returning to the same hangar. The deterministic 3D renderer preview (`experiment.html`) remains available.
The old 2D and hybrid renderers are retired; existing campaign links redirect
to the 3D campaign. The first successful deployment fixes the in-memory galaxy seed; each encounter selects a canonical location and low-gravity extraction zones. Campaign state is in memory only, not a durable save file.

### Gravity-drive extraction

Moving onto an extraction zone does not initiate extraction. Select a ship or formation overlapping one zone, issue **Charge drive**, then resolve the turn. Ships may move and fight while charging. The entire formation departs when all surviving members are ready; partial zone coverage adds two charge turns. Crossing out of a zone interrupts that member's charge; a cancelled or interrupted charge loses one progress per turn. Detach a ready ship by selecting it and issuing a new charge order while it occupies the zone. Enemy sensors can detect a zone-level signature without receiving ship identity or exact charge progress.

Empty scouts take one turn in deep space and two in orbit or belts. Dreadnaughts take five or six before additional cargo, equipment, formation and partial-coverage penalties. Improved propulsion reduces the requirement by one turn. These are provisional game-balance units, not a physical gravity calculation.

To exercise these mechanics in a canonical autonomous headless campaign, use:

```bash
cargo run --release --bin playtest -- campaign --seed 42 --expeditions 10 --profile opportunist
```

All playable and native encounters use the same formed simulation, sensors, deliberate salvage and gravity-drive extraction. The old `--formed` spelling is accepted as a no-op.

### Campaign navigation

Move orders retain their destination across turns. The route overlay uses the
Rust planner's adjacent hex steps, not a straight-line approximation. Solid
amber indicates this turn's planned movement; dashed amber indicates later
turns and muted lines mark steps outside current visual coverage. Small rings
mark turn boundaries, larger rings mark waypoints, and a red ring indicates
a destination that cannot be reached with the current formation footprint.
The estimate assumes unchanged contacts and formation membership; each turn
replans from the latest state. Hidden contacts are not used for previews and
an unexpected collision stops movement safely. Formations still preserve
their shape; flexible navigation and automatic regrouping are future work.

### Campaign sensor pacing

Formed campaigns use a map radius of 21–30 cells (formerly 14–20), with
seven-cell base identification range and unchanged movement/weapon ranges.
Passive scans extend five cells beyond each ship's identification range;
active scans extend ten cells beyond the emitting ship’s identification range and reveal that emission
within the receiving ship's extended range. A gravity-drive signature has a
maximum detection distance of 22 cells. These are provisional balance values.
Coverage uses circular world-space distance, while movement continues to use hex steps. Confirmed observation and active scans are refreshed after movement; old direct observations
are removed from the belief grid as coverage changes. Historical enemy
contacts retain their last observed position and heading for four turns.
The renderer displays grouped uncertain signal areas and expanding
last-known markers, not a full-map probability heatmap. The standalone preview uses the same sensor and map settings.

Sensors still use cell-based Bayesian beliefs underneath the presentation;
the rendered uncertainty areas are illustrative, not a continuous-space
probability distribution. Legacy campaign opponents now use shared visual contacts rather than hidden enemy positions and patrol when no reliable signals exist. Enemy formation AI and manual sensor orders remain
follow-up work.


### Hangar equipment fitting

Extracted modules appear in **Recovered equipment** after settlement. Select a
ship in the hangar's equipment fitting panel, then fit a module from storage
to a specific compatible hardpoint. Scouts have two weapon mounts and integral
propulsion; dreadnaughts have four weapon and two engine mounts. Each hull also
has internal defence, sensor and cargo bays. There is no fitting-point budget:
any combination of compatible, unoccupied mounts is allowed. The capital's
unclassified stock weapon and propulsion remain integral. New scouts come with two owned stock weapons and dreadnaughts with two owned
stock engines. These are included in the hull purchase price and can be
removed or transferred. Existing base tactical stats remain until capability
derivation is implemented. Condition, stat bonuses
and blocked placements are shown using the WASM equipment catalogue. Remove an installed
module to return it to storage and assign it to another ship. Damaged modules
can be repaired in storage for credits, and broken modules must be repaired
before fitting. Refit selection is independent of which ships are selected for
the next deployment. Only equipment returned from an expedition is available
to fit; modules carried during tactical play cannot be installed there.

### Deliberate salvage

Gold diamonds identify sealed containers; cyan open crates mark revealed loot
that has not yet been fully collected. Purple signals are uncertain. Open
**Cargo / loot** or click a container within one hex of a friendly ship.
Floating cargo, sealed containers, caches and wrecks take one, two, three and
three turns to open respectively. Slower seeded containers tend to hold more
credits and have a higher chance of containing equipment.
Opening continues on End turn until complete, or can be cancelled using Hold or
a new movement order. Progress stays with the container, even if the ship leaves.
Combat continues normally; a destroyed ship cannot finish a loot action.

Opening reveals seeded contents, potentially including equipment. Drag an item
into the cargo hold of any friendly ship currently within one hex of the
container, not just the opener. Credits occupy one cell and modules two
contiguous cells; a scout has four cells and a dreadnaught eight before upgrades.
Drop credits onto an existing credit pile to merge their value into one cell,
whether from salvage, the same hold or an adjacent ship. Stacks move and
jettison as a whole, with no gameplay stack limit or splitting.
The same container may hold several items, and uncollected items remain available.
Drag cargo to rearrange it, transfer it to an adjacent friendly ship or jettison
it into space, where it remains as opened salvage. Tap an item then a destination
for an alternative to dragging. All inventory changes apply instantly in the
planning phase, without advancing the turn or overriding movement orders.
Only opening costs turns; carried cargo still affects extraction charge and
nothing is banked until extraction and settlement.
The dreadnaught has a reinforced rear row: modules stored there are more likely
to survive destruction with less damage, but must still be recovered from the
wreck and extracted. Credits receive no special protection.
All playable encounters use deliberate pickup.

An activity marker follows each friendly ship on the tactical map while it is
opening salvage or charging its gravity drive. The lock and lightning icons
are surrounded by a clockwise progress ring with the completed/required turn
count. Dashed rings indicate queued actions, and completed opening markers
remain until the container is emptied or the next turn resolves. The markers
do not intercept camera or map input.


### Combat playback

After movement, observable fire resolves as a short concurrent volley: cyan
pulse-laser beams, amber railgun trails, miss paths, impact sparks, and
destruction bursts. Floating damage numbers and temporary hull bars use
canonical attack events and actual fitted hull maximums. Destroyed ships remain
until their impact, then the resolved snapshot displays the resulting wreck.
Combat effects project into the current camera and never intercept map input.
Only endpoints visible at combat time are drawn; hidden attackers produce
impact feedback without a trajectory to their location. Visible combat adds
at most 940 ms to the turn, none when there are no observable shots. Reduced
motion displays a brief static outcome instead of weapon/particle animation.
No combat calculations or AI decisions are modified.

### Developer campaign URL parameters

Use [the deployed campaign](https://dragman.github.io/more-space/campaign-3d.html)
or the equivalent local development URL. Parameters are case-sensitive; test
flags must have the value `1`. These are test fixtures, not normal gameplay settings.

| Parameter | Example query | Effect |
| --- | --- | --- |
| `seed` | `?seed=42` | Set the initial campaign seed (unsigned 64-bit decimal); subsequent deployments increment it. Does not require test mode. |
| `test` | `?test=1` | Enable browser test instrumentation and initially open the hangar drawer. |
| `skipAnimations` | `?skipAnimations=1` | Skip hangar transitions and campaign arrival effects independently of instrumentation; tactical playback retains normal timing. |
| `testFleet` | `?testFleet=1` | Initialize the capital campaign with the test fleet fixture. |
| `testContact` | `?testContact=1` | Escort contact fixture, seed 42, ship 1. |
| `testSalvage` | `?testSalvage=1` | Credit-stacking fixture, seed 42, ships 1 and 2, with 30- and 60-credit containers. |
| `testExtraction` | `?testExtraction=1` | Extraction fixture, seed 42, ship 1. |
| `testSalvageApproach` | `?testSalvageApproach=1` | Salvage approach fixture, seed 42, ships 1 and 2. |
| `epicLoot` | `?epicLoot=1` | Normal escort deployment with each initial salvage container holding a fully intact improved weapon or propulsion module, alternating between them. Credits are unchanged. |
| `testCapitalPose` | `?testCapitalPose=1` | All in deployment using the capital pose fixture, seed 42. |

**Quick links:** [Rare equipment](https://dragman.github.io/more-space/campaign-3d.html?epicLoot=1) · [Credit stacking](https://dragman.github.io/more-space/campaign-3d.html?testSalvage=1) · [Capital pose](https://dragman.github.io/more-space/campaign-3d.html?testCapitalPose=1).

Launch a normal escort expedition for escort fixtures; choose **All in** only
for the capital pose fixture. Fixed scenario fixtures are mutually exclusive and cannot combine with loot or enemy overrides. Invalid combinations report an error. The fleet initialization flag is independent of deployment
fixture selection. Fixed-seed fixtures ignore the selected seed and roster.
The epic loot override preserves the selected seed and roster, affects initial
containers only, and does not guarantee later drops.

When adding or changing a campaign URL parameter in `www/campaign-ui.ts`,
update this table and the relevant browser tests in the same pull request.

For peaceful normal escort testing, use `?noEnemies=1`. Combine with `epicLoot=1` for [rare equipment without enemy ships](https://dragman.github.io/more-space/campaign-3d.html?epicLoot=1&noEnemies=1). Fixed escort fixtures and All in cannot combine with these overrides.

### God mode

Use [`?godMode=1`](https://dragman.github.io/more-space/campaign-3d.html?godMode=1) for full developer map visibility and immunity to combat damage. Player and enemy tactical detection, weapon range, firing arcs and movement remain unchanged. Developer-visible contacts do not trigger tactical mode until normally detected. Applies to the current expedition, including All in; does not repair existing damage or bypass abandonment or extraction rules. Combine with [epic loot](https://dragman.github.io/more-space/campaign-3d.html?godMode=1&epicLoot=1) or `noEnemies=1` (normal escort). Does not require `test=1`. Loot contents still require normal salvage inspection.
