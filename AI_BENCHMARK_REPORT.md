# Innovation 4th Edition — AI Elo & Benchmarking Report

**Current Release (`v1.13`):** **Feature Architecture v5 + 50k TD(λ) Self-Play + Action-2 Achieve Gating + Rebalanced Difficulty Ladder** (`src/data/tdWeights.*.json` retrained from scratch across `4,000` warmstart + `50,000` TD self-play games per variant).  
**Baseline Anchor (`1500.0` Elo):** `Old Hard TD` @ commit `f8ef817` (`v1.11.2`)  
**Previous Architecture (`v4`):** Commit `acec3d7` (`v1.12.2`, `featureVersion: 4`, 30k-trained weights)

---

## v1.13 (`Feature v5`, `50k` Training, `A2` Achieve Gating & Tuned Elo Spread — `8,850` Games)

### 1. Architecture, Training & Planner Changes (`v4 -> v5 / v1.13`)
1. **Dense `v5` Feature Cleanup ([`src/engine/tdFeatures.ts`](./src/engine/tdFeatures.ts)):** Bumped `TD_FEATURE_VERSION = 5` (`827 / 997 / 1,180` inputs for `1v1 / 1v1v1 / 2v2`). Removed self/ally readiness cliffs and collinear anti-achieve proxies (`actions_remaining`, duplicate `Block A == B0`, `self_ready_std_ach`, `slot0_self_ready_std_ach`, `slot1_ally_ready_std_ach`, `self_has_ready_std_ach`, `self_score_to_next_ach`, `std_ach_remaining`, `min_std_ach_age`, `max_std_ach_age`, `opp_score_to_next_ach`, `opp_ready_std_ach`, `self_within_5_of_next_ach`, `opp_within_5_of_next_ach`, `blue_has_demand`, `eliminated`, `has_space_traffic_risk`, duplicate `persona` flags, `team_ach_div6`, `opp_team_ach_div6`, `ally_score_*`, `ally_can_claim_next_ach`, `ally_ready_std_ach`) and added `self_contested_ready_ach`.
2. **Turn-Boundary vs Intra-Turn Discounting ([`src/engine/tdNetwork.ts`](./src/engine/tdNetwork.ts)):** Set turn-boundary `γ = 0.985` with intra-turn `γ_intra = 0.998` across `trajectoryTurns` so claiming achievements inside a turn is not artificially penalized relative to delaying into the next turn.
3. **50k Self-Play Training ([`scripts/train-td.ts`](./scripts/train-td.ts)):** Trained all three models fresh (`--fresh`, `4,000` warmstart + `50,000` TD self-play games, Champion Gating vs best historical checkpoint, `26` workers):
   * **`1v1` (`tdWeights.1v1.json`, `1259.9 KB`):** Champion `@ 45,032/50,000` — **`195W-5L-0D` (`97.5% ± 2.2%`)**, avg `34.8t` vs Heuristic (`12,421s`).
   * **`1v1v1` (`tdWeights.1v1v1.json`, `1496.3 KB`):** Champion `@ 50,000/50,000` — **`153W-47L-0D` (`76.5% ± 5.9%`)**, avg `33.4t` vs 2× Heuristic (`20,773s`).
   * **`2v2` (`tdWeights.2v2.json`, `2331.9 KB`):** Champion `@ 50,000/50,000` — **`188W-12L-0D` (`94.0% ± 3.3%`)**, avg `33.0t` vs Heuristic (`26,662s`).
4. **Action-2 Achieve Gating & Non-Achievement Temperature Smoothing ([`src/engine/tdPlanner.ts`](./src/engine/tdPlanner.ts), [`src/engine/tdProfiles.ts`](./src/engine/tdProfiles.ts)):** Separated `achieveTemperature` (`0.14 / 0.08 / 0.03 / 0 / 0`) from general action `temperature` (`2.35 / 0.55 / 0.32 / 0.14 / 0`) and prompt `promptTemperature` (`0.85 / 0.12 / 0.08 / 0 / 0`), and retained the best eligible `achieve` candidate in Action-1 `beamCandidates` so mid-to-top tiers never drop obvious achievements via softmax noise or beam eviction.

### 2. Achievement Miss-Rate & Raw-NN Valuation Diagnostics (`1v1`, `40g`/tier vs `td_hard`)
| Tier | `v4` (`acec3d7`) Miss Rate | `v5` Pre-Tune Miss Rate | `v5` Tuned (`v1.13`) Miss Rate | `v1.13` Breakdown (`softmax / rawNN / oppReply`) |
|---|---:|---:|---:|---|
| `td_very_easy` | `43.5%` (`10/23`) | `27.8%` (`5/18`) | **`31.6%`** (`6/19`) | `1 / 5 / 0` |
| `td_easy` | `56.1%` (`32/57`) | `35.7%` (`5/14`) | **`16.7%`** (`13/78`) | `3 / 10 / 0` |
| `td_medium` | `22.1%` (`27/122`) | `8.8%` (`7/80`) | **`7.4%`** (`6/81`) | `0 / 5 / 1` |
| `td_hard` | `22.2%` (`34/153`) | `9.5%` (`10/105`) | **`14.4%`** (`15/104`)* | `0 / 14 / 1` *(120g `T=0.15` probe: **`6.2%`**, `18/290`)* |
| `td_expert` | `16.7%` (`18/108`) | `8.6%` (`10/116`) | **`13.5%`** (`17/126`) | `0 / 15 / 2` |
| `heuristic` | `3.3%` (`1/30`) | `3.2%` (`1/31`) | **`0.0%`** (`0/22`) | — |

* **Raw-NN `V(afterAchieve) - V(before)` (`td_medium` midgame):** shifted from **`-0.0111`** in `v4` (`1v1`, `324` samples) to **`+0.0196`** (`1v1`, `348` samples, `24.4%` negative), **`+0.0240`** (`1v1v1`, `179` samples, `19.6%` negative), and **`+0.0024`** (`2v2`, `175` samples, `32.0%` negative).

### 3. Joint Bradley-Terry / Luce-Shepard 12-Model Elo Standings (`8,850` Games)
Evaluates **`6,240` fresh post-tuning games** (`2,520` round-robin + `1,290` within-`v5` matchups + `2,430` cross-commit duels) plus **`2,610` unedited `td_expert` / `td_very_easy` / `heuristic` cross-commit anchors**, anchored at **`Old Hard TD (f8ef817) = 1500.0` Elo** per variant:

