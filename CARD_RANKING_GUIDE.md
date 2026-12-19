# Counterfactual Card Strength Ranking Guide (`npm run rank:cards`)

This project includes a standalone self-play card-evaluation pipeline (`npm run rank:cards`) that measures the **causal strength** of every Innovation 4th Edition card using **Paired-Seed Counterfactual Swaps** and exports a self-contained interactive `.html` report completely separate from the game app.

---

## 1. Why Paired-Seed Counterfactual Swaps?

Naive self-play card statistics (such as *"win rate when melded"* or *"win rate when drawn"*) are heavily skewed by selection bias:
- Players meld situational cards mainly when those cards are already strong on the current board.
- Players draw Age 8–11 cards primarily when they are ahead in age tempo, and draw Age 1 cards late primarily when they are behind.

**Paired-Seed Counterfactual Swaps** eliminate this bias by holding the exact game state and future RNG constant while changing **only** which card of Age $k$ enters the focal player's hand:

1. **Phase 1 — Snapshot Collection**
   - **Age 1 Opening Setup (`--age1-source setup`):** Captures Turn-0 starting hands before the simultaneous setup meld. The swap pool consists of the focal seat's first starting card and the remaining untouched Age-1 deck (`standardAchievements`, opponents' hands, and the focal player's second card stay identical).
   - **Mid-Game Pre-Draw (`draw`):** Plays real self-play matches and captures snapshots immediately before a player executes a `draw` action for a target Age $k$. A deck-tracking guard prunes any card that ever left `decks[k]` (even if later returned), so swaps only touch unseen cards still in the supply deck.
   - **Exact Card Conservation:** Swapping Card $A$ and Card $B$ into slot `0` of the focal pool moves the displaced card into the single mirror slot where the opponent card sat, preserving the 115-card deck invariant with zero duplicates.
2. **Phase 2 — Paired Rollouts**
   - For each scheduled pair `(Card A, Card B)` on a snapshot, the runner clones the snapshot into **Branch A** and **Branch B** and plays both branches to completion using the **exact same `pairSeed` RNG stream**.
   - Pairs are balanced across all cards within the same Age (`scheduleBalancedPairsForAge`) so rare cards get the same sample count as common ones.

---

## 2. Common CLI Commands

### Default Full Run (Ages 1–11, `1v1`, `td_hard`, 40 pairs/card)
```powershell
npm run rank:cards
```
Writes `card-rankings-1v1-td_hard.html` in the workspace root.

### Fast Exploration / Smoke Run (Ages 1–3, `heuristic`, 12 pairs/card)
```powershell
npm run rank:cards -- --variant 1v1 --ai heuristic --ages 1-3 --pairs 12 --snapshots 20 --out card-rankings-smoke.html
```

### Greedy Hard TD (`--ai td_hard --temp 0`, Best Speed-vs-Noise Sweet Spot)
Keeps Hard TD's fast search depth while removing softmax jitter (`temperature: 0`, `achieveTemperature: 0`, `promptTemperature: 0`, `epsilon: 0`):
```powershell
npm run rank:cards -- --variant 1v1 --ai td_hard --temp 0 --ages 1-11 --pairs 120 --snapshots 100 --max-harvest-games 1200 --workers 24
```
Writes `card-rankings-1v1-td_hard-t0.html` (and `.ckpt.jsonl`) so it won't collide with standard `td_hard` runs.

### High-Precision `td_expert` Run with Fast Harvesting & JSON Export
Uses `td_hard` (or `heuristic`) to harvest mid-game snapshots quickly, then evaluates every paired counterfactual branch with `td_expert`:
```powershell
npm run rank:cards -- --variant 1v1 --ai td_expert --harvest-ai td_hard --ages 1-11 --pairs 50 --workers 12 --out card-rankings-expert.html --json-out card-rankings-expert.json
```

### Age-1 Opening Hand Tier List Only
```powershell
npm run rank:cards -- --ages 1 --age1-source setup --pairs 100 --snapshots 100 --ai td_expert --out age1-openings.html
```

### Multiplayer / Team Variants (`1v1v1` and `2v2`)
```powershell
npm run rank:cards -- --variant 1v1v1 --ai td_hard --ages 1-11 --pairs 40 --out card-rankings-3p.html
npm run rank:cards -- --variant 2v2 --ai td_hard --ages 1-11 --pairs 40 --out card-rankings-2v2.html
```

---

## 3. CLI Flags Reference

