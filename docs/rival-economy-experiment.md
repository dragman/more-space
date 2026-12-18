# Experimental persistent rival economy

**Historical experiment and current tuning harness.** The persistent owner and fleet policies are now shared with the live campaign. The live default is the pressure rule (zero launch fees); linear and progressive fees remain optional benchmark configurations. These tables record the original matched runs before the subsequent runtime consolidation.

## Method

Five owners have separate campaign ledgers, durable ship IDs, hull condition, equipment, recovered cargo and credits. They repair, buy replacements, fit modules, expand up to the existing six-hull cap and submit whole-fleet AI objectives. Every roster competes in the same formed encounter rather than receiving loot out of band. All owners rotate through encounter teams; there are no disposable NPC factions or free replacement hulls. Nonviable owners remain dormant; a campaign stops if fewer than two can launch. Extracted cargo is banked; everything still deployed at the deadline is forfeited under the existing settlement rule.

Scenarios isolate asymmetric starting endowments:

- Equal: five owners with 200 credits, one scout and one dreadnought.
- Wealthy: focal owner starts with 1,000 credits and the usual hulls.
- Heavy: focal owner starts with six fully fitted dreadnoughts (weapon, armour, sensors) and 200 credits.
- Underdog: focal owner starts with one scout and 40 credits.
- Predation: equal wealth but one hunter and four scavengers.
- Role-swapped wealthy/heavy: the focal owner is a scavenger instead of a hunter; swap a second owner's role to keep the hunter count the same.

The experimental mass is 1 per scout, 2 per dreadnought plus one per two fitted modules (rounded down per ship). All four policy arms share replacement/repair/fitting/expansion policy and existing tactical extraction mass. An owner first funds an operating reserve, then optionally improves its ships; only affordable hulls deploy.

| Rule | Launch fee | Risk threshold |
|---|---|---|
| Baseline | 0 | Existing fleet AI |
| Pressure | 0 | Liquidity-dependent |
| Linear | 3 × mass CR | Liquidity-dependent |
| Progressive | 3 × mass + mass × (mass − 1) / 2 CR | Liquidity-dependent |

Pressure scales from 0 at 150+ CR to 1 at zero CR. It can lower the required observed power advantage to 1.05× and allows healthy, cash-strapped scavengers to pursue favourable contacts; it does not enable omniscience or suicidal attacks. A normal 2-hull fleet (mass 3) costs 12 CR under progressive fees, versus 207 CR for six fully fitted dreadnoughts (mass 18). These numbers are experimental, not proposals for deployment.

Seeded loot and spawn anchors use separate RNG streams in the canonical encounter constructor, so roster size does not inadvertently relocate resources or initial faction anchors for a matched seed. Actual tactical RNG and geometry-dependent extraction zones can still diverge. The experiment assumes no ability to sell stashed modules or hulls; **viable** means able to launch an owned hull or afford a scout and its fee, not a formal insolvency accounting definition.

## Runs and reproduction

Native release CLI; no extra browser sessions or per-PR batch gate.

```sh
cargo build --release --bin playtest
python3 scripts/run_rival_economy.py --seeds 10 --expeditions 50 --max-turns 90 --workers 8 --out results/economy
python3 scripts/run_rival_economy.py --seeds 10 --expeditions 50 --max-turns 90 --workers 8 --scenarios wealthy-scavenger heavy-scavenger --rules baseline progressive --out results/role-swap
python3 scripts/run_rival_economy.py --seeds 10 --expeditions 50 --max-turns 120 --workers 8 --scenarios wealthy heavy wealthy-scavenger heavy-scavenger --rules baseline progressive --out results/timeout
python3 scripts/run_rival_economy.py --seeds 5 --expeditions 50 --max-turns 120 --workers 8 --scenarios wealthy heavy wealthy-scavenger heavy-scavenger --rules baseline --out results/diagnostics
```

Default seeds 42–51, same seed range per arm. Each invocation writes raw JSONL and a Markdown/JSON summary. The main 320 campaigns completed 15,529 expeditions (765,455 turns); another 20 already-tested campaigns were re-run with extraction diagnostics. The experiment is deterministic for a fixed seed and configuration. The diagnostic fields were added after the main batch and do not change gameplay.