#### A. `1v1` (`43` Matchups, `3,060` Games, Reduced $\chi^2 = 1.35$)
| Rank | Model | Elo | ±95% vs Anchor | Games |
|---:|---|---:|---:|---:|
| #1 | **Expert TD (`v5` / `v1.13`)** | **1670.4** | `± 41.3` | 840 |
| #2 | Expert TD (`v4` / `acec3d7`) | 1642.4 | `± 55.1` | 320 |
| #3 | Hard TD (`v4` / `acec3d7`) | 1550.6 | `± 60.8` | 270 |
| #4 | **Hard TD (`v5` / `v1.13`)** | **1509.2** | `± 41.1` | 870 |
| #5 | Old Hard TD (`f8ef817` Anchor) | **1500.0** | *anchor* | 490 |
| #6 | Medium TD (`v4` / `acec3d7`) | 1409.3 | `± 66.7` | 240 |
| #7 | **Medium TD (`v5` / `v1.13`)** | **1307.7** | `± 47.0` | 750 |
| #8 | **Easy TD (`v5` / `v1.13`)** | **1103.4** | `± 58.2` | 750 |
| #9 | **Heuristic (Legacy)** | **1067.0** | `± 58.5` | 720 |
| #10 | Easy TD (`v4` / `acec3d7`) | 944.8 | `± 79.6` | 180 |
| #11 | **Very Easy TD (`v5` / `v1.13`)** | **754.7** | `± 75.0` | 510 |
| #12 | Very Easy TD (`v4` / `acec3d7`) | 705.8 | `± 91.2` | 180 |

* *Adjacent `v5` Tier Gaps (`1v1`):* Very Easy → Easy `+348.7 (±56.1)` · Easy → Medium `+204.3 (±45.8)` · Medium → Hard `+201.5 (±39.9)` · Hard → Expert `+161.1 (±36.7)`.
* *`1v1` 6-AI Round-Robin (`60g`/pair, `900g`):* Expert `91.0%` (`273W-27L`) · Hard `76.7%` (`230W-70L`) · Medium `59.0%` (`177W-123L`) · Easy `37.3%` (`112W-188L`) · Heuristic `29.7%` (`89W-211L`) · Very Easy `6.3%` (`19W-281L`).

#### B. `1v1v1` / 3p FFA (`42` Matchups, `2,760` Games, Reduced $\chi^2 = 0.83$)
| Rank | Model | Elo | ±95% vs Anchor | Games |
|---:|---|---:|---:|---:|
| #1 | Expert TD (`v4` / `acec3d7`) | 1623.3 | `± 57.8` | 330 |
| #2 | **Expert TD (`v5` / `v1.13`)** | **1595.3** | `± 39.6` | 840 |
| #3 | Hard TD (`v4` / `acec3d7`) | 1503.0 | `± 60.7` | 270 |
| #4 | Old Hard TD (`f8ef817` Anchor) | **1500.0** | *anchor* | 480 |
| #5 | **Hard TD (`v5` / `v1.13`)** | **1492.8** | `± 41.4` | 870 |
| #6 | Medium TD (`v4` / `acec3d7`) | 1437.6 | `± 68.0` | 240 |
| #7 | **Medium TD (`v5` / `v1.13`)** | **1364.6** | `± 49.0` | 600 |
| #8 | **Easy TD (`v5` / `v1.13`)** | **1232.1** | `± 64.2` | 510 |
| #9 | **Heuristic (Legacy)** | **1226.8** | `± 59.5` | 660 |
| #10 | Easy TD (`v4` / `acec3d7`) | 1101.1 | `± 80.7` | 180 |
| #11 | Very Easy TD (`v4` / `acec3d7`) | 991.2 | `± 81.4` | 180 |
| #12 | **Very Easy TD (`v5` / `v1.13`)** | **911.5** | `± 83.4` | 360 |

* *Adjacent `v5` Tier Gaps (`1v1v1`):* Very Easy → Easy `+320.6 (±69.0)` · Easy → Medium `+132.6 (±58.9)` · Medium → Hard `+128.1 (±41.2)` · Hard → Expert `+102.6 (±35.2)`.
* *`1v1v1` 6-AI Round-Robin (`48g`/pair, `720g`):* Expert `91.7%` (`219W-19L-2D`) · Hard `75.8%` (`181W-57L-2D`) · Medium `59.2%` (`142W-98L`) · Easy `40.0%` (`96W-144L`) · Heuristic `25.2%` (`60W-179L-1D`) · Very Easy `8.1%` (`19W-220L-1D`).

#### C. `2v2` Team Mode (`43` Matchups, `3,030` Games, Reduced $\chi^2 = 1.17$)
| Rank | Model | Elo | ±95% vs Anchor | Games |
|---:|---|---:|---:|---:|
| #1 | Expert TD (`v4` / `acec3d7`) | 1608.8 | `± 53.5` | 330 |
| #2 | **Expert TD (`v5` / `v1.13`)** | **1600.3** | `± 39.9` | 810 |
| #3 | Old Hard TD (`f8ef817` Anchor) | **1500.0** | *anchor* | 480 |
| #4 | Hard TD (`v4` / `acec3d7`) | 1493.9 | `± 58.8` | 270 |
| #5 | **Hard TD (`v5` / `v1.13`)** | **1483.3** | `± 40.5` | 840 |
| #6 | Medium TD (`v4` / `acec3d7`) | 1366.9 | `± 63.6` | 240 |
| #7 | **Medium TD (`v5` / `v1.13`)** | **1313.7** | `± 45.2` | 750 |
| #8 | **Easy TD (`v5` / `v1.13`)** | **1173.8** | `± 53.7` | 750 |
| #9 | **Heuristic (Legacy)** | **1087.5** | `± 54.5` | 720 |
| #10 | Easy TD (`v4` / `acec3d7`) | 1004.1 | `± 75.1` | 180 |
| #11 | Very Easy TD (`v4` / `acec3d7`) | 896.7 | `± 78.6` | 180 |
| #12 | **Very Easy TD (`v5` / `v1.13`)** | **875.0** | `± 66.5` | 510 |

* *Adjacent `v5` Tier Gaps (`2v2`):* Very Easy → Easy `+298.8 (±49.5)` · Easy → Medium `+140.0 (±41.4)` · Medium → Hard `+169.6 (±37.7)` · Hard → Expert `+116.9 (±36.2)`.
* *`2v2` 6-AI Round-Robin (`60g`/pair, `900g`):* Expert `88.7%` (`266W-34L`) · Hard `75.5%` (`226W-73L-1D`) · Medium `57.2%` (`171W-128L-1D`) · Easy `40.0%` (`120W-180L`) · Heuristic `31.0%` (`92W-206L-2D`) · Very Easy `7.7%` (`23W-277L`).

---

## Historical: `v1.12` AI Tier Rename & New Medium Tier (`1,260` Games)

To eliminate the ~590 Elo gap between old `Medium TD` (`922.5`) and `Hard TD` (`1512.4`), `v1.12` renamed the existing tiers and introduced a new `Medium TD AI` (`td_medium`) combining `Easy` and `Hard` planner settings (`drawSamples=3`, `dogmaSamples=2`, `enableOpponentReply=true`, `enableLookahead=true`, `action2BeamWidth=0` fast Action-2 combo check, `temperature=0.22`, `promptTemperature=0.05`):