| Flag | Default | Description |
| :--- | :--- | :--- |
| `--variant <v>` | `1v1` | Game mode to simulate: `1v1`, `1v1v1`, or `2v2`. |
| `--ai <tier>` | `td_hard` | AI tier used to play out both counterfactual branches (`heuristic`, `td_very_easy`, `td_easy`, `td_medium`, `td_hard`, `td_expert`). |
| `--temp, --temperature <T>` | *(profile default)* | Override TD softmax temperature (`>= 0`). Setting `0` forces strictly greedy play (`temperature = achieveTemperature = promptTemperature = epsilon = 0`). |
| `--harvest-ai <tier>` | *(same as `--ai`)* | Optional faster AI tier for Phase 1 mid-game snapshot harvesting (for example, `--harvest-ai heuristic` or `td_hard` when `--ai` is `td_expert`). |
| `--harvest-temp <T>` | *(inherits `--temp` if same AI)* | Override TD softmax temperature for Phase 1 snapshot harvesting. |
| `--ages <spec>` | `1-11` | Comma-separated ages or ranges to evaluate (e.g., `1-11`, `1-5`, `1,3,10`, or `all`). |
| `--age1-source <mode>` | `setup` | How Age-1 snapshots are collected: `setup` (Turn-0 opening hands), `draw` (mid-game Age-1 draws), or `both` (50/50 split). |
| `--pairs <N>` | `40` | Target number of paired counterfactual trials per card. Total pairs per Age is `ceil(cardCount * pairs / 2)`, each running 2 rollouts (Branch A and Branch B). |
| `--snapshots <N>` | `max(40, --pairs)` | Target number of snapshots collected per Age before scheduling balanced pairs. |
| `--max-harvest-games <N>` | `max(300, --snapshots * 6)` | Hard cap on Phase 1 harvest matches (prevents hanging when late-game Ages like Age 10–11 occur rarely). |
| `--max-turns <N>` | `450` | Turn limit per rollout branch before recording a turn-cap tie. |
| `--weights <path>` | *(bundled weights)* | Optional path to a custom TD weights JSON bundle (`TDModelBundle`). |
| `--workers <W>` | `min(8, cpuCount - 1)` | Number of Node `worker_threads` used for parallel harvesting and rollouts (`1` runs in-process). |
| `--seed <N>` | `202612` | Deterministic base seed for snapshot creation, pair scheduling, and paired rollout RNG streams. |
| `--out <path>` | `card-rankings-<variant>-<ai>[-t<T>].html` | Output path for the standalone interactive HTML report (includes `-t<T>` when `--temp` is set). |
| `--json-out <path>` | *(off)* | Optional path to also save the raw `CardRankingReportData` JSON on disk. |
| `--checkpoint <path>` | `<out-base>.ckpt.jsonl` | Append-only JSONL checkpoint file saved continuously during Phase 1 and Phase 2. |
| `--resume [path]` | *(uses `--checkpoint`)* | Resume an interrupted or completed run from an existing checkpoint. Omitted run flags inherit from the checkpoint; higher `--pairs` tops up incrementally. |
| `--fresh` | *(off)* | Discard any existing checkpoint at `--checkpoint` and start fresh. |
| `--no-checkpoint` | *(off)* | Disable checkpoint writing completely. |
| `--save-html-every <sec>` | `60` | Refresh the live intermediate `.html` report every `N` seconds during Phase 2 (`0` disables intermediate writes). |
| `--help`, `-h` | — | Print CLI usage summary and exit. |

---

## 3.1. Checkpointing, Pausing & Resuming Long Runs

By default, every `npm run rank:cards` run writes an append-only JSONL checkpoint alongside the HTML report (`<out-base>.ckpt.jsonl`) and refreshes a live partial `.html` report every 60 seconds during Phase 2 so you can inspect results while the run is still executing.

- **Overwrite protection:** Starting a new run when the target `.ckpt.jsonl` already exists fails safely instead of wiping progress. Pass `--resume` to continue or `--fresh` to overwrite.
- **Graceful pause (`Ctrl+C`):** Pressing `Ctrl+C` once finishes the active worker batch, flushes all completed outcomes to the checkpoint, writes the current partial `.html` report, and prints the exact `--resume` command. (Press `Ctrl+C` a second time to force-exit immediately.)
- **Crash recovery:** If a machine crashes or power cuts mid-write, loading the checkpoint automatically ignores and repairs a truncated trailing JSONL line.
- **Live refresh & regenerating deleted `.html` files:** During Phase 2, the `.html` report updates automatically every 60 seconds (`--save-html-every <sec>`), so press `F5` in your browser anytime to see the latest numbers. If the `.html` file is ever deleted, run `npm run rank:cards -- --resume <file.ckpt.jsonl>` to regenerate it from the saved checkpoint (~1 second when already complete). Keep `.ckpt.jsonl` files as your raw data.

