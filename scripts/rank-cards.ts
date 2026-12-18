import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BASE_CARD_DATABASE } from '../src/data/cards/catalog';
import {
  aggregateCounterfactualStats,
  createSetupSnapshot,
  harvestDrawSnapshotsFromMatch,
  runPairedCounterfactualRollout,
  scheduleBalancedPairsForAge,
  type Age1SourceMode,
  type CounterfactualSnapshot,
  type PairedSwapOutcome,
  type PairedSwapTask,
} from '../src/engine/cardCounterfactual';
import { ALL_AGES } from '../src/engine/constants';
import { getTDInputSize } from '../src/engine/tdFeatures';
import {
  createForwardWorkspace,
  hydrateTDModel,
  serializeTDModel,
  validateTDModelBundle,
  type TDVariantWeights,
} from '../src/engine/tdNetwork';
import {
  getActiveTDModel,
  hasTrainedTDWeights,
  isTDBackend,
  type CanonicalAIBackend,
} from '../src/engine/tdWeights';
import type { Age, GameVariant } from '../src/engine/types';
import { renderCardRankingHtml } from './lib/cardRankingHtml';
import { parseFiniteFloat, parsePositiveInt } from './lib/cliUtils';
import { ScriptWorkerPool } from './lib/workerPool';
import type {
  RankCardsWorkerResponse,
  RankCardsWorkerTask,
} from './rank-cards-worker';

function parseAIToken(raw: string): CanonicalAIBackend {
  const norm = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  switch (norm) {
    case 'heuristic':
    case 'heur':
    case 'h':
      return 'heuristic';
    case 'td_very_easy':
    case 'very_easy':
    case 'very_easy_td':
    case 'veasy':
      return 'td_very_easy';
    case 'td_easy':
    case 'easy':
    case 'easy_td':
      return 'td_easy';
    case 'td_medium':
    case 'medium':
    case 'med':
    case 'medium_td':
      return 'td_medium';
    case 'td_hard':
    case 'hard':
    case 'hard_td':
      return 'td_hard';
    case 'td_expert':
    case 'expert':
    case 'expert_td':
    case 'td_full':
    case 'full':
    case 'full_td':
    case 'td':
      return 'td_expert';
    default:
      throw new Error(
        `Unknown AI tier "${raw}". Valid options: heuristic, td_very_easy, td_easy, td_medium, td_hard, td_expert`
      );
  }
}

function parseAgesSpec(raw: string | undefined): Age[] {
  if (!raw || raw.trim().toLowerCase() === 'all') {
    return [...ALL_AGES];
  }
  const set = new Set<Age>();
  const parts = raw.split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) {
    throw new Error(`Invalid --ages "${raw}".`);
  }
  for (const part of parts) {
    const rangeMatch = /^(\d+)\s*-\s*(\d+)$/.exec(part);
    if (rangeMatch) {
      const start = Number(rangeMatch[1]);
      const end = Number(rangeMatch[2]);
      if (start < 1 || end > 11 || start > end) {
        throw new Error(`Invalid age range "${part}" in --ages (valid: 1..11).`);
      }
      for (let a = start; a <= end; a++) {
        set.add(a as Age);
      }
    } else {
      const n = Number(part);
      if (!Number.isInteger(n) || n < 1 || n > 11) {
        throw new Error(`Invalid age "${part}" in --ages (valid: 1..11).`);
      }
      set.add(n as Age);
    }
  }
  return ALL_AGES.filter((a) => set.has(a));
}

function printHelp() {
  console.log(`
Innovation 4E — Counterfactual Card Strength Ranker (Pure Method 3)

Usage:
  npm run rank:cards -- [options]

Options:
  --variant <v>             1v1 | 1v1v1 | 2v2 (default: 1v1)
  --ai <tier>               Rollout AI tier (default: td_hard)
                            heuristic | td_very_easy | td_easy | td_medium | td_hard | td_expert
  --harvest-ai <tier>       Optional faster AI for harvesting mid-game draw snapshots (defaults to --ai)
  --ages <spec>             Ages to evaluate: e.g. "1-11", "1-5", "1,3,10" (default: 1-11)
  --age1-source <mode>      setup | draw | both (default: setup)
  --pairs <N>               Target paired counterfactual trials per card (default: 40)
  --snapshots <N>           Target snapshots per Age (default: max(40, --pairs))
  --max-harvest-games <N>   Hard cap on harvest games for rare late Ages (default: max(300, --snapshots * 6))
  --max-turns <N>           Turn cap per rollout (default: 450)
  --weights <path>          Optional custom TD weights JSON bundle
  --workers <W>             Worker threads (default: min(8, cpuCount - 1))
  --seed <N>                Deterministic base seed (default: 202612)
  --out <path>              Output HTML file (default: card-rankings-<variant>-<ai>.html)
  --json-out <path>         Optional raw JSON report output path
  --help, -h                Show this help
`.trim());
}