## Results: 200 campaigns, 90-turn deadline

Across the five primary starts, ten seeds per policy; each campaign runs up to 50 expeditions.

| Rule | Full 50-round campaigns / 50 | Mean viable owners / 5 | Mean final largest wealth share | Combat turns | Ships destroyed | Ships stranded |
|---|---:|---:|---:|---:|---:|---:|
| Baseline | 50 | 3.38 | 44.4% | 0.93% | 117 | 3,461 |
| Pressure | 50 | 3.34 | 45.0% | 1.02% | 123 | 3,608 |
| Linear | 49 | 2.68 | 45.3% | 0.98% | 134 | 2,464 |
| Progressive | 33 | 1.84 | 41.4% | 0.88% | 115 | 1,875 |

Progressive fees modestly reduced wealth concentration but also caused many more owners to become nonviable, which is not a healthy ecosystem. Pressure by itself made little practical difference to combat frequency. Larger fleets are not guaranteed to win in this harness, but it would be a mistake to claim the tactical game is balanced: far more losses come from forfeiture than destroyed hulls.

| Start | Rule | Runs | Expeditions | Focal wealth share (start → end) | Focal leads at end | Viable owners / 5 | Combat turns | Stranded / deployed |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| equal | baseline | 10 | 500 | 20% → 11% | 1/10 | 3.4 | 0.6% | 701/8330 |
| equal | pressure | 10 | 500 | 20% → 12% | 1/10 | 3.2 | 0.9% | 780/8388 |
| equal | linear | 10 | 500 | 20% → 19% | 3/10 | 2.8 | 0.8% | 525/6973 |
| equal | progressive | 10 | 455 | 20% → 26% | 3/10 | 2.0 | 1.0% | 418/5593 |
| wealthy | baseline | 10 | 500 | 41% → 18% | 2/10 | 3.7 | 1.4% | 689/8776 |
| wealthy | pressure | 10 | 500 | 41% → 15% | 1/10 | 3.7 | 1.5% | 774/8742 |
| wealthy | linear | 10 | 500 | 41% → 21% | 2/10 | 2.6 | 1.2% | 518/6770 |
| wealthy | progressive | 10 | 473 | 41% → 24% | 3/10 | 1.8 | 1.1% | 356/5416 |
| heavy | baseline | 10 | 500 | 56% → 29% | 5/10 | 3.3 | 1.1% | 684/7904 |
| heavy | pressure | 10 | 500 | 56% → 29% | 5/10 | 3.2 | 1.1% | 659/7749 |
| heavy | linear | 10 | 495 | 56% → 25% | 4/10 | 2.3 | 1.3% | 503/5951 |
| heavy | progressive | 10 | 486 | 56% → 28% | 3/10 | 1.6 | 1.1% | 323/5371 |
| underdog | baseline | 10 | 500 | 7% → 21% | 2/10 | 3.0 | 0.7% | 578/7487 |
| underdog | pressure | 10 | 500 | 7% → 21% | 2/10 | 3.1 | 0.8% | 586/7674 |
| underdog | linear | 10 | 500 | 7% → 14% | 2/10 | 2.8 | 0.6% | 462/6542 |
| underdog | progressive | 10 | 493 | 7% → 18% | 3/10 | 2.0 | 0.7% | 368/5162 |
| predation | baseline | 10 | 500 | 20% → 21% | 1/10 | 3.5 | 0.8% | 809/8945 |
| predation | pressure | 10 | 500 | 20% → 21% | 1/10 | 3.5 | 0.8% | 809/8944 |
| predation | linear | 10 | 500 | 20% → 13% | 0/10 | 2.9 | 0.9% | 456/6988 |
| predation | progressive | 10 | 486 | 20% → 21% | 1/10 | 1.8 | 0.6% | 410/5264 |

## Role swap: 40 campaigns, 90-turn deadline

