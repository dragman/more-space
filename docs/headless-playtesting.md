> Historical implementation plan: the legacy AI and point-extraction runner described below have been retired. Current default is the sensor-limited fleet controller and shared formed encounter; see the README. The former rivals runner is superseded by the economy sweep.

# Headless playtesting: implementation plan

## Goal

Validate the tactical expedition loop (exploration, uncertainty, salvage, combat, extraction) cheaply and reproducibly, without a browser, GPU, paid inference or new game mechanics. Use ordinary Rust agents for bulk runs, compact reports for manual LLM critique, and deterministic replays for audiovisual work later. An LLM is an optional reviewer, not a required runtime dependency. A report cannot establish human enjoyment.

## Current implementation audit

- Cargo.toml already builds an rlib as well as a cdylib; .cargo/config.toml only sets WASM-specific flags. A native executable should be viable, but verify on the pinned toolchain before changing architecture.
- src/lib.rs exposes a thread-local Game through WASM JSON wrappers; game and hex modules are private. src/game/mod.rs already owns seeded ChaCha8Rng, Game::new, new_with_config, snapshot, tick, revision and submit_team_intent. Expose a narrow native facade instead of duplicating simulation or using the singleton.
- src/game/sim.rs: submit_team_intent currently auto-synthesises intents for every other team, then resolves a turn. Bare tick does NOT synthesise intents; move_units defaults to hold when no intent exists. A loop calling tick is not a meaningful all-AI playtest.
- src/game/protocol.rs: Hold and Move are the only explicit unit actions. Movement targets are grid cells, not necessarily reachable in one turn; the resolver advances up to movement_range. Combat, scanning, loot and exit resolution are automatic. Missing unit intents implicitly hold. Orders are collected before resolution, but movement/combat have sequential ordering internally; do not describe them as strictly simultaneous.
- TurnLog in src/game/sim/types.rs includes all units, loot, team beliefs, exits and events. It is an omniscient debug snapshot, not an appropriate agent observation. AI build_context in src/game/sim/ai.rs reads true nearest enemy position, strength and existence; loot camping also uses unit state. Keep this as a labelled legacy baseline, not evidence of fair play.
- LootRecovered records value, but UnitView exposes inventory counts only. UnitExited removes units; UnitDestroyed and LootDropped require careful accounting. Do not infer extracted value from remaining inventory or sum recovered loot as score. Inspect ownership/drop semantics before defining cargo loss.
- SimState stores cloned command replies (including full turn logs) in command_history. Long runs may retain much more data than intended even if the runner discards reports. Measure peak memory and preserve command idempotency if optimising.
- Existing game and sim tests cover same-seed determinism, collisions, initial scans, AI extraction, revision rejection, idempotency and explicit movement. Extend these rather than replace them.

## Milestone 1: native runner and deterministic baseline (first implementation PR)

1. Verify cargo test and native release build. Add src/bin/playtest.rs and a narrow library module usable from native code; keep WASM exports and TS bindings compatible. Gate native-only code if wasm-pack needs it.
2. Extract a common intent collection/resolution path in SimState. Add explicit all-legacy-AI step for the baseline, retaining decision metadata and engine RNG ordering. Keep submit_team_intent behaviour unchanged. Do not use bare tick as the baseline.
3. Runner owns independent Game instances, explicit seed/config, turn cap, terminal outcome and monotonically increasing command identifiers where applicable. No sleeps, rendering, network calls or per-turn disk writes.
4. Stop when the controlled team has no remaining units (distinguish extracted, destroyed and mixed using events), all teams are gone, or the turn cap is reached. Cap is a harness limit, not an in-world rule. Never silently label timeout as failure or extraction.
5. Record initial unit-to-team mapping, per-team losses/exits, loot recovered, damage, contacts and turns. For this milestone report recovered value separately from extracted cargo; mark extracted value unavailable until accounting is implemented.
6. Default to sequential execution and summary-only output. Measure wall time, turns/sec and peak memory for 1, 10 and 100 seeds before considering parallelism or larger batches. Keep timing outside deterministic content.

Proposed CLI (contract, not existing commands):