### Tier Mapping (`v1.11.x` -> `v1.12`)
| `v1.12` Tier | `v1.12` ID | Legacy (`v1.11.x`) Tier | Grand-Pooled / Anchored Elo (`Old Hard TD = 1500.0`) | 95% CI |
|---|---|---|---:|---:|
| **Expert TD AI** | `td_expert` *(alias `td_full`)* | Full TD AI (`td_full`) | **1632.8** | `± 13.7` |
| **Hard TD AI** | `td_hard` | Hard TD AI (`td_hard`) | **1512.4** | `± 11.8` |
| *Old Hard TD (`f8ef817`)* | — | *Old Hard TD* | **1500.0** | *anchor* |
| **Medium TD AI (New)** | `td_medium` | *(New intermediate tier)* | **1326.8** | `± 26.2` |
| **Heuristic** | `heuristic` | Heuristic | **1011.2** | `± 22.5` |
| **Easy TD AI** | `td_easy` | Medium TD AI (`td_medium`) | **922.5** | `± 24.9` |
| **Very Easy TD AI** | `td_very_easy` | Easy TD AI (`td_easy`) | **757.7** | `± 26.5` |

### New `Medium TD AI` (`td_medium`) Benchmark Results (`1,260` `1v1` Games)
* **Gauntlet (`seed=112010`, `14` workers, `400` games/pair = `1,200` games):**
  * `Medium TD AI` vs `Easy TD AI` (`922.5` Elo): **`383W-17L-0D` (`95.8% ± 2.0%`)**, Avg `41.5t`
  * `Medium TD AI` vs `Heuristic` (`1011.2` Elo): **`317W-83L-0D` (`79.3% ± 4.0%`)**, Avg `43.2t`
  * `Medium TD AI` vs `Hard TD AI` (`1512.4` Elo): **`109W-291L-0D` (`27.3% ± 4.4%`)**, Avg `40.1t`
* **Cross-Commit Anchor Duel (`seed=112020`, `60` paired games vs `Old Hard TD` @ `f8ef817` = `1500.0`):**
  * `Medium TD AI` vs `Old Hard TD` (`f8ef817`): **`18W-42L-0D` (`30.0% ± 11.6%`)**, Avg `39.7t`
* **Bradley-Terry MLE Elo (`1,260` games against fixed anchors):** **`1326.8 (± 26.2)`**

---

## 1. Executive Summary

Across **28,000 pooled 1v1 games** (Bradley-Terry MLE anchored at **`Old Hard TD = 1500.0`**, spanning Phases 1–3, the **6,000-game / 2,000-matches-per-AI** 6-tier round-robin, and the **9,400-game Old-vs-New Tier Stability Suite**) plus **1,740 ablation games**, **100 `2v2` games**, **520 `1v1v1` games**, and single-thread latency checks:

* **All AI tiers maintain clean hierarchy with minimal drift on weaker tiers** (`28,000`-game 10-node pool): Old/New Easy (`757.7 / 749.2`, `200W-200L` mirror) -> Old/New Medium (`922.5 / 917.8`, `200W-200L` mirror) -> Heuristic (`1011.2`) -> Old Hard (`1500.0`) -> New Hard (`1512.4`, `+12.4` Elo) -> Old Full (`1577.8`) -> Full v2 (`1602.9`) -> **New Full v3 (`1632.8`)**.
* **Tier impact verification (`td_easy`, `td_medium`, `td_hard`):**
  * **`td_easy` & `td_medium`:** **Zero execution-path impact** (`enableOpponentReply: false`, `enableLookahead: false`, `action2BeamWidth: 0`). Direct `Old` vs `New` (`400g` each) came out **`200W-200L-0D` (`50.0%`)** for both Easy and Medium.
  * **`td_hard`:** `plannerOptions` in [`src/engine/tdWeights.ts`](./src/engine/tdWeights.ts) were untouched, but shared planner fixes in [`src/engine/tdPlanner.ts`](./src/engine/tdPlanner.ts) (`Bug Fix #2` dynamic opponent actions, `Bug Fix #3` `beamExpanded` filter, and `1v1v1` `Max^n`) yielded only **`+12.4` pooled Elo** (`+14.0` in the `9,400g` stability run; `967W-1031L-2D` or `48.4% vs 51.6%` over `2,000` direct `Old Hard vs New Hard` games) and **`33.5% (±6.5%)`** in `1v1v1` (`33.3%` parity).
* **Dedicated 2,000-matches-each 6-AI `1v1` tournament (`6,000` games, `400`g/pair):** **New Full TD (`1622.2 ± 27.7`, `83.9%` overall)** beat Old Full TD (**`1569.2 ± 27.0`**, `55.8%` head-to-head), Hard TD (`67.0%`), Heuristic (`96.5%`), Medium TD (`100.0%`), and Easy TD (`100.0%`) for **`+53.0` Elo over Old Full TD**.
* **Grand-pooled `1v1` gain (`Old Full` -> `New Full v3`):** **`+55.0` Elo** (`1577.8 -> 1632.8`, **`+132.8` Elo** above `Old Hard TD`, **`+120.4` Elo** above `New Hard TD`).
* **`2v2` improvement:** `Full v3` defeated `Old Full TD` **`59W-41L-0D` (`59.0% ± 9.6%`)** over 100 games.
* **`1v1v1` (`Max^n` fix):** With paranoid `min-aiId` opponent modeling, `Full v3` scored only `30.8% ± 8.3%` (`37-37-46-0D`) vs two `Old Full TD` seats (`33.3%` parity). Switching `1v1v1` opponent counter-play to **Max^n** raised `Full v3` to **`41.3% ± 6.8%` (`82-63-54-1D`)** over 200 games (+8.0 percentage points over `33.3%` parity).
* **Single-thread move latency (`1v1`, 4-game check):** `239.4 ms/move` (`Full v3`) vs `57.9 ms/move` (`Old Full`).

---

## 2. `1v1` Bradley-Terry Elo Ratings

### A. 6-AI Round-Robin — `2,000` Matches Each (`400` Games/Pair = `6,000` Games)
* **Date:** `2026-12-08 00:31:28` | **Mode:** `round-robin` (`1v1`) | **Seed:** `910200` | **Workers:** `28` | **Anchor:** `Hard TD AI = 1500.0` (exact unregularized MLE)

| Rank | AI Variant | Elo | 95% CI | Total Record (2,000g/AI) | Overall Win % | Mean Speed (28w) |
|---:|---|---:|---:|---|---:|---:|
| #1 | **New Full TD (v3)** | **1622.2** | `± 27.7` | `1677W-323L-0D` | `83.9%` | `1359.9 ms/move` |
| #2 | Old Full TD (`f8ef817`) | 1569.2 | `± 27.0` | `1581W-419L-0D` | `79.0%` | `270.3 ms/move` |
| #3 | Hard TD AI (`td_hard`) | **1500.0** | *anchor* | `1452W-548L-0D` | `72.6%` | `71.0 ms/move` |
| #4 | Heuristic (`heuristic`) | 1013.0 | `± 40.5` | `637W-1363L-0D` | `31.9%` | `28.4 ms/move` |
| #5 | Medium TD AI (`td_medium`) | 916.1 | `± 42.5` | `470W-1530L-0D` | `23.5%` | `8.9 ms/move` |
| #6 | Easy TD AI (`td_easy`) | 736.3 | `± 46.4` | `183W-1817L-0D` | `9.2%` | `4.9 ms/move` |

