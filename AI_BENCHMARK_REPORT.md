# Innovation 4th Edition — AI Elo & Benchmarking Report

**Baseline Commit (Old AI):** `f8ef817` (`v1.11.2: Horizontal inspector cards and inline icon punctuation`)  
**Current Working Tree AI:** `Full v3 + Max^n` (`td_full` planner bug fixes, widened expectation sampling, and `1v1v1` Max^n opponent counter-play; neural network weights in `src/data/tdWeights.*.json` are unchanged)  
**Raw Log Source:** [`ai-elo-benchmark.log`](./ai-elo-benchmark.log)

---

## 1. Executive Summary

Across **12,600 pooled 1v1 games** (Bradley-Terry Maximum Likelihood Estimation, anchored at **`Hard TD = 1500.0`**) plus **1,740 ablation games**, **100 `2v2` games**, **320 `1v1v1` games**, and single-thread latency checks:

* **All five shipped tiers order cleanly** from Easy (`730.1`) -> Medium (`891.6`) -> Heuristic (`977.9`) -> Hard (`1500.0`) -> Old Full (`1578.7`) -> Full v2 (`1603.4`) -> **Full v3 (`1632.8`)**.
* **`td_easy`, `td_medium`, `td_hard`, `heuristic`, and all bundled neural network weights were kept intact.** Only `td_full`'s lookahead/search planner ([`src/engine/tdPlanner.ts`](./src/engine/tdPlanner.ts)) and [`td_full` profile config](./src/engine/tdWeights.ts) changed.
* **Cumulative `1v1` improvement (`Old Full` -> `Full v3`):** `+54.1` pooled Elo (`1578.7 -> 1632.8`, **`58.3%`** direct win rate in Phase 3 over 600 games), and **`+132.8` Elo** above `Hard TD` (`68.3%` direct win rate).
* **`2v2` improvement:** `Full v3` defeated `Old Full TD` **`59W-41L-0D` (`59.0% ± 9.6%`)** over 100 games.
* **`1v1v1` (`Max^n` fix):** With paranoid `min-aiId` opponent modeling, `Full v3` scored only `30.8% ± 8.3%` (`37-37-46-0D`) vs two `Old Full TD` seats (`33.3%` parity). Switching `1v1v1` opponent counter-play to **Max^n** raised `Full v3` to **`41.3% ± 6.8%` (`82-63-54-1D`)** over 200 games (+8.0 percentage points over `33.3%` parity).
* **Single-thread move latency (`1v1`, 4-game check):** `239.4 ms/move` (`Full v3`) vs `57.9 ms/move` (`Old Full`).

---

## 2. Pooled `1v1` Bradley-Terry Elo Ratings (`12,600` Games)

Anchor: `Old Hard TD = 1500.0` (exact unregularized Bradley-Terry MLE across Phase 1 + Phase 2 + Phase 3 round-robins).

| Rank | AI Variant | Pooled Elo | 95% CI | Total Record (W-L-D) | Pooled Win % | Total Games |
|---:|---|---:|---:|---|---:|---:|
| #1 | **Full v3 (Fixes + Widened)** | **1632.8** | `± 18.1` | `1080W-718L-2D` | `60.1%` | 1,800 |
| #2 | Full v2 (3 Planner Bug Fixes) | 1603.4 | `± 13.2` | `2162W-1637L-1D` | `56.9%` | 3,800 |
| #3 | Old Full TD (`f8ef817`) | 1578.7 | `± 12.0` | `4107W-2091L-2D` | `66.3%` | 6,200 |
| #4 | Hard TD AI (`td_hard`, unchanged) | **1500.0** | *anchor* | `3361W-2838L-1D` | `54.2%` | 6,200 |
| #5 | Heuristic (`heuristic`, unchanged) | 977.9 | `± 38.7` | `903W-1496L-1D` | `37.6%` | 2,400 |
| #6 | Medium TD AI (`td_medium`, unchanged) | 891.6 | `± 40.0` | `686W-1714L-0D` | `28.6%` | 2,400 |
| #7 | Easy TD AI (`td_easy`, unchanged) | 730.1 | `± 42.4` | `297W-2102L-1D` | `12.4%` | 2,400 |

### Pooled Bradley-Terry Goodness-of-Fit Diagnostics (Observed vs Expected Row Win %)