```sh
cargo run --release --bin playtest -- run --seed 42 --agent legacy-ai --max-turns 60 --format json
cargo run --release --bin playtest -- batch --seed-start 0 --runs 100 --agent legacy-ai --max-turns 60 --format json
```

Acceptance: native smoke test, same seed/config/agent/revision yields identical canonical event stream and metrics on the same build; cap enforced; legacy baseline moves in a known fixture; existing WASM and native tests remain green; no credentials required.

## Milestone 2: player-like observations and cheap agents

Define a versioned TeamObservation built inside the engine, not by filtering an omniscient report after handing it to the agent. Include:
- current turn/revision, own active units and own known cargo, map bounds and known exits;
- currently visible contacts/loot only under explicit visibility rules;
- own team's probabilistic beliefs, with coordinates and confidence; distinguish unknown, stale and observed when supported by state;
- player-visible events only. Audit event visibility, including attacks, scans and movement; never leak other teams' beliefs or hidden positions.
- legal action semantics and stable unit IDs. Use axial q/r or decimal string cell IDs at the external boundary; convert to packed u64 inside Rust, validating bounds. Avoid depending on arbitrary numeric precision in JSON clients.

Keep a full-fidelity observation for deterministic agents. For LLM summaries, rank/limit belief cells and disclose truncation; preserve own units, exits and critical contacts. Establish visibility and timestamp semantics before adding new fields that imply certainty. Test against paired scenarios differing only in hidden state.

Proposed interface (illustrative, not implemented):

```rust
trait PlaytestAgent {
    fn decide(&mut self, observation: &TeamObservation) -> TeamTurnIntent;
}
```

Use independent seeded policy RNG (never consume the engine RNG for agent tie-breaking). Initially implement hold control, cautious extraction, opportunistic loot and exploration agents. Keep one controlled team and legacy opponents initially; subsequently allow a per-team policy map with intents collected from the same pre-turn observation epoch. No policy should receive SimState or TurnLog. Record policy version and parameters. Provide a deterministic tie-break and explicit policy failure behaviour.

Acceptance: agent cannot see hidden truth; valid orders round-trip through existing protocol; invalid orders do not advance revision; same seed and policy parameters reproduce results; baseline and fair agents clearly labelled.

## Milestone 3: accounting, replay and metrics

Add explicit cargo ownership/value accounting consistent with actual simulation rules (or a tested event-derived ledger if sufficient). Test pickup, repeated pickup, destruction/drop, recovery by another team, extraction, mixed outcomes and timeout. Don't change game balance to simplify metrics.

Replay header: schema version, source commit/build identity, seed (decimal string if necessary), resolved SimConfig, scenario/policy versions, controlled team, turn cap and RNG scheme. SimConfig currently derives Serialize but not Deserialize; add validated deserialisation if needed. Persist actual submitted intents and enough engine inputs to reproduce AI choices, including whether each intent was generated internally. Replaying explicit orders must not accidentally skip RNG draws from legacy AI synthesis. First support rerunning the same seed/policy on the same build; verify canonical events or hashes. Cross-version replay is a later contract, not assumed. Preserve original logs for visual playback independent of re-simulation.

Per-turn metrics: new information, meaningful contact, movement, damage, loot gain, extraction, decisions and outcomes. Per-run metrics: terminal reason, turns, survival/extraction counts, recovered and extracted value (separate), damage, idle/stall spans and event density. A turn with movement but no change in relevant information is a candidate lull, not proof of boredom. Compare distributions over fixed paired seeds across revisions; report sample sizes and avoid claiming causal balance changes from one seed.

Default batch stores summaries only, with bounded selection of detailed traces. Consider command-history memory separately. Reports and run artefacts stay untracked by default; commit small synthetic fixtures only.

## Milestone 4: LLM-friendly report (no API)

Proposed commands:

```sh
cargo run --release --bin playtest -- report --seed 42 --agent opportunistic --max-turns 60 --format markdown
cargo run --release --bin playtest -- replay --input run.jsonl
```