#### Win-Rate Matrix (Row vs Column, `400` Games Each)

| Row \ Col | `td_easy` | `td_medium` | `heuristic` | `td_hard` | `old_full` | `new_full` |
|---|---:|---:|---:|---:|---:|---:|
| **Easy TD AI** | --- | `20.8%` | `24.8%` | `0.0%` | `0.3%` | `0.0%` |
| **Medium TD AI** | `79.3%` | --- | `36.8%` | `1.0%` | `0.5%` | `0.0%` |
| **Heuristic** | `75.3%` | `63.2%` | --- | `9.5%` | `7.8%` | `3.5%` |
| **Hard TD AI** | `100.0%` | `99.0%` | `90.5%` | --- | `40.5%` | `33.0%` |
| **Old Full TD** | `99.8%` | `99.5%` | `92.3%` | `59.5%` | --- | `44.3%` |
| **New Full TD (v3)** | `100.0%` | `100.0%` | `96.5%` | `67.0%` | `55.8%` | --- |

#### All 15 Pairwise Matchups (`400` Games Each, Seed `910200`)

| Matchup | Record | Row Win % (95% CI) | BT Expected | Residual | Avg Turns | Speed (ms/move) | Wall Time |
|---|---|---:|---:|---:|---:|---|---:|
| Easy TD vs Medium TD | `83W-317L-0D` | `20.8% (±4.0%)` | `26.2%` | `-5.5%` | `52.2t` | `6.6 vs 6.7` | `18.4s` |
| Easy TD vs Heuristic | `99W-301L-0D` | `24.8% (±4.2%)` | `16.9%` | `+7.9%` | `44.9t` | `5.0 vs 22.9` | `32.6s` |
| Easy TD vs Hard TD | `0W-400L-0D` | `0.0% (±0.0%)` | `1.2%` | `-1.2%` | `33.8t` | `4.1 vs 39.7` | `35.5s` |
| Easy TD vs Old Full TD | `1W-399L-0D` | `0.3% (±0.5%)` | `0.8%` | `-0.6%` | `32.6t` | `4.1 vs 149.1` | `122.1s` |
| Easy TD vs New Full TD (v3) | `0W-400L-0D` | `0.0% (±0.0%)` | `0.6%` | `-0.6%` | `32.6t` | `4.7 vs 886.2` | `689.9s` |
| Medium TD vs Heuristic | `147W-253L-0D` | `36.8% (±4.7%)` | `36.4%` | `+0.4%` | `43.7t` | `10.4 vs 35.6` | `48.1s` |
| Medium TD vs Hard TD | `4W-396L-0D` | `1.0% (±1.0%)` | `3.4%` | `-2.4%` | `34.6t` | `8.9 vs 82.2` | `70.5s` |
| Medium TD vs Old Full TD | `2W-398L-0D` | `0.5% (±0.7%)` | `2.3%` | `-1.8%` | `32.5t` | `9.7 vs 316.8` | `234.2s` |
| Medium TD vs New Full TD (v3) | `0W-400L-0D` | `0.0% (±0.0%)` | `1.7%` | `-1.7%` | `32.4t` | `8.4 vs 1548.1` | `1117.1s` |
| Heuristic vs Hard TD | `38W-362L-0D` | `9.5% (±2.9%)` | `5.7%` | `+3.8%` | `37.5t` | `29.6 vs 80.9` | `95.5s` |
| Heuristic vs Old Full TD | `31W-369L-0D` | `7.8% (±2.6%)` | `3.9%` | `+3.8%` | `37.2t` | `28.0 vs 303.6` | `290.5s` |
| Heuristic vs New Full TD (v3) | `14W-386L-0D` | `3.5% (±1.8%)` | `2.9%` | `+0.6%` | `35.3t` | `26.1 vs 1525.2` | `1279.1s` |
| Hard TD vs Old Full TD | `162W-238L-0D` | `40.5% (±4.8%)` | `40.2%` | `+0.3%` | `39.6t` | `81.7 vs 302.7` | `374.2s` |
| Hard TD vs New Full TD (v3) | `132W-268L-0D` | `33.0% (±4.6%)` | `33.1%` | `-0.1%` | `39.6t` | `70.5 vs 1362.0` | `1380.6s` |
| Old Full TD vs New Full TD (v3) | `177W-223L-0D` | `44.3% (±4.9%)` | `42.4%` | `+1.8%` | `39.4t` | `279.5 vs 1478.2` | `1676.1s` |

* **Victory Methods (6,000 games):** Achievements `5,408` (`90.1%`), Score Age 12+ `286` (`4.8%`), Globalization `93` (`1.6%`), Bioengineering `68` (`1.1%`), Self Service `56` (`0.9%`), Astrogeology `23` (`0.4%`), Empiricism `22` (`0.4%`), Elimination `21` (`0.4%`), Collaboration `18` (`0.3%`), A.I. `5` (`0.1%`).

---

### B. Grand-Pooled `10`-Node `1v1` Bradley-Terry Elo Ratings (`28,000` Games)

Combines all five `1v1` campaigns (Phases 1–3, the 6-AI 2,000g-each Round-Robin, and the 9,400-game Tier Stability Suite) with **Old (`f8ef817`)** and **New (`v1.11.3`)** tracked as distinct nodes for Easy, Medium, Hard, and Full (`Old Hard TD = 1500.0` anchor, exact unregularized MLE).

| Rank | AI Variant | Grand-Pooled Elo | 95% CI | Total Record (W-L-D) | Pooled Win % | Total Games |
|---:|---|---:|---:|---|---:|---:|
| #1 | **New Full TD (v3)** | **1632.8** | `± 13.7` | `3164W-1234L-2D` | `71.9%` | 4,400 |
| #2 | Full v2 (3 Planner Bug Fixes) | 1602.9 | `± 12.6` | `2162W-1637L-1D` | `56.9%` | 3,800 |
| #3 | Old Full TD (`f8ef817`) | 1577.8 | `± 9.9` | `6396W-3002L-2D` | `68.1%` | 9,400 |
| #4 | **New Hard TD (v3)** | **1512.4** | `± 11.8` | `3998W-2100L-2D` | `65.6%` | 6,100 |
| #5 | Old Hard TD (`f8ef817`) | **1500.0** | *anchor* | `5805W-4492L-3D` | `56.4%` | 10,300 |
| #6 | Heuristic (`heuristic`, unchanged) | 1011.2 | `± 22.5` | `2742W-4056L-2D` | `40.3%` | 6,800 |
| #7 | Old Medium TD (`f8ef817`) | 922.5 | `± 24.9` | `1347W-2653L-0D` | `33.7%` | 4,000 |
| #8 | New Medium TD (v3) | 917.8 | `± 25.9` | `1113W-2487L-0D` | `30.9%` | 3,600 |
| #9 | Old Easy TD (`f8ef817`) | 757.7 | `± 26.5` | `691W-3308L-1D` | `17.3%` | 4,000 |
| #10 | New Easy TD (v3) | 749.2 | `± 27.6` | `575W-3024L-1D` | `16.0%` | 3,600 |