### Common Resume & Top-Up Commands
```powershell
# Resume an interrupted run (automatically inherits variant, AI, ages, seed, etc.)
npm run rank:cards -- --resume card-rankings-1v1-td_expert.ckpt.jsonl --workers 24

# Top up a completed run from 40 pairs/card to 80 pairs/card without re-running old pairs
npm run rank:cards -- --resume card-rankings-1v1-td_expert.ckpt.jsonl --pairs 80 --workers 24

# Discard an existing checkpoint and start clean
npm run rank:cards -- --fresh --out card-rankings-1v1-td_hard.html
```

### Merging `1v1`, `1v1v1`, and `2v2` into One HTML File
Whenever `--out` points to an existing `.html` report, `rank:cards` automatically preserves other variant tabs and merges the new variant into the same file (give each variant its **own** `--checkpoint` file):

```powershell
# Option A — Run sequentially into one shared HTML file
npm run rank:cards -- --resume card-rankings-1v1-td_hard-t0.ckpt.jsonl --out card-rankings.html
npm run rank:cards -- --variant 1v1v1 --ai td_hard --temp 0 --pairs 480 --snapshots 100 --max-harvest-games 1200 --workers 24 --checkpoint card-rankings-1v1v1-td_hard-t0.ckpt.jsonl --out card-rankings.html
npm run rank:cards -- --variant 2v2 --ai td_hard --temp 0 --pairs 480 --snapshots 100 --max-harvest-games 1200 --workers 24 --checkpoint card-rankings-2v2-td_hard-t0.ckpt.jsonl --out card-rankings.html

# Option B — Run each variant into its own file, then merge completed checkpoints (~1s each)
npm run rank:cards -- --resume card-rankings-1v1-td_hard-t0.ckpt.jsonl --out card-rankings.html
npm run rank:cards -- --resume card-rankings-1v1v1-td_hard-t0.ckpt.jsonl --out card-rankings.html
npm run rank:cards -- --resume card-rankings-2v2-td_hard-t0.ckpt.jsonl --out card-rankings.html
```

*(Do not run two `rank:cards` processes concurrently targeting the exact same `--out` `.html` file; write to separate files and merge afterwards with Option B.)*

*(Changing `--workers`, `--out`, `--json-out`, `--save-html-every`, `--max-turns`, or increasing `--pairs` is allowed on `--resume`. Changing `--variant`, `--ai`, `--harvest-ai`, `--ages`, `--age1-source`, `--seed`, TD weights, or lowering `--pairs` is rejected to protect data integrity.)*

---

## 4. Metrics Explained

| Metric | Meaning |
| :--- | :--- |
| **Causal $\Delta\text{WR}$ ($\pm 95\%$ CI)** | Mean paired win-score difference $\text{score}(\text{Card}) - \text{score}(\text{Opponent Card}) \in [-1, +1]$ **on receiving this card into your hand** (via opening deal in Age 1 setup, or deck draw in Ages 2–11) — **whether or not the AI melds or activates it** — compared against another random same-Age card in the exact same board state, with $1.96 \times \text{SE}$ confidence interval. Highlighted green when lower CI $> 0$ and rose when upper CI $< 0$. |
| **$z$-Score** | Standardized effect size ($\text{Causal }\Delta\text{WR} / \text{SE}$). |
| **Within-Age Elo** | Regularized Bradley-Terry rating fitted independently within each Age from paired outcomes (with a small symmetric prior of `0.5` against a dummy `1.0` reference), centered at **`1500.0`** per Age. |
| **Flips (`+W / -L / =T`)** | Count of paired trials where replacing the rival card flipped a loss into a win (`+W`), flipped a win into a loss (`-L`), or produced identical branch outcomes (`=T`). |
| **Raw Branch WR** | Unpaired win rate across all branches in which this card was swapped in. |
| **Meld %** | Fraction of branches where the focal player melded the swapped-in card onto their board. |
| **Avg Dogmas** | Mean number of times the focal player activated Dogma on the swapped-in card per branch. |
| **Head-to-Head Flips** | Exact within-Age win/loss/tie flip breakdown against each rival card paired in the same snapshots. |

---

## 5. Interactive Standalone HTML Report

The generated `.html` file has zero external dependencies (no Vite server, React runtime, or network calls) and opens directly via `file://` in any modern desktop or mobile browser.

- **Clean Card-First Header (All Drawers Closed by Default):**
  - Equal-width **Variant Tabs:** **`1v1`** | **`1v1v1`** | **`2v2`** (loaded indicator dots; empty tabs show the exact command to generate & merge that variant into the same `.html` file).
  - Equal-width **Info Drawers** (closed by default so only cards and controls show on load): **`Guide & Method`** (detailed methodology, feature descriptions, and metric/$\Delta\text{WR}$ interpretation), **`Run Info`** (evergreen settings — no dates, training time, or elapsed timers — plus **`Download JSON`**), and **`Warnings`** (shows a count when warnings exist).