| Start | Rule | Runs | Expeditions | Focal wealth share (start → end) | Focal leads at end | Viable owners / 5 | Combat turns | Stranded / deployed |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| wealthy-scavenger | baseline | 10 | 500 | 41% → 20% | 1/10 | 3.5 | 0.6% | 607/8493 |
| wealthy-scavenger | progressive | 10 | 459 | 41% → 9% | 1/10 | 1.7 | 1.0% | 361/5302 |
| heavy-scavenger | baseline | 10 | 500 | 56% → 23% | 2/10 | 3.5 | 0.9% | 780/8290 |
| heavy-scavenger | progressive | 10 | 383 | 56% → 26% | 3/10 | 1.7 | 1.0% | 345/3958 |

## Timeout sensitivity: 80 campaigns, 120-turn deadline

| Start | Rule | Runs | Expeditions | Focal wealth share (start → end) | Focal leads at end | Viable owners / 5 | Combat turns | Stranded / deployed |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| wealthy | baseline | 10 | 500 | 41% → 20% | 2/10 | 3.7 | 1.2% | 659/9165 |
| wealthy | progressive | 10 | 448 | 41% → 27% | 4/10 | 1.8 | 1.0% | 341/5055 |
| heavy | baseline | 10 | 500 | 56% → 33% | 6/10 | 3.2 | 1.2% | 688/7915 |
| heavy | progressive | 10 | 486 | 56% → 28% | 3/10 | 1.6 | 1.1% | 322/5371 |
| wealthy-scavenger | baseline | 10 | 500 | 41% → 20% | 1/10 | 3.5 | 0.6% | 607/8493 |
| wealthy-scavenger | progressive | 10 | 453 | 41% → 7% | 0/10 | 1.7 | 0.7% | 365/4792 |
| heavy-scavenger | baseline | 10 | 500 | 56% → 22% | 2/10 | 3.4 | 0.8% | 745/8047 |
| heavy-scavenger | progressive | 10 | 412 | 56% → 23% | 3/10 | 1.8 | 0.9% | 365/4134 |

## Diagnostic: extraction failure, not a dominant combat meta

Twenty baseline re-runs (five seeds each for wealthy/heavy hunter/scavenger starts; 120-turn deadline) produced 1,389 stranded hulls and 50 combat-destroyed hulls.

- 1,381 stranded hulls moved within the final five turns.
- 1,379 of those were no closer to their nearest extraction cell than they were ten turns earlier.
- Six were stationary; one was charging; one was charged but waiting.

This is evidence of extraction movement failing to make progress, not simply slow drive charging or a short deadline. Nearest-cell distance is a diagnostic, not proof of a particular blocked-route or oscillation cause. The benchmark forfeits these ships at timeout, so measured long-term dominance is strongly confounded by the extraction controller. Extending the cap from 90 to 120 did not eliminate the issue.

## Decision

Do not enable the progressive fee schedule in the playable campaign on this evidence. Keeping five factions viable and ensuring combat provides an intelligible risk is more important than forcing their wealth to converge. First inspect persistent extraction destinations, formation-footprint path feasibility and evasive rerouting; distinguish a delayed but recoverable extraction from actual destruction. Re-run the paired economy experiment after fixing that bottleneck.

**Asymmetric combat hypothesis:** stealth and sensor discipline may provide a better diminishing return on expensive fleets than fees. Test a single inexpensive scout using passive sensors, intermittent emissions and a limited ambush window against a costly formation, with escape and detection counterplay. Avoid an unavoidable one-shot rule; measure survival, damage per invested credit, valuable hull losses, and time to detect. This is a separate tactical experiment, not an implemented mechanic or an asserted economic fix.

## Extraction controller follow-up

A deterministic replay of campaign seed 42, heavy start, baseline policy, expedition 2 (encounter seed 43), at the 120-turn cap exposed an avoidance/charge oscillation. At turn 44, owner 1 started charging at zone 2. At turn 45 it evaded another extracting formation within potential weapon range; at turn 46 it returned, and continued alternating between the same two positions through turn 120. Warp progress never accumulated. This was a fleet objective problem, not a failure of the footprint A* implementation.