---

### C. Dedicated Old-vs-New Tier Stability Suite (`9,400` `1v1` + `200` `1v1v1` Games)
* **Dates:** `2026-12-08 03:01:44` (`1v1`, `seed=950200`) & `2026-12-08 04:17:19` (`1v1v1`, `seed=960200`) | **Workers:** `28`

| Rank | AI Variant | Stability Suite Elo | 95% CI | Record (W-L-D) | Win % | Mean Speed (28w) |
|---:|---|---:|---:|---|---:|---:|
| #1 | **New Full TD (v3)** | **1636.7** | `± 30.6` | `407W-193L-0D` | `67.8%` | `1265.5 ms/move` |
| #2 | Old Full TD (`f8ef817`) | 1570.3 | `± 21.1` | `708W-492L-0D` | `59.0%` | `309.6 ms/move` |
| #3 | **New Hard TD (v3)** | **1514.0** | `± 13.6` | `2546W-1552L-2D` | `62.1%` | `77.5 ms/move` |
| #4 | Old Hard TD (`f8ef817`) | **1500.0** | *anchor* | `2444W-1654L-2D` | `59.6%` | `85.8 ms/move` |
| #5 | Heuristic | 1037.3 | `± 37.8` | `1202W-1197L-1D` | `50.1%` | `35.3 ms/move` |
| #6 | Old Medium TD (`f8ef817`) | 950.4 | `± 40.7` | `661W-939L-0D` | `41.3%` | `8.7 ms/move` |
| #7 | New Medium TD (v3) | 942.4 | `± 40.9` | `643W-957L-0D` | `40.2%` | `8.6 ms/move` |
| #8 | Old Easy TD (`f8ef817`) | 783.8 | `± 42.7` | `394W-1206L-0D` | `24.6%` | `9.7 ms/move` |
| #9 | New Easy TD (v3) | 781.4 | `± 42.9` | `392W-1207L-1D` | `24.5%` | `9.7 ms/move` |

#### Direct Old-vs-New & Seed-Matched Cross-Tier Matchups (`9,400` Games)

| Matchup | Record | Row Win % (95% CI) | BT Expected | Residual | Avg Turns | Speed (ms/move) |
|---|---|---:|---:|---:|---:|---|
| **Old Easy vs New Easy** | `200W-200L-0D` | **`50.0% (±4.9%)`** | `50.3%` | `-0.3%` | `57.3t` | `8.7 vs 8.7` |
| **Old Medium vs New Medium** | `200W-200L-0D` | **`50.0% (±4.9%)`** | `51.2%` | `-1.2%` | `51.2t` | `3.9 vs 3.9` |
| **Old Hard vs New Hard** (`2,000g`) | `967W-1031L-2D` | **`48.4% (±2.2%)`** *(New `51.6%`)* | `48.0%` | `+0.4%` | `40.0t` | `78.9 vs 78.9` |
| Old Easy vs Old Medium | `96W-304L-0D` | `24.0% (±4.2%)` | `27.7%` | `-3.7%` | `52.5t` | `10.7 vs 11.1` |
| New Easy vs New Medium | `111W-289L-0D` | `27.8% (±4.4%)` | `28.4%` | `-0.6%` | `53.9t` | `11.0 vs 11.2` |
| Old Easy vs Heuristic | `95W-305L-0D` | `23.8% (±4.2%)` | `18.9%` | `+4.9%` | `43.8t` | `10.6 vs 41.5` |
| New Easy vs Heuristic | `81W-318L-1D` | `20.4% (±3.9%)` | `18.7%` | `+1.7%` | `43.2t` | `10.2 vs 36.7` |
| Old Medium vs Heuristic | `152W-248L-0D` | `38.0% (±4.8%)` | `37.7%` | `+0.3%` | `43.6t` | `10.3 vs 36.0` |
| New Medium vs Heuristic | `148W-252L-0D` | `37.0% (±4.7%)` | `36.7%` | `+0.3%` | `43.8t` | `10.4 vs 33.7` |
| Old Hard vs Heuristic | `352W-48L-0D` | `88.0% (±3.2%)` | `93.5%` | `-5.5%` | `39.5t` | `93.4 vs 33.7` |
| New Hard vs Heuristic | `369W-31L-0D` | `92.3% (±2.6%)` | `94.0%` | `-1.7%` | `37.9t` | `85.4 vs 30.2` |
| Old Hard vs Old Medium | `395W-5L-0D` | `98.8% (±1.1%)` | `95.9%` | `+2.8%` | `35.4t` | `88.2 vs 9.4` |
| New Hard vs New Medium | `394W-6L-0D` | `98.5% (±1.2%)` | `96.4%` | `+2.1%` | `34.4t` | `84.4 vs 9.0` |
| Old Hard vs Old Easy | `397W-3L-0D` | `99.3% (±0.8%)` | `98.4%` | `+0.8%` | `35.5t` | `86.3 vs 8.8` |
| New Hard vs New Easy | `400W-0L-0D` | `100.0% (±0.0%)` | `98.5%` | `+1.5%` | `34.5t` | `83.3 vs 8.8` |
| Old Hard vs Old Full (`600g`) | `237W-363L-0D` | `39.5% (±3.9%)` | `40.0%` | `-0.5%` | `39.6t` | `84.9 vs 310.8` |
| New Hard vs Old Full (`600g`) | `255W-345L-0D` | `42.5% (±4.0%)` | `42.0%` | `+0.5%` | `40.0t` | `84.8 vs 308.5` |
| Old Hard vs New Full (`300g`) | `96W-204L-0D` | `32.0% (±5.3%)` | `31.3%` | `+0.7%` | `39.9t` | `83.1 vs 1595.4` |
| New Hard vs New Full (`300g`) | `97W-203L-0D` | `32.3% (±5.3%)` | `33.0%` | `-0.7%` | `39.6t` | `48.4 vs 935.6` |

---

## 3. Detailed Phase-by-Phase Benchmark Data

### Phase 1: Baseline 5-Tier `1v1` Round-Robin (`6,000` Games)
* **Date:** `2026-12-07 13:00:33` | **Seeds:** `202611` & `502611` | **Games/Pair:** `600`