function parseCliArgs(argv: string[]) {
  const getVal = (flag: string): string | undefined => {
    const idx = argv.indexOf(flag);
    return idx !== -1 && idx + 1 < argv.length ? argv[idx + 1] : undefined;
  };
  const hasFlag = (flag: string) => argv.includes(flag);

  if (hasFlag('--help') || hasFlag('-h')) {
    printHelp();
    process.exit(0);
  }

  const variantRaw = (getVal('--variant') ?? '1v1').toLowerCase();
  if (variantRaw !== '1v1' && variantRaw !== '1v1v1' && variantRaw !== '2v2') {
    throw new Error(`Invalid --variant "${variantRaw}". Use 1v1, 1v1v1, or 2v2.`);
  }
  const variant = variantRaw as GameVariant;

  const aiBackend = parseAIToken(getVal('--ai') ?? 'td_hard');
  const harvestAIBackend = getVal('--harvest-ai')
    ? parseAIToken(getVal('--harvest-ai')!)
    : aiBackend;
  const ages = parseAgesSpec(getVal('--ages'));

  const age1SourceRaw = (getVal('--age1-source') ?? 'setup').toLowerCase();
  if (
    age1SourceRaw !== 'setup' &&
    age1SourceRaw !== 'draw' &&
    age1SourceRaw !== 'both'
  ) {
    throw new Error(
      `Invalid --age1-source "${age1SourceRaw}". Use setup, draw, or both.`
    );
  }
  const age1Source = age1SourceRaw as Age1SourceMode;

  const pairs = parsePositiveInt(getVal('--pairs'), 40, '--pairs');
  const snapshots = parsePositiveInt(
    getVal('--snapshots'),
    Math.max(40, pairs),
    '--snapshots'
  );
  const maxHarvestGames = parsePositiveInt(
    getVal('--max-harvest-games'),
    Math.max(300, snapshots * 6),
    '--max-harvest-games'
  );
  const maxTurns = parsePositiveInt(getVal('--max-turns'), 450, '--max-turns');
  const defaultWorkers = Math.min(8, Math.max(1, os.cpus().length - 1 || 1));
  const workers = parsePositiveInt(getVal('--workers'), defaultWorkers, '--workers');
  const seed = Math.floor(parseFiniteFloat(getVal('--seed'), 202612, '--seed')) || 1;
  const weightsPath = getVal('--weights');
  const outPath = path.resolve(
    getVal('--out') ?? `card-rankings-${variant}-${aiBackend}.html`
  );
  const jsonOutRaw = getVal('--json-out');
  const jsonOutPath = jsonOutRaw ? path.resolve(jsonOutRaw) : undefined;

  return {
    variant,
    aiBackend,
    harvestAIBackend,
    ages,
    age1Source,
    pairs,
    snapshots,
    maxHarvestGames,
    maxTurns,
    workers,
    seed,
    weightsPath,
    outPath,
    jsonOutPath,
  };
}

function loadWeightsForVariant(
  variant: GameVariant,
  weightsPath: string | undefined,
  needsTD: boolean
): TDVariantWeights | undefined {
  if (weightsPath) {
    const abs = path.resolve(weightsPath);
    if (!fs.existsSync(abs)) {
      throw new Error(`Weights file not found: ${abs}`);
    }
    const parsed = JSON.parse(fs.readFileSync(abs, 'utf-8'));
    const checked = validateTDModelBundle(parsed);
    if (!checked.valid || !checked.bundle) {
      throw new Error(`Invalid weights bundle at ${abs}: ${checked.error}`);
    }
    const vw = checked.bundle.variants[variant];
    if (!vw && needsTD) {
      throw new Error(`Weights bundle ${abs} does not contain variant "${variant}".`);
    }
    return vw;
  }

  if (!hasTrainedTDWeights(variant)) {
    if (needsTD) {
      console.warn(
        `[Warning] Trained TD weights not found for "${variant}"; TD seats will use untrained fallback weights.`
      );
    }
    return undefined;
  }
  return serializeTDModel(getActiveTDModel(variant));
}