The revised fleet controller commits to extraction once the existing extraction criteria are met. It adds an eight-hex-equivalent cost to unsafe destination anchors instead of vetoing them outright, and holds to charge when inside a valid zone. Pre-extraction threat avoidance, weapon damage, formation movement, warp requirements and timeout settlement remain unchanged. The eight-hex weight is a provisional AI tuning choice, not a new game rule; routes still use the existing knowledge-limited planner.

To inspect a particular expedition (one-based offset within the campaign):

```sh
MORE_SPACE_TRACE_EXPEDITION=2 target/release/playtest economy --seed 42 --expeditions 2 --max-turns 120 --scenario heavy --rule baseline > replay-summary.json 2> replay-turns.jsonl
```

Each optional stderr record includes all ships, actual movement/decision/attack events, extraction geometry and charge progress. This is an omniscient offline diagnostic, not information available to the AI. The replay completes at turn 55 after the fix, with zero stranded hulls (previously eight) and two combat-destroyed hulls (previously one). Earlier expeditions also change under the new policy, so the paired replay is a campaign-level comparison, not an identical deployment snapshot. Regression tests separately exercise the original charging/avoidance condition and routing to an exit despite nearby contacts.

### Matched re-run after extraction fix (320 campaigns)

All 320 original matched configurations were repeated with the same seeds, policy arms and deadlines. No changes to economy rules.

| Batch | Expeditions before → after | Deployed before → after | Stranded before → after | Destroyed before → after | Combat turns before → after |
|---|---:|---:|---:|---:|---:|
| Primary (200 runs, 90 turns) | 9,888 → 9,998 | 142,969 → 158,574 | 11,408 → 0 | 489 → 8,966 | 0.95% → 7.32% |
| Role swap (40 runs, 90 turns) | 1,842 → 1,991 | 26,043 → 29,217 | 2,093 → 0 | 79 → 1,699 | 0.86% → 6.72% |
| Timeout sensitivity (80 runs, 120 turns) | 3,799 → 3,991 | 52,972 → 58,002 | 4,092 → 0 | 188 → 3,372 | 0.92% → 6.71% |

Zero hulls stranded across 245,793 deployments in 15,980 expeditions. The 90-turn primary mean expedition length fell from 48.1 to 41.2 turns. There is substantially more actual combat: the fix deliberately commits fleets to extraction despite threats, rather than repeatedly disengaging, so both the tactical exposure and long-run financial outcomes change. These are paired configurations, not identical per-turn trajectories.

Selected balance outcomes after the fix (ten campaigns per row, 90-turn deadline):

| Focal start / role | Rule | Final focal asset share | Focal leads | Mean viable owners / 5 |
|---|---|---:|---:|---:|
| Heavy hunter | Baseline | 65% | 10/10 | 2.9 |
| Heavy hunter | Progressive | 37% | 7/10 | 2.2 |
| Heavy scavenger | Baseline | 53% | 10/10 | 3.4 |
| Heavy scavenger | Progressive | 31% | 2/10 | 2.4 |
| Wealthy hunter | Baseline | 38% | 8/10 | 3.4 |
| Wealthy scavenger | Baseline | 19% | 2/10 | 3.2 |

The dominant heavy starting fleet is now consistently advantaged rather than artificially penalised by stranding. Progressive fees reduce that advantage but also reduce rival viability; this does not establish that they should ship. The stealth/ambush hypothesis remains an appropriate separate follow-up experiment. There is no proof that every possible layout or fleet will extract; the empirical result is zero timeouts in this tested set, with movement and charge requirements still enforced.

#### Updated primary results