| Matchup | Record (W-L-D) | Row Win % (95% CI) | Avg Turns |
|---|---|---:|---:|
| Heuristic vs Easy TD AI | `456W-143L-1D` | `76.1% (±3.4%)` | `43.6t` |
| Heuristic vs Medium TD AI | `371W-229L-0D` | `61.8% (±3.9%)` | `43.6t` |
| Heuristic vs Hard TD AI | `46W-554L-0D` | `7.7% (±2.1%)` | `39.0t` |
| Heuristic vs Full TD AI | `30W-570L-0D` | `5.0% (±1.7%)` | `36.7t` |
| Easy TD AI vs Medium TD AI | `152W-448L-0D` | `25.3% (±3.5%)` | `53.6t` |
| Easy TD AI vs Hard TD AI | `0W-600L-0D` | `0.0% (±0.0%)` | `35.3t` |
| Easy TD AI vs Full TD AI | `2W-598L-0D` | `0.3% (±0.5%)` | `32.4t` |
| Medium TD AI vs Hard TD AI | `6W-594L-0D` | `1.0% (±0.8%)` | `35.5t` |
| Medium TD AI vs Full TD AI | `3W-597L-0D` | `0.5% (±0.6%)` | `32.9t` |
| Hard TD AI vs Full TD AI | `240W-359L-1D` | `40.1% (±3.9%)` | `39.1t` |

Phase 1 standalone Elo (`td_hard = 1500`): `Full TD AI 1570.0 (±26.6)` | `Hard TD AI 1500.0` | `Heuristic 974.4 (±39.9)` | `Medium TD AI 888.1 (±41.1)` | `Easy TD AI 726.6 (±43.5)`.

---

### Phase 2: `Old Hard` vs `Old Full` vs `Full v2` (`3,000` Games)
* **Date:** `2026-12-07 13:05:10` | **Mode:** `round-robin` (`1v1`) | **Seed:** `302611` | **Workers:** `28` | **Games/Pair:** `1,000`

| Matchup | Record | Row Win % | Avg Turns | Speed (ms/move) | Wall Time |
|---|---|---:|---:|---|---|
| Old Hard vs Old Full | `393W-607L-0D` | `39.3% (±3.0%)` | `39.0t` | `88.1 vs 329.8` | `921.7s` |
| Old Hard vs Full v2 | `325W-675L-0D` | `32.5% (±2.9%)` | `39.4t` | `87.0 vs 582.1` | `1494.3s` |
| Old Full vs Full v2 | `455W-545L-0D` | `45.5% (±3.1%)` | `39.7t` | `304.8 vs 544.1` | `1936.0s` |

* **Phase 2 Standalone Elo:** `Full v2 = 1619.8 (±18.4)` | `Old Full = 1582.1 (±18.1)` | `Old Hard = 1500.0`.
* **Victory Methods (3,000 games):** Achievements `2,557` (`85.2%`), Score Age 12+ `133` (`4.4%`), Globalization `92` (`3.1%`), Bioengineering `89` (`3.0%`), Self Service `43` (`1.4%`), Astrogeology `25` (`0.8%`), Empiricism `19` (`0.6%`), Collaboration `19` (`0.6%`), Elimination `14` (`0.5%`), A.I. `9` (`0.3%`).

---

### Widened-Beam Ablations (`1v1` vs `Full v2`, `1,740` Games)
* **Logged:** `2026-12-08 02:45:00`

| Ablation Arm | Games | Record | Win % vs `Full v2` | Speed (ms/move, Arm vs v2) |
|---|---:|---|---:|---|
| Naive Wide Probe (`Beam8, Meld6, Draw3, OppStep2Beam4, OppMeld3/2, OppW2`) | 28 | `13W-15L-0D` | `46.4% ± 18.5%` | `2159.5 vs 702.9` |
| Arm A (`Own Beam8 + Meld6` only) | 200 | `88W-112L-0D` | `44.0% ± 6.9%` | `880.4 vs 582.4` |
| Arm B (`Chance Widening`: `drawSamples=8, dogmaSamples=4, a2DrawExpand=2, a2DrawSamples=3`) | 200 | `105W-95L-0D` | `52.5% ± 6.9%` | `621.3 vs 547.6` |
| Arm C (`Opp Step2 Beam 4` only) | 200 | `97W-103L-0D` | `48.5% ± 6.9%` | `802.3 vs 504.7` |
| Arm D (`Opp Reply Worlds 3` only) | 200 | `106W-94L-0D` | `53.0% ± 6.9%` | `331.3 vs 217.5` |
| Combined Wide Probe (`Beam8, Meld6, Draw2, OppStep2Beam3, OppW3`) | 112 | `47W-65L-0D` | `42.0% ± 9.1%` | `2064.0 vs 652.9` |
| Sweet-Spot Check 1 (`Beam4, Meld5, Draw3, drawSamples=10, dogmaSamples=5, OppW4`) | 200 | `97W-103L-0D` | `48.5% ± 6.9%` | `1402.8 vs 600.4` |
| Sweet-Spot Check 2 (`Beam5, Meld5, Draw2, drawSamples=8, dogmaSamples=4, OppW3`) | 200 | `100W-100L-0D` | `50.0% ± 6.9%` | `1218.1 vs 613.9` |
| Sweet-Spot Check 3 (`Beam6, Meld5, Draw2, drawSamples=8, dogmaSamples=4, OppW3`) | 200 | `97W-103L-0D` | `48.5% ± 6.9%` | `1014.2 vs 460.9` |
| **WINNER -> `Full v3`** (`Beam5, Meld5, Draw3, drawSamples=10, dogmaSamples=5, OppW4`) | **200** | **`111W-89L-0D`** | **`55.5% ± 6.9%`** | `1594.6 vs 553.2` |

> **Key Insight:** Widening hard min/max beams aggressively (`Beam8`, `OppStep2Beam4`) amplified leaf evaluation noise ("optimizer's curse") and *reduced* win rate, whereas widening stochastic expectation sampling (`drawSamples=10`, `dogmaSamples=5`, `action2DrawSamples=3`, `action2DrawExpandCount=3`, `oppReplySamples=4`) paired with a disciplined `Beam5` filter yielded a `+5.5` percentage point gain over `Full v2`.

---

### Phase 3: `Old Hard` vs `Old Full` vs `Full v2` vs `Full v3` (`3,600` Games)
* **Date:** `2026-12-07 16:14:21` | **Mode:** `round-robin` (`1v1`) | **Seed:** `402611` | **Workers:** `28` | **Games/Pair:** `600`