Use versioned JSONL for machine processing and Markdown for humans/ChatGPT. A report contains:
1. Header: rules, scenario/config, seed, source revision, policy, terminal condition and known limitations.
2. Decision timeline: turn, pre-action observation summary, actual intent, optional explicit policy rationale/expectation, visible outcomes. Never invent reasoning for an agent; label heuristic rationale as such.
3. Reviewer-only appendix: authoritative outcomes and hidden context at selected turns, clearly separated from player-facing information.
4. Metrics: counts, stalls, risk/reward proxies, cargo accounting status, representative turn IDs.
5. Truncation metadata: included/omitted turns and belief cells, byte budget, selection method. Keep critical events and terminal state; retain full trace separately when requested.

Example illustrative record (not actual gameplay):
```json
{"type":"decision","turn":12,"team_id":0,"observation":{"own_units":[{"id":7,"q":1,"r":2}],"signals":[{"q":3,"r":2,"loot_confidence":0.65}]},"intent":{"unit_intents":[{"type":"move","unit_id":7,"target":{"q":3,"r":2}}]},"policy_rationale":"loot signal exceeds threshold","visible_outcome":"moved toward signal"}
```
External report DTO uses target coordinates; the adapter converts to existing UnitIntent::Move.to_cell_id. This is not a change to the wire protocol.

Reviewer prompt: assess decision quality, clarity, agency, meaningful trade-offs, pacing and emergent narrative; cite turn IDs and separate observations from hypotheses. Identify at most three high-impact changes and suggest a paired-seed experiment for each. Do not claim felt enjoyment or audiovisual quality. Report evidence of uninteresting runs as well as notable runs.

Select a small reproducible sample (e.g. median outcome, high/low reward, stall-heavy and high-conflict runs; deduplicate seeds). Start with 10-100 runs and 3-5 reports, not a thousand. Default report budget 24 KiB UTF-8, configurable, not a token guarantee. Use existing ChatGPT subscription for manual reviews; no API key or LLM dependency.

## Milestone 5: optional interactive LLM player, only after useful manual reviews

Provide local stdin/stdout JSONL session: init -> observation -> intent -> result -> next observation or terminal. No omniscient state on player channel; separate reviewer output. Validate schema and revision, cap invalid retries and turns, never advance on invalid commands. Record concise optional rationale and expected outcome, not hidden reasoning. A caller can use a human, script or LLM; keep provider SDKs outside core.

First try a handful of human-mediated decisions or a single high-value decision per run. If adding paid inference, require explicit opt-in, caller-supplied credentials, a hard run/call/token budget, preflight cost estimate and conservative reservation before each request; stop when budget exhausted. No automatic paid CI, no recurring spend and no local model/GPU requirement. Suggested initial paid experiment ceiling GBP 5, not a commitment or an API pricing claim.

## Validation and scope

- Keep browser simulation and generated TS bindings working; run existing cargo test, npm run typecheck and WASM build in the appropriate implementation PRs.
- Add deterministic fixtures, observation redaction, accounting, terminal status, CLI and bounded-output tests.
- CI: tiny native smoke run with fixed seeds only; larger batches manually, offline, on demand. No inference in CI.
- Preserve strategic gravity-well/warp ideas for future scenario definitions; do not implement them, multiplayer, economy, audiovisual assets or new combat mechanics in this harness.
- Once the runner exists, benchmark actual resource use before scaling. A design review of logs is not a substitute for a rendered human playtest.

This is a planning document based on repository inspection, not a tested implementation. The first coding PR should implement milestone 1 and report baseline performance; later milestones can be independently reviewed and stopped if the evidence is not useful.


### Browser CI smoke tests

The `Browser campaign` workflow uses a fast gate on pull requests and pushes:
standalone 3D bookmark/model loading, a real desktop campaign move (with
animated playback), charging, extraction and settlement, and the mobile fleet
controls and formation movement using touch and reduced motion. Domain and
rendering-data checks still run before the browser gate. The gate writes phase
timings to the job log and captures a screenshot only on failure.

For exhaustive camera, selection, environment, purchasing, redeployment and
detachment interactions and success screenshots, manually run **Browser
campaign** with **Run exhaustive browser interactions and visual screenshots**
enabled (the manual-run default). Both modes still validate the production build;
the Pages upload remains conditional on a successful workflow.