| Pairing | Observed | Expected | Residual | Games |
|---|---:|---:|---:|---:|
| `heuristic` vs `td_easy` | `76.1%` | `80.6%` | `-4.6%` | 600 |
| `heuristic` vs `td_medium` | `61.8%` | `62.2%` | `-0.3%` | 600 |
| `heuristic` vs `old_hard` | `7.7%` | `4.7%` | `+2.9%` | 600 |
| `heuristic` vs `old_full` | `5.0%` | `3.1%` | `+1.9%` | 600 |
| `td_easy` vs `td_medium` | `25.3%` | `28.3%` | `-3.0%` | 600 |
| `td_easy` vs `old_hard` | `0.0%` | `1.2%` | `-1.2%` | 600 |
| `td_easy` vs `old_full` | `0.3%` | `0.8%` | `-0.4%` | 600 |
| `td_medium` vs `old_hard` | `1.0%` | `2.9%` | `-1.9%` | 600 |
| `td_medium` vs `old_full` | `0.5%` | `1.9%` | `-1.4%` | 600 |
| `old_hard` vs `old_full` | `39.1%` | `38.9%` | `+0.2%` | 2,200 |
| `old_hard` vs `full_v2` | `35.3%` | `35.6%` | `-0.3%` | 1,600 |
| `old_full` vs `full_v2` | `47.0%` | `46.5%` | `+0.5%` | 1,600 |
| `old_hard` vs `full_v3` | `31.7%` | `31.8%` | `-0.1%` | 600 |
| `old_full` vs `full_v3` | `41.8%` | `42.3%` | `-0.5%` | 600 |
| `full_v2` vs `full_v3` | `46.4%` | `45.8%` | `+0.6%` | 600 |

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
| **`1v1v1` With Max^n** (`seed=802611`, 200g) | **`1× Full v3 (Max^n)` vs `2× Old Full`** | **`82-63-54-1D`** | **`41.3% (±6.8%)`** | **`33.3%`** | `38.7t` | `2322.7 vs 447.8` |
| **Single-Thread `1v1`** (`seed=80808`, 4g, 1 worker) | `Full v3` vs `Old Full` | `2W-2L-0D` | `50.0% (±49.0%)` | `50.0%` | `40.0t` | **`239.4 vs 57.9`** |

*(Note: 28-worker per-move times are inflated by CPU contention across 28 concurrent Node worker threads on a 32-thread host; single-worker `Full v3` latency is **`239.4 ms/move`** vs `57.9 ms/move` for `Old Full`.)*

* **`1v1v1` Max^n Victory Breakdown (200 games):** Achievements `133` (`66.5%`), Score Age 12+ `44` (`22.0%`), Bioengineering `13` (`6.5%`), Globalization `5` (`2.5%`), Self Service `4` (`2.0%`), Collaboration `1` (`0.5%`).

---

## 4. Technical Explanation of All Changes (`Old Full f8ef817` -> `Full v3 + Max^n`)

All neural network weights (`src/data/tdWeights.1v1.json`, `tdWeights.1v1v1.json`, `tdWeights.2v2.json`), `heuristic`, `td_easy`, `td_medium`, and `td_hard` are **untouched**. Only `td_full`'s planner logic and parameters changed across three stages:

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
Because `td_hard`, `td_medium`, `td_easy`, and `heuristic` were deliberately unchanged, `npm run bench:ai` compares `td_full` against them immediately on the current tree:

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
# Quick 1v1 duel: Working-Tree Full v3 vs Old Full TD @ commit f8ef817
npx tsx scripts/duel-vs-git.ts --old-ref f8ef817 --variant 1v1 --games 40 --new-backend td_full --old-backend td_full

# 1v1v1 duel: 1x Working-Tree Full v3 (Max^n) vs 2x Old Full TD @ commit f8ef817
npx tsx scripts/duel-vs-git.ts --old-ref f8ef817 --variant 1v1v1 --games 60 --new-backend td_full --old-backend td_full

# 2v2 duel: Working-Tree Full v3 vs Old Full TD @ commit f8ef817
npx tsx scripts/duel-vs-git.ts --old-ref f8ef817 --variant 2v2 --games 40 --new-backend td_full --old-backend td_full
```

*(Note: `duel-vs-git.ts` runs games sequentially in a single loop with JSON IPC to `.duel-old-worktree/`, so keep `--games` modest or parallelize seed slices across multiple terminals if targeting 200+ games. Also, if changes are currently uncommitted, `--old-ref HEAD` resolves to `f8ef817`; once committed, pass `--old-ref f8ef817` explicitly.)*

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