| Matchup | Record | Row Win % | Avg Turns | Speed (ms/move) | Wall Time |
|---|---|---:|---:|---|---|
| Old Hard vs Old Full | `226W-374L-0D` | `37.7% (±3.9%)` | `38.7t` | `28.2 vs 103.7` | `181.4s` |
| Old Hard vs Full v2 | `239W-361L-0D` | `39.8% (±3.9%)` | `39.7t` | `28.9 vs 198.8` | `320.0s` |
| Old Hard vs Full v3 | `190W-410L-0D` | `31.7% (±3.7%)` | `39.4t` | `67.8 vs 1384.2` | `2025.7s` |
| Old Full vs Full v2 | `297W-303L-0D` | `49.5% (±4.0%)` | `39.9t` | `294.0 vs 534.7` | `1169.2s` |
| Old Full vs Full v3 | `250W-349L-1D` | `41.8% (±3.9%)` | `39.6t` | `276.9 vs 1540.4` | `2528.8s` |
| Full v2 vs Full v3 | `278W-321L-1D` | `46.4% (±4.0%)` | `40.8t` | `509.6 vs 1535.1` | `2912.4s` |

* **Phase 3 Standalone Elo:** `Full v3 = 1626.9 (±20.5)` (`1080W-718L-2D`, `60.1%`) | `Full v2 = 1585.7 (±20.2)` (`942W-857L-1D`, `52.4%`) | `Old Full = 1579.5 (±20.2)` (`921W-878L-1D`, `51.2%`) | `Old Hard = 1500.0` (`655W-1145L-0D`, `36.4%`).
* **Victory Methods (3,600 games):** Achievements `3,062` (`85.1%`), Score Age 12+ `190` (`5.3%`), Bioengineering `113` (`3.1%`), Globalization `109` (`3.0%`), Self Service `34` (`0.9%`), Collaboration `30` (`0.8%`), Astrogeology `23` (`0.6%`), Empiricism `20` (`0.6%`), Elimination `13` (`0.4%`), A.I. `5` (`0.1%`), Turn Cap Draw `1` (`0.0%`).

---

### Multiplayer (`2v2` & `1v1v1`) & Single-Thread Latency Checks

| Variant / Test | Matchup | Scoreline | Challenging Win % (95% CI) | Parity | Avg Turns | Speed (ms/move) |
|---|---|---|---:|---:|---:|---|
| **`2v2` Team Check** (`seed=602611`, 100g) | `Full v3` vs `Old Full` | `59W-41L-0D` | **`59.0% (±9.6%)`** | `50.0%` | `36.5t` | `2587.2 vs 526.6` |
| **`1v1v1` Pre-Max^n** (`seed=702611`, 120g) | `1× Full v3` vs `2× Old Full` | `37-37-46-0D` | `30.8% (±8.3%)` | `33.3%` | `39.4t` | `2167.2 vs 439.9` |
| **`1v1v1` With Max^n (`Full v3`)** (`seed=802611`, 200g) | **`1× Full v3 (Max^n)` vs `2× Old Full`** | **`82-63-54-1D`** | **`41.3% (±6.8%)`** | **`33.3%`** | `38.7t` | `2322.7 vs 447.8` |
| **`1v1v1` With Max^n (`Hard TD`)** (`seed=960200`, 200g) | `1× New Hard (Max^n)` vs `2× Old Hard` | `67-71-62-0D` | **`33.5% (±6.5%)`** | `33.3%` | `39.0t` | `74.2 vs 71.8` |
| **Single-Thread `1v1`** (`seed=80808`, 4g, 1 worker) | `Full v3` vs `Old Full` | `2W-2L-0D` | `50.0% (±49.0%)` | `50.0%` | `40.0t` | **`239.4 vs 57.9`** |

*(Note: 28-worker per-move times are inflated by CPU contention across 28 concurrent Node worker threads on a 32-thread host; single-worker `Full v3` latency is **`239.4 ms/move`** vs `57.9 ms/move` for `Old Full`.)*

* **`1v1v1` Max^n Victory Breakdown (200 games):** Achievements `133` (`66.5%`), Score Age 12+ `44` (`22.0%`), Bioengineering `13` (`6.5%`), Globalization `5` (`2.5%`), Self Service `4` (`2.0%`), Collaboration `1` (`0.5%`).

---

## 4. Technical Explanation of All Changes (`Old Full f8ef817` -> `Full v3 + Max^n`)

All neural network weights (`src/data/tdWeights.1v1.json`, `tdWeights.1v1v1.json`, `tdWeights.2v2.json`), `heuristic`, and all `plannerOptions` profiles for `td_easy`, `td_medium`, and `td_hard` are **untouched**.
* **`td_easy` and `td_medium` (`enableOpponentReply: false`, `enableLookahead: false`, `action2BeamWidth: 0`):** Zero code paths in `tdPlanner.ts` changed for these tiers (`50.0%` exact `200W-200L` mirrors vs `f8ef817`).
* **`td_hard` (`enableOpponentReply: true`, `enableLookahead: true`, `action2BeamWidth: 2`, `oppReplySamples: 1`, `enableOppTwoAction: false`):** Unaffected by `td_full`-only `plannerOptions` widening, but picks up shared planner Bug Fix #2 (dynamic `oppActions` in `evaluateOpponentCounterTD`), Bug Fix #3 (`beamExpanded` filter), and `1v1v1` `Max^n`, resulting in a minor **`+12.4` pooled Elo** shift (`1512.4` vs `1500.0`) in `1v1` and unchanged parity (`33.5%` vs `33.3%`) in `1v1v1`.
* **`td_full`:** Picks up all three stages below:

### Stage A (`Full v2`): Three Strict Planner Bug Fixes ([`src/engine/tdPlanner.ts`](./src/engine/tdPlanner.ts))
1. **Multi-World Opponent Counter-Play (`evalMultiWorldReply`):**
   * *Before:* `evalTurnEndReply` disabled 2-action opponent lookahead on determinized world index `> 0` (`enableOppTwoAction && sampleIdx === 0`), and `draw`/`achieve`/`meld` branches probed only a single opponent hand sample.
   * *After:* `evalMultiWorldReply` evaluates full 2-action opponent counter-play across all `oppReplySamples` determinized worlds and averages the resulting win probability.