| Start | Rule | Runs | Expeditions | Focal wealth share (start → end) | Focal leads at end | Viable owners / 5 | Combat turns | Stranded / deployed |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| equal | baseline | 10 | 500 | 20% → 27% | 2/10 | 3.7 | 8.7% | 0/9487 |
| equal | pressure | 10 | 500 | 20% → 27% | 2/10 | 3.7 | 8.7% | 0/9395 |
| equal | linear | 10 | 500 | 20% → 26% | 5/10 | 3.4 | 7.9% | 0/7733 |
| equal | progressive | 10 | 500 | 20% → 29% | 4/10 | 2.9 | 6.8% | 0/6256 |
| wealthy | baseline | 10 | 500 | 41% → 38% | 8/10 | 3.4 | 7.0% | 0/8838 |
| wealthy | pressure | 10 | 500 | 41% → 38% | 8/10 | 3.4 | 6.8% | 0/8784 |
| wealthy | linear | 10 | 500 | 41% → 46% | 8/10 | 2.7 | 7.1% | 0/7456 |
| wealthy | progressive | 10 | 500 | 41% → 34% | 5/10 | 2.9 | 7.2% | 0/6628 |
| heavy | baseline | 10 | 500 | 56% → 65% | 10/10 | 2.9 | 6.7% | 0/7702 |
| heavy | pressure | 10 | 500 | 56% → 67% | 10/10 | 2.7 | 6.5% | 0/7630 |
| heavy | linear | 10 | 498 | 56% → 59% | 9/10 | 2.4 | 5.5% | 0/6446 |
| heavy | progressive | 10 | 500 | 56% → 37% | 7/10 | 2.2 | 5.9% | 0/5617 |
| underdog | baseline | 10 | 500 | 7% → 22% | 5/10 | 3.8 | 8.0% | 0/9838 |
| underdog | pressure | 10 | 500 | 7% → 21% | 3/10 | 3.8 | 7.8% | 0/9781 |
| underdog | linear | 10 | 500 | 7% → 27% | 5/10 | 3.3 | 7.4% | 0/7803 |
| underdog | progressive | 10 | 500 | 7% → 19% | 2/10 | 3.3 | 7.3% | 0/6326 |
| predation | baseline | 10 | 500 | 20% → 33% | 7/10 | 3.7 | 7.9% | 0/9465 |
| predation | pressure | 10 | 500 | 20% → 33% | 7/10 | 3.7 | 8.1% | 0/9451 |
| predation | linear | 10 | 500 | 20% → 40% | 8/10 | 3.1 | 7.1% | 0/7359 |
| predation | progressive | 10 | 500 | 20% → 31% | 7/10 | 3.2 | 7.9% | 0/6579 |

#### Updated role swap results

| Start | Rule | Runs | Expeditions | Focal wealth share (start → end) | Focal leads at end | Viable owners / 5 | Combat turns | Stranded / deployed |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| wealthy-scavenger | baseline | 10 | 500 | 41% → 19% | 2/10 | 3.2 | 7.5% | 0/8879 |
| wealthy-scavenger | progressive | 10 | 500 | 41% → 21% | 2/10 | 2.9 | 6.7% | 0/6446 |
| heavy-scavenger | baseline | 10 | 500 | 56% → 53% | 10/10 | 3.4 | 6.5% | 0/8474 |
| heavy-scavenger | progressive | 10 | 491 | 56% → 31% | 2/10 | 2.4 | 6.1% | 0/5418 |

#### Updated timeout sensitivity results

| Start | Rule | Runs | Expeditions | Focal wealth share (start → end) | Focal leads at end | Viable owners / 5 | Combat turns | Stranded / deployed |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| wealthy | baseline | 10 | 500 | 41% → 38% | 8/10 | 3.4 | 7.0% | 0/8838 |
| wealthy | progressive | 10 | 500 | 41% → 34% | 5/10 | 2.9 | 7.2% | 0/6628 |
| heavy | baseline | 10 | 500 | 56% → 65% | 10/10 | 2.9 | 6.7% | 0/7702 |
| heavy | progressive | 10 | 500 | 56% → 37% | 7/10 | 2.2 | 5.9% | 0/5617 |
| wealthy-scavenger | baseline | 10 | 500 | 41% → 19% | 2/10 | 3.2 | 7.5% | 0/8879 |
| wealthy-scavenger | progressive | 10 | 500 | 41% → 21% | 2/10 | 2.9 | 6.7% | 0/6446 |
| heavy-scavenger | baseline | 10 | 500 | 56% → 53% | 10/10 | 3.4 | 6.5% | 0/8474 |
| heavy-scavenger | progressive | 10 | 491 | 56% → 31% | 2/10 | 2.4 | 6.1% | 0/5418 |