- **Equal-Width Controls & Three Views:**
  - **`By Age`** — Collapsible per-Age sections showing snapshot counts, decisive flip rate, average snapshot turn, and ranked tables.
  - **`Global`** — All evaluated cards in one sortable leaderboard.
  - **`Card Grid`** — Full color-coded Innovation 4E card tiles ranked with causal $\Delta\text{WR}$ chips.
- **Filtering & Sorting:** Equal-width Age pills (`All`, `1`–`11`), equal-width shape-only Color pills (`All` + the 5 colored Innovation shapes with hover `title`/`aria-label` tooltips), and free-text search (matches card name, card ID, icons, and ability text), plus sortable metric columns.
- **Card Inspection (Mouse-Over, Click, & Tap):**
  - **Desktop Hover (`pointerType === 'mouse'`):** Moving the pointer over any row, tile, or card button displays a floating Innovation 4E card popover (with icons, `DEMAND` tags, formatted `[age]` / `{{icon}}` text, and key causal stats).
  - **Click / Tap:** Opens a pinned **Card Inspector** modal with the full card mockup, diverging 95% CI bar, all causal KPIs, and **Biggest Causal Flips Won / Lost** plus the full within-Age head-to-head list—where clicking or tapping any opponent card jumps directly to inspecting that opponent.

---

## 6. Practical Tips & Caveats

- **Choosing `--pairs` vs. Runtime:** Each `--pairs N` runs `N` rollouts *per card* (e.g., `40` pairs/card across all `115` base cards is `~2,300` pairs = `4,600` rollouts). A 95% CI scales as $1/\sqrt{N}$: quadrupling `--pairs` from `40` to `160` halves the confidence interval width. Increase `--workers` to match your CPU cores for near-linear speedup.
- **Greedy Hard TD (`--ai td_hard --temp 0`) vs. Expert TD:** Running `td_hard --temp 0` captures the zero-softmax-jitter variance reduction of `td_expert` at `td_hard`'s ~4×–8× faster speed, letting you run many more pairs/card for tighter 95% CIs. You can also pass `--harvest-temp 0.14` to keep mild board diversity during Phase 1 harvesting while keeping Phase 2 counterfactual rollouts strictly greedy (`temp=0`). `td_expert` still adds wider Action-2 combo beam search (`5` vs `2` + draw-expand) and 2-action opponent counterplay (`4` worlds vs `1`), which mainly affects complex multi-action combo cards and defensive traps.
- **Rare Late-Game Ages (Ages 9–11):** Because fast `1v1` matches often end on achievements before players draw from Age 10 or 11, Phase 1 may hit `--max-harvest-games` before reaching `--snapshots` for Age 10/11 (a warning banner is added to the report and pairs reuse available snapshots). Raise `--max-harvest-games` (e.g., `--max-harvest-games 1200`) if you need broader snapshot diversity in Ages 10–11.
- **Variant-Specific & Policy-Specific Results:** Card rankings depend on both the game mode (`2v2` boosts sharing cards; `1v1` boosts demands) and the `--ai` tier used during rollouts. Compare `td_hard` / `td_expert` against `heuristic` when checking whether a card's strength comes from strong bot play or opponent misplays.

---

## 7. Related Source Files

- [src/engine/cardCounterfactual.ts](src/engine/cardCounterfactual.ts) — Snapshot creation/harvesting, exact symmetric swap builder, paired rollout runner, balanced scheduler, and Bradley-Terry / CI aggregator.
- [src/engine/cardCounterfactual.test.ts](src/engine/cardCounterfactual.test.ts) — Unit tests for swap conservation, setup prompt syncing, draw harvesting, determinism, Elo centering, and HTML generation.
- [scripts/rank-cards.ts](scripts/rank-cards.ts) — CLI entrypoint and multi-worker orchestrator.
- [scripts/rank-cards-worker.ts](scripts/rank-cards-worker.ts) — Worker-thread handler for parallel snapshot harvesting and paired rollouts.
- [scripts/lib/cardRankingCheckpoint.ts](scripts/lib/cardRankingCheckpoint.ts) — Append-only JSONL checkpointing, truncated-line recovery, compatibility checks, and crash-safe atomic HTML writes.
- [scripts/lib/cardRankingHtml.ts](scripts/lib/cardRankingHtml.ts) — Self-contained interactive HTML/CSS/SVG report renderer.