2. **Dynamic Remaining Opponent Actions (`evaluateOpponentCounterTD`):**
   * *Before:* `oppSim` hardcoded `actionsRemaining: 1` even when an opponent had 2 actions on its next turn (skipping legitimate 2-action counters when ending the AI's turn), and Step 2 unconditionally ran `actionsRemaining: 1` without verifying that Step 1 hadn't already ended the opponent's turn (allowing illegal extra actions).
   * *After:* `oppActions` reflects actual state rules (`simAfter.actionsRemaining` if still `opp`'s turn, `1` during opening single-action turns, `2` otherwise), checks `oppTurnContinues` before running Step 2, and separates completed turns (`bestCompleted`) from interrupted Step-1 fallbacks (`bestStep1Fallback`).
3. **Eliminate Unexpanded Action-1 Stale-Score Bias (`beamExpanded` filter):**
   * *Before:* Batch 2 updated scores only for the top `action2BeamWidth` Action-1 moves, then picked the final move from *all* `scored` candidates. An unexpanded Action-1 candidate retained its optimistic `is_viewer_turn = 1` Action-1 score and could wrongly beat beam-expanded moves after Action-2 realism.
   * *After:* Non-terminal moves with remaining AI actions must belong to `beamExpanded` to compete against expanded moves, while genuine turn-ending / game-ending moves (`achieve`, game-winning `dogma`, etc.) remain in `selectionPool`.

### Stage B (`Full v3`): Widened Expectation Sampling ([`src/engine/tdWeights.ts`](./src/engine/tdWeights.ts))
Exact `td_full.plannerOptions` diff from baseline commit `f8ef817`:

| Option | `Old Full` (`f8ef817`) / `Full v2` | `Full v3` (Current) | Purpose |
|---|---:|---:|---|
| `drawSamples` | `6` | **`10`** | More stratified unseen deck samples for Action-1 `draw` |
| `dogmaSamples` | `3` | **`5`** | More determinized hidden-hand/deck worlds for `dogma` |
| `action2BeamWidth` | `4` | **`5`** | Expand top 5 Action-1 candidates into Action-2 |
| `action2MeldLimit` | *(hardcoded `4`)* | **`5`** | Distinct melds considered at Action 2 |
| `action2DrawSamples` | *(hardcoded `2`)* | **`3`** | Stratified unseen draws evaluated for Action-2 `draw` |
| `action2DrawExpandCount` | *(median `1` only)* | **`3`** | Forward 3 stratified Action-1 draw outcomes into Action-2 beam |
| `oppReplySamples` | `2` *(1 world for 2-act via Bug #1)* | **`4`** | Determinized opponent-hand worlds evaluated per counter-play |
| `enableOppTwoAction` | `true` | `true` | Full 2-action opponent reply search |
| `oppStep2BeamWidth` | *(hardcoded `2`)* | `2` | Top Step-1 replies expanded into opponent Step 2 |
| `oppMaxMeldsStep1` / `Step2` | *(hardcoded `2` / `1`)* | `2` / `1` | Tight min/max opponent beam width to avoid noise overfitting |

### Stage C (`Max^n`): 3-Player `1v1v1` Non-Zero-Sum Opponent Counter-Play ([`src/engine/tdPlanner.ts`](./src/engine/tdPlanner.ts))
* *Problem:* In `1v1v1`, `evaluateOpponentCounterTD` (`opp1`) and `evaluateSingleActorStepTD` (`opp2`) minimized `P(aiId wins)`. With stronger 4-world 2-action search, the planner assumed every opponent would even sabotage its own win probability just to lower `aiId`'s, causing overly passive play (`30.8%` vs `Old Full`).
* *Fix:* For `variant === '1v1v1'`, switched both `opp1` (Step-1 selection, Step-1 beam sort, Step-2 completion) and the parallel `opp2` probe from `'min_ai'` to `'max_actor'` (**Max^n**) via `evaluateGameStateAiAndActorProb`, reading `[P(aiId), P(opp1), P(opp2)]` in a single AI-perspective `forwardTDFunnel` pass. Early cut triggers only on `pActor >= 0.999` (acting opponent wins), never when the opponent helps the third player win. `1v1` and `2v2` remain exact 2-team minimax (`min_ai` / `max_ai`).

---

## 5. How to Play Against & Benchmark the Old AI

### A. Benchmark Against Built-In Legacy Tiers (`td_hard`, `td_medium`, `td_easy`, `heuristic`)
`td_easy`, `td_medium`, and `heuristic` are behaviorally unchanged, and `td_hard` stays within ~`+12` Elo of `f8ef817`, so `npm run bench:ai` compares `td_full` cleanly against all tiers on the current tree:

```powershell
# 1v1 Head-to-head: Current Full TD (Full v3) vs Hard TD (Old Hard = 1500 Elo anchor)
npm run bench:ai -- --mode matchup --variant 1v1 --ai1 td_full --ai2 td_hard --games 200 --workers 14 --seed 202611

# Full 5-tier 1v1 Round-Robin
npm run bench:ai -- --mode round-robin --variant 1v1 --ais heuristic,td_easy,td_medium,td_hard,td_full --games 100 --workers 14

# Multiplayer 1v1v1 (1x Full v3 Max^n vs 2x Hard TD) and 2v2
npm run bench:ai -- --mode matchup --variant 1v1v1 --ai1 td_full --ai2 td_hard --games 120 --workers 14
npm run bench:ai -- --mode matchup --variant 2v2 --ai1 td_full --ai2 td_hard --games 100 --workers 14
```

### B. Head-to-Head CLI Benchmark vs `Old Full TD` (`f8ef817`)
The repository already includes [`scripts/duel-vs-git.ts`](./scripts/duel-vs-git.ts), which archives an older git commit cleanly into `.duel-old-worktree/` and runs paired seat-swapped matches between the working tree and `--old-ref`:

```powershell
# Quick 1v1 duel: Working-Tree Expert TD vs Old Hard TD @ commit f8ef817 (24 parallel workers)
npx tsx scripts/duel-vs-git.ts --old-ref f8ef817 --variant 1v1 --games 60 --new-backend td_expert --old-backend td_hard --workers 24

# 1v1v1 duel: 1x Working-Tree Expert TD vs 2x Old Hard TD @ commit f8ef817
npx tsx scripts/duel-vs-git.ts --old-ref f8ef817 --variant 1v1v1 --games 60 --new-backend td_expert --old-backend td_hard --workers 24

# 2v2 duel: Working-Tree Expert TD vs Old Hard TD @ commit f8ef817
npx tsx scripts/duel-vs-git.ts --old-ref f8ef817 --variant 2v2 --games 60 --new-backend td_expert --old-backend td_hard --workers 24
```

*(Note: `duel-vs-git.ts` spawns parallel worker threads via `--workers <N>` with persistent `.duel-old-worktree/` bridges for fast 100+ game duels.)*

### C. Play Interactively in the Browser Against `Old Full TD`
Since planner search settings live in code (`src/engine/tdPlanner.ts` + `src/engine/tdWeights.ts`), spin up a separate `git worktree` at `f8ef817` to play human games or test UI behavior directly against the pre-change AI:

```powershell
# Create a clean worktree at the pre-change baseline commit
git worktree add ../innovation-old-ai f8ef817
cd ../innovation-old-ai
npm install
npm run dev
```

* Play in browser against **Old Full TD (`f8ef817`)** at `http://localhost:3000`, or run the app from the main workspace for **Full v3 (`Max^n`)**.
* Remove the temporary worktree when finished:
  ```powershell
  cd "<path-to-main-repo>"
  git worktree remove ../innovation-old-ai
  ```

### D. Re-running Regression Tests & Build
```powershell
npm run lint
npx tsx --test src/engine/*.test.ts   # Includes planner bug-fix & 1v1v1 Max^n tests (136/136 passing)
npm run build
```