function formatDurationMs(ms: number): string {
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const min = Math.floor(sec / 60);
  return `${min}m ${(sec % 60).toFixed(0)}s`;
}

function formatSignedPct(v: number): string {
  const pct = (v * 100).toFixed(1);
  return `${v >= 0 ? '+' : ''}${pct}%`;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const startTime = Date.now();

  const needsTD = isTDBackend(args.aiBackend) || isTDBackend(args.harvestAIBackend);
  const modelWeights = loadWeightsForVariant(args.variant, args.weightsPath, needsTD);
  const localModel = modelWeights ? hydrateTDModel(modelWeights) : undefined;

  const targetCardCount = BASE_CARD_DATABASE.filter((c) =>
    args.ages.includes(c.age)
  ).length;
  const approxTotalPairs = args.ages.reduce((sum, age) => {
    const cnt = BASE_CARD_DATABASE.filter((c) => c.age === age).length;
    return sum + Math.ceil((cnt * args.pairs) / 2);
  }, 0);

  console.log('=== Innovation 4E — Counterfactual Card Strength Ranker (Method 3) ===');
  console.log(
    `Variant: ${args.variant} | Rollout AI: ${args.aiBackend} | Harvest AI: ${args.harvestAIBackend}`
  );
  console.log(
    `Ages: [${args.ages.join(', ')}] (${targetCardCount} cards) | Age-1 Source: ${args.age1Source}`
  );
  console.log(
    `Pairs/Card: ${args.pairs} (~${approxTotalPairs} pairs / ${approxTotalPairs * 2} rollouts) | Snapshots/Age: ${args.snapshots} | Workers: ${args.workers} | Seed: ${args.seed}`
  );
  console.log(`Output HTML: ${args.outPath}`);
  console.log('');

  const pool =
    args.workers > 1
      ? new ScriptWorkerPool<RankCardsWorkerTask, RankCardsWorkerResponse>(
          new URL('./rank-cards-worker.ts', import.meta.url),
          args.workers
        )
      : null;

  try {
    const snapshotsByAge = new Map<Age, CounterfactualSnapshot[]>();
    for (const age of args.ages) {
      snapshotsByAge.set(age, []);
    }

    let nextSnapshotId = 1;
    const warnings: string[] = [];

    // Phase 1A: Age-1 Opening Setup Snapshots
    if (args.ages.includes(1) && args.age1Source !== 'draw') {
      const setupTarget =
        args.age1Source === 'both' ? Math.ceil(args.snapshots / 2) : args.snapshots;
      const age1List = snapshotsByAge.get(1)!;
      for (let i = 0; i < setupTarget; i++) {
        const snapSeed = ((args.seed + i * 104729 + 17) >>> 0) || 1;
        const snap = createSetupSnapshot({
          snapshotId: nextSnapshotId++,
          variant: args.variant,
          aiBackend: args.aiBackend,
          seed: snapSeed,
        });
        age1List.push(snap);
      }
      console.log(
        `[Phase 1] Generated ${age1List.length} Age-1 opening setup snapshots.`
      );
    }

    // Phase 1B: Mid-Game Draw Snapshots
    const drawTargetByAge = new Map<Age, number>();
    for (const age of args.ages) {
      if (age === 1) {
        if (args.age1Source === 'draw') {
          drawTargetByAge.set(1, args.snapshots);
        } else if (args.age1Source === 'both') {
          drawTargetByAge.set(1, Math.floor(args.snapshots / 2));
        }
      } else {
        drawTargetByAge.set(age, args.snapshots);
      }
    }

    const maxCapturesPerMatchByAge: Partial<Record<Age, number>> = {};
    for (const age of ALL_AGES) {
      maxCapturesPerMatchByAge[age] = age >= 9 ? 4 : 2;
    }

    let harvestGamesPlayed = 0;
    const inputSize = getTDInputSize(args.variant);
    const localFeatBuf = new Float32Array(inputSize);
    const localWs = createForwardWorkspace(
      args.variant === '1v1v1' ? 3 : 2,
      inputSize
    );

    const getRemainingDrawAges = (): Age[] => {
      const rem: Age[] = [];
      for (const [age, target] of drawTargetByAge.entries()) {
        const currentDrawCount = (snapshotsByAge.get(age) ?? []).filter(
          (s) => s.source === 'draw'
        ).length;
        if (currentDrawCount < target) {
          rem.push(age);
        }
      }
      return rem;
    };

    let remainingDrawAges = getRemainingDrawAges();
    if (remainingDrawAges.length > 0) {
      console.log(
        `[Phase 1] Harvesting mid-game pre-draw snapshots for Ages [${remainingDrawAges.join(', ')}] (max ${args.maxHarvestGames} games)...`
      );
    }

    while (
      remainingDrawAges.length > 0 &&
      harvestGamesPlayed < args.maxHarvestGames
    ) {
      const gamesRemainingBudget = args.maxHarvestGames - harvestGamesPlayed;
      const waveSize = Math.min(
        gamesRemainingBudget,
        Math.max(args.workers * 4, 8)
      );
      const waveSeeds = Array.from({ length: waveSize }, (_, idx) => {
        const gameIdx = harvestGamesPlayed + idx;
        return ((args.seed + 900001 + gameIdx * 2654435) >>> 0) || 1;
      });
      harvestGamesPlayed += waveSize;

      let waveSnapshots: CounterfactualSnapshot[] = [];
      if (pool) {
        const chunks: number[][] = Array.from(
          { length: Math.min(args.workers, waveSeeds.length) },
          () => []
        );
        waveSeeds.forEach((s, idx) => {
          chunks[idx % chunks.length].push(s);
        });
        const responses = await Promise.all(
          chunks.map((seeds, wIdx) =>
            pool.run(wIdx, {
              kind: 'harvest',
              variant: args.variant,
              aiBackend: args.harvestAIBackend,
              seeds,
              targetAges: remainingDrawAges,
              maxCapturesPerMatchByAge,
              maxTurns: args.maxTurns,
              modelWeights: isTDBackend(args.harvestAIBackend)
                ? modelWeights
                : undefined,
            })
          )
        );
        for (const r of responses) {
          if (r.kind === 'harvest') {
            for (const snap of r.snapshots) {
              waveSnapshots.push(snap);
            }
          }
        }
      } else {
        for (const seed of waveSeeds) {
          const captured = harvestDrawSnapshotsFromMatch({
            variant: args.variant,
            aiBackend: args.harvestAIBackend,
            seed,
            targetAges: remainingDrawAges,
            maxCapturesPerMatchByAge,
            maxTurns: args.maxTurns,
            modelOverride: isTDBackend(args.harvestAIBackend)
              ? localModel
              : undefined,
            featureBuf: localFeatBuf,
            workspace: localWs,
          });
          for (const snap of captured) {
            waveSnapshots.push(snap);
          }
        }
      }

      for (const snap of waveSnapshots) {
        const target = drawTargetByAge.get(snap.age);
        if (target === undefined) continue;
        const list = snapshotsByAge.get(snap.age)!;
        const curDrawCount = list.filter((s) => s.source === 'draw').length;
        if (curDrawCount < target) {
          snap.snapshotId = nextSnapshotId++;
          list.push(snap);
        }
      }

      remainingDrawAges = getRemainingDrawAges();
      const statusSummary = args.ages
        .map((a) => `A${a}:${snapshotsByAge.get(a)?.length ?? 0}`)
        .join(' ');
      console.log(
        `  Harvest wave (${harvestGamesPlayed}/${args.maxHarvestGames} games) -> ${statusSummary}`
      );
    }

    // Warn on shortfalls or missing ages
    const evaluableAges: Age[] = [];
    for (const age of args.ages) {
      const snaps = snapshotsByAge.get(age) ?? [];
      if (snaps.length === 0) {
        const msg = `Age ${age} had 0 draw snapshots within ${args.maxHarvestGames} harvest games and was skipped.`;
        warnings.push(msg);
        console.warn(`[Warning] ${msg}`);
      } else {
        if (snaps.length < args.snapshots) {
          const msg = `Age ${age} collected ${snaps.length}/${args.snapshots} snapshots (rare late-game age); counterfactual pairs reuse available snapshots.`;
          warnings.push(msg);
          console.warn(`[Warning] ${msg}`);
        }
        evaluableAges.push(age);
      }
    }

    if (evaluableAges.length === 0) {
      throw new Error(
        'No evaluable ages collected any snapshots. Try increasing --max-harvest-games or including Age 1.'
      );
    }

    // Phase 2: Schedule & Execute Paired Counterfactual Rollouts
    const snapshotById = new Map<number, CounterfactualSnapshot>();
    for (const age of evaluableAges) {
      for (const snap of snapshotsByAge.get(age) ?? []) {
        snapshotById.set(snap.snapshotId, snap);
      }
    }

    const allTasks: PairedSwapTask[] = [];
    let nextPairId = 1;
    for (const age of evaluableAges) {
      const snaps = snapshotsByAge.get(age) ?? [];
      const ageTasks = scheduleBalancedPairsForAge({
        age,
        snapshots: snaps,
        pairsPerCard: args.pairs,
        seed: ((args.seed + age * 4099) >>> 0) || 1,
        startingPairId: nextPairId,
      });
      nextPairId += ageTasks.length;
      for (const t of ageTasks) {
        allTasks.push(t);
      }
    }

    console.log('');
    console.log(
      `[Phase 2] Running ${allTasks.length} paired counterfactual trials (${allTasks.length * 2} self-play rollouts)...`
    );

    const outcomes: PairedSwapOutcome[] = [];
    const phase2Start = Date.now();

    if (pool) {
      // Group pairs by snapshotId and chunk into ~8 pairs per worker batch
      const pairsBySnapshot = new Map<number, PairedSwapTask[]>();
      for (const task of allTasks) {
        let list = pairsBySnapshot.get(task.snapshotId);
        if (!list) {
          list = [];
          pairsBySnapshot.set(task.snapshotId, list);
        }
        list.push(task);
      }

      const batches: Array<Array<{ snapshot: CounterfactualSnapshot; pairs: PairedSwapTask[] }>> =
        [];
      let currentBatch: Array<{ snapshot: CounterfactualSnapshot; pairs: PairedSwapTask[] }> =
        [];
      let currentBatchSize = 0;

      for (const [snapshotId, pairs] of pairsBySnapshot.entries()) {
        const snap = snapshotById.get(snapshotId)!;
        for (let i = 0; i < pairs.length; i += 8) {
          const slice = pairs.slice(i, i + 8);
          currentBatch.push({ snapshot: snap, pairs: slice });
          currentBatchSize += slice.length;
          if (currentBatchSize >= 8) {
            batches.push(currentBatch);
            currentBatch = [];
            currentBatchSize = 0;
          }
        }
      }
      if (currentBatch.length > 0) {
        batches.push(currentBatch);
      }

      let nextBatchIdx = 0;
      let completedPairs = 0;
      let lastLogPct = -1;

      const workerPromises = Array.from(
        { length: Math.min(args.workers, batches.length) },
        async (_, wIdx) => {
          while (nextBatchIdx < batches.length) {
            const batchIdx = nextBatchIdx++;
            const groups = batches[batchIdx];
            const resp = await pool.run(wIdx, {
              kind: 'rollout',
              variant: args.variant,
              aiBackend: args.aiBackend,
              maxTurns: args.maxTurns,
              modelWeights: isTDBackend(args.aiBackend) ? modelWeights : undefined,
              groups,
            });
            if (resp.kind === 'rollout') {
              for (const out of resp.outcomes) {
                outcomes.push(out);
              }
              completedPairs += resp.outcomes.length;
              const pct = Math.floor((completedPairs / allTasks.length) * 100);
              if (pct >= lastLogPct + 10 || completedPairs === allTasks.length) {
                lastLogPct = pct;
                const elapsed = Date.now() - phase2Start;
                const etaMs =
                  completedPairs > 0
                    ? (elapsed / completedPairs) * (allTasks.length - completedPairs)
                    : 0;
                console.log(
                  `  Progress: ${completedPairs}/${allTasks.length} pairs (${pct}%) · elapsed ${formatDurationMs(elapsed)} · ETA ${formatDurationMs(etaMs)}`
                );
              }
            }
          }
        }
      );
      await Promise.all(workerPromises);
    } else {
      let completedPairs = 0;
      let lastLogPct = -1;
      for (const task of allTasks) {
        const snap = snapshotById.get(task.snapshotId)!;
        outcomes.push(
          runPairedCounterfactualRollout(snap, task, {
            aiBackend: args.aiBackend,
            maxTurns: args.maxTurns,
            modelOverride: isTDBackend(args.aiBackend) ? localModel : undefined,
            featureBuf: localFeatBuf,
            workspace: localWs,
          })
        );
        completedPairs += 1;
        const pct = Math.floor((completedPairs / allTasks.length) * 100);
        if (pct >= lastLogPct + 10 || completedPairs === allTasks.length) {
          lastLogPct = pct;
          console.log(
            `  Progress: ${completedPairs}/${allTasks.length} pairs (${pct}%)`
          );
        }
      }
    }

    // Phase 3: Aggregate & Render HTML
    const elapsedMs = Date.now() - startTime;
    const report = aggregateCounterfactualStats({
      variant: args.variant,
      aiBackend: args.aiBackend,
      harvestAIBackend: args.harvestAIBackend,
      age1Source: args.age1Source,
      ages: evaluableAges,
      pairsPerCardTarget: args.pairs,
      snapshotsPerAgeTarget: args.snapshots,
      baseSeed: args.seed,
      harvestGamesPlayed,
      elapsedMs,
      warnings,
      snapshotsByAge,
      outcomes,
    });

    const html = renderCardRankingHtml(report);
    fs.mkdirSync(path.dirname(args.outPath), { recursive: true });
    fs.writeFileSync(args.outPath, html, 'utf-8');

    if (args.jsonOutPath) {
      fs.mkdirSync(path.dirname(args.jsonOutPath), { recursive: true });
      fs.writeFileSync(args.jsonOutPath, JSON.stringify(report, null, 2), 'utf-8');
    }

    console.log('');
    console.log('=== Summary by Age (Top 3 & Bottom 3 by Causal dWR) ===');
    for (const summary of report.ageSummaries) {
      console.log(
        `\nAge ${summary.age} (${summary.ageName}) — ${summary.snapshotCount} snapshots, ${summary.totalPairs} pairs, ${(summary.decisiveRate * 100).toFixed(1)}% decisive:`
      );
      const top = summary.cards.slice(0, 3);
      for (const c of top) {
        console.log(
          `  #${String(c.ageRank).padStart(2)} ${c.def.name.padEnd(22)} dWR ${formatSignedPct(c.causalDeltaWR).padStart(7)} ± ${(c.ci95 * 100).toFixed(1)}% | Elo ${c.btElo.toFixed(0)} | +${c.decisiveWins}/-${c.decisiveLosses}`
        );
      }
      if (summary.cards.length > 6) {
        console.log('  ...');
      }
      const bottomStart = Math.max(3, summary.cards.length - 3);
      const bottom = summary.cards.slice(bottomStart);
      for (const c of bottom) {
        console.log(
          `  #${String(c.ageRank).padStart(2)} ${c.def.name.padEnd(22)} dWR ${formatSignedPct(c.causalDeltaWR).padStart(7)} ± ${(c.ci95 * 100).toFixed(1)}% | Elo ${c.btElo.toFixed(0)} | +${c.decisiveWins}/-${c.decisiveLosses}`
        );
      }
    }

    console.log('');
    console.log(
      `Done in ${formatDurationMs(elapsedMs)}. Interactive HTML report written to:\n  ${args.outPath}`
    );
    if (args.jsonOutPath) {
      console.log(`Raw JSON report written to:\n  ${args.jsonOutPath}`);
    }
  } finally {
    if (pool) {
      await pool.close();
    }
  }
}

main().catch((err) => {
  console.error('[rank:cards] Fatal error:', err);
  process.exit(1);
});
