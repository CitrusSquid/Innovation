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
import {
  appendCheckpointRecords,
  computeWeightsFingerprint,
  getDefaultCheckpointPath,
  initCheckpointFile,
  loadCheckpointFile,
  repairCheckpointTrailingLine,
  validateCheckpointCompatibility,
  writeFileAtomic,
  type CheckpointConfig,
  type CheckpointRecord,
  type LoadedCheckpoint,
} from './lib/cardRankingCheckpoint';
import {
  extractEmbeddedReportBundle,
  renderCardRankingHtml,
} from './lib/cardRankingHtml';
import {
  parseFiniteFloat,
  parseNonNegativeInt,
  parsePositiveInt,
} from './lib/cliUtils';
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
  --temp, --temperature <T> Override TD softmax temperature (>= 0; 0 = greedy, no softmax/epsilon noise)
  --harvest-ai <tier>       Optional faster AI for harvesting mid-game draw snapshots (defaults to --ai)
  --harvest-temp <T>        Override TD softmax temperature for Phase 1 harvesting (defaults to --temp when --harvest-ai matches --ai)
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
  --checkpoint <path>       Checkpoint JSONL path (default: <out-base>.ckpt.jsonl)
  --resume [path]           Resume from an existing checkpoint (inherits omitted flags; allows higher --pairs)
  --fresh                   Discard any existing checkpoint at --checkpoint and start fresh
  --no-checkpoint           Disable checkpoint writing
  --save-html-every <sec>   Refresh live intermediate HTML every N seconds during Phase 2 (default: 60; 0 = off)
  --help, -h                Show this help
`.trim());
}

interface ParsedCliArgs {
  variant: GameVariant;
  aiBackend: CanonicalAIBackend;
  harvestAIBackend: CanonicalAIBackend;
  temperature?: number;
  harvestTemperature?: number;
  ages: Age[];
  age1Source: Age1SourceMode;
  pairs: number;
  snapshots: number;
  maxHarvestGames: number;
  maxTurns: number;
  workers: number;
  seed: number;
  weightsPath?: string;
  outPath: string;
  jsonOutPath?: string;
  checkpointPath?: string;
  resumeRequested: boolean;
  resumePath?: string;
  fresh: boolean;
  noCheckpoint: boolean;
  saveHtmlEverySec: number;
  explicit: {
    variant: boolean;
    aiBackend: boolean;
    harvestAIBackend: boolean;
    temperature: boolean;
    harvestTemperature: boolean;
    ages: boolean;
    age1Source: boolean;
    pairs: boolean;
    snapshots: boolean;
    maxHarvestGames: boolean;
    maxTurns: boolean;
    seed: boolean;
    weightsPath: boolean;
    outPath: boolean;
  };
}

function parseOptionalNonNegativeFloat(
  raw: string | undefined,
  flagName: string
): number | undefined {
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(
      `Invalid value "${raw}" for ${flagName}; expected a finite number >= 0.`
    );
  }
  return parsed;
}

function parseCliArgs(argv: string[]): ParsedCliArgs {
  const getVal = (flag: string): string | undefined => {
    const idx = argv.indexOf(flag);
    return idx !== -1 && idx + 1 < argv.length ? argv[idx + 1] : undefined;
  };
  const hasFlag = (flag: string) => argv.includes(flag);

  if (hasFlag('--help') || hasFlag('-h')) {
    printHelp();
    process.exit(0);
  }

  const resumeIdx = argv.indexOf('--resume');
  const resumeRequested = resumeIdx !== -1;
  let resumePath: string | undefined;
  if (
    resumeRequested &&
    resumeIdx + 1 < argv.length &&
    !argv[resumeIdx + 1].startsWith('-')
  ) {
    resumePath = argv[resumeIdx + 1];
  }

  const fresh = hasFlag('--fresh');
  const noCheckpoint = hasFlag('--no-checkpoint');
  if (resumeRequested && fresh) {
    throw new Error('Cannot combine --resume and --fresh.');
  }
  if (resumeRequested && noCheckpoint) {
    throw new Error('Cannot combine --resume and --no-checkpoint.');
  }

  const variantRaw = (getVal('--variant') ?? '1v1').toLowerCase();
  if (variantRaw !== '1v1' && variantRaw !== '1v1v1' && variantRaw !== '2v2') {
    throw new Error(`Invalid --variant "${variantRaw}". Use 1v1, 1v1v1, or 2v2.`);
  }
  const variant = variantRaw as GameVariant;

  const aiBackend = parseAIToken(getVal('--ai') ?? 'td_hard');
  const harvestExplicit = getVal('--harvest-ai') !== undefined;
  const harvestAIBackend = harvestExplicit
    ? parseAIToken(getVal('--harvest-ai')!)
    : aiBackend;
  const tempRaw = getVal('--temp') ?? getVal('--temperature');
  const temperature = parseOptionalNonNegativeFloat(tempRaw, '--temp');
  const harvestTempRaw = getVal('--harvest-temp');
  const harvestTemperature = parseOptionalNonNegativeFloat(
    harvestTempRaw,
    '--harvest-temp'
  );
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
  const outArg = getVal('--out');
  const tempSlug =
    temperature !== undefined ? `-t${String(temperature).replace(/\./g, '_')}` : '';
  const outPath = path.resolve(
    outArg ?? `card-rankings-${variant}-${aiBackend}${tempSlug}.html`
  );
  const jsonOutRaw = getVal('--json-out');
  const jsonOutPath = jsonOutRaw ? path.resolve(jsonOutRaw) : undefined;
  const ckptArg = getVal('--checkpoint');
  const checkpointPath = ckptArg ? path.resolve(ckptArg) : undefined;
  const saveHtmlEverySec = parseNonNegativeInt(
    getVal('--save-html-every'),
    60,
    '--save-html-every'
  );

  return {
    variant,
    aiBackend,
    harvestAIBackend,
    temperature,
    harvestTemperature,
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
    checkpointPath,
    resumeRequested,
    resumePath,
    fresh,
    noCheckpoint,
    saveHtmlEverySec,
    explicit: {
      variant: getVal('--variant') !== undefined,
      aiBackend: getVal('--ai') !== undefined,
      harvestAIBackend: harvestExplicit,
      temperature: tempRaw !== undefined,
      harvestTemperature: harvestTempRaw !== undefined,
      ages: getVal('--ages') !== undefined,
      age1Source: getVal('--age1-source') !== undefined,
      pairs: getVal('--pairs') !== undefined,
      snapshots: getVal('--snapshots') !== undefined,
      maxHarvestGames: getVal('--max-harvest-games') !== undefined,
      maxTurns: getVal('--max-turns') !== undefined,
      seed: getVal('--seed') !== undefined,
      weightsPath: weightsPath !== undefined,
      outPath: outArg !== undefined,
    },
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

function deriveHtmlPathFromCheckpoint(ckptPath: string): string {
  if (/\.ckpt\.jsonl$/i.test(ckptPath)) {
    return ckptPath.replace(/\.ckpt\.jsonl$/i, '.html');
  }
  if (/\.jsonl$/i.test(ckptPath)) {
    return ckptPath.replace(/\.jsonl$/i, '.html');
  }
  return `${ckptPath}.html`;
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

function writeReportOutputs(opts: {
  outPath: string;
  jsonOutPath?: string;
  variant: GameVariant;
  aiBackend: CanonicalAIBackend;
  harvestAIBackend: CanonicalAIBackend;
  temperature?: number;
  harvestTemperature?: number;
  age1Source: Age1SourceMode;
  evaluableAges: Age[];
  pairsTarget: number;
  snapshotsTarget: number;
  baseSeed: number;
  harvestGamesPlayed: number;
  elapsedMs: number;
  warnings: string[];
  snapshotsByAge: Map<Age, CounterfactualSnapshot[]>;
  outcomes: PairedSwapOutcome[];
  writeJson: boolean;
}) {
  const report = aggregateCounterfactualStats({
    variant: opts.variant,
    aiBackend: opts.aiBackend,
    harvestAIBackend: opts.harvestAIBackend,
    temperature: opts.temperature,
    harvestTemperature: opts.harvestTemperature,
    age1Source: opts.age1Source,
    ages: opts.evaluableAges,
    pairsPerCardTarget: opts.pairsTarget,
    snapshotsPerAgeTarget: opts.snapshotsTarget,
    baseSeed: opts.baseSeed,
    harvestGamesPlayed: opts.harvestGamesPlayed,
    elapsedMs: opts.elapsedMs,
    warnings: opts.warnings,
    snapshotsByAge: opts.snapshotsByAge,
    outcomes: opts.outcomes,
  });

  let renderInput: Parameters<typeof renderCardRankingHtml>[0] = report;
  if (fs.existsSync(opts.outPath)) {
    try {
      const existingHtml = fs.readFileSync(opts.outPath, 'utf-8');
      const existingBundle = extractEmbeddedReportBundle(existingHtml);
      if (existingBundle) {
        renderInput = {
          schema: 'multi_variant_v1',
          defaultVariant: report.variant,
          variants: {
            ...existingBundle.variants,
            [report.variant]: report,
          },
        };
      }
    } catch {
      // Fall back to writing the fresh report alone
    }
  }

  const html = renderCardRankingHtml(renderInput);
  writeFileAtomic(opts.outPath, html);

  if (opts.writeJson && opts.jsonOutPath) {
    writeFileAtomic(opts.jsonOutPath, JSON.stringify(report, null, 2));
  }

  return report;
}

async function main() {
  const rawArgs = parseCliArgs(process.argv.slice(2));
  const sessionStartTime = Date.now();

  let loaded: LoadedCheckpoint | null = null;
  let ckptPath: string | null = null;

  if (rawArgs.resumeRequested) {
    const resolvedResumePath = path.resolve(
      rawArgs.resumePath ??
        rawArgs.checkpointPath ??
        getDefaultCheckpointPath(rawArgs.outPath)
    );
    ckptPath = resolvedResumePath;
    loaded = loadCheckpointFile(ckptPath);
    if (loaded.truncatedTrailingLine) {
      console.warn(
        `[Checkpoint] Recovered from a truncated trailing line in ${ckptPath}; repairing file before continuing.`
      );
      repairCheckpointTrailingLine(ckptPath);
    }
  } else if (!rawArgs.noCheckpoint) {
    ckptPath =
      rawArgs.checkpointPath ?? getDefaultCheckpointPath(rawArgs.outPath);
    if (!rawArgs.fresh && fs.existsSync(ckptPath)) {
      let summary = '';
      try {
        const existing = loadCheckpointFile(ckptPath);
        const total = existing.schedule?.tasks.length ?? 0;
        summary = total > 0
          ? ` (${existing.outcomes.length}/${total} pairs completed, ${existing.snapshots.length} snapshots)`
          : ` (${existing.snapshots.length} snapshots harvested)`;
      } catch {
        summary = '';
      }
      throw new Error(
        `Checkpoint already exists at ${ckptPath}${summary}.\n  Pass --resume ${JSON.stringify(ckptPath)} to continue, or --fresh to overwrite.`
      );
    }
  }

  // Merge CLI flags with saved checkpoint config when resuming
  const saved = loaded?.config;
  const variant: GameVariant = rawArgs.explicit.variant
    ? rawArgs.variant
    : (saved?.variant ?? rawArgs.variant);
  const aiBackend: CanonicalAIBackend = rawArgs.explicit.aiBackend
    ? rawArgs.aiBackend
    : (saved?.aiBackend ?? rawArgs.aiBackend);
  const harvestAIBackend: CanonicalAIBackend = rawArgs.explicit.harvestAIBackend
    ? rawArgs.harvestAIBackend
    : (saved?.harvestAIBackend ?? aiBackend);
  const temperature: number | undefined = rawArgs.explicit.temperature
    ? rawArgs.temperature
    : saved?.temperature;
  const harvestTemperature: number | undefined = rawArgs.explicit.harvestTemperature
    ? rawArgs.harvestTemperature
    : loaded
      ? saved?.harvestTemperature
      : rawArgs.explicit.harvestAIBackend
        ? undefined
        : temperature;
  const ages: Age[] = rawArgs.explicit.ages
    ? rawArgs.ages
    : (saved?.ages ?? rawArgs.ages);
  const age1Source: Age1SourceMode = rawArgs.explicit.age1Source
    ? rawArgs.age1Source
    : (saved?.age1Source ?? rawArgs.age1Source);
  const pairs: number = rawArgs.explicit.pairs
    ? rawArgs.pairs
    : (saved?.pairs ?? rawArgs.pairs);
  const snapshots: number = rawArgs.explicit.snapshots
    ? rawArgs.snapshots
    : (saved?.snapshots ?? rawArgs.snapshots);
  const maxHarvestGames: number = rawArgs.explicit.maxHarvestGames
    ? rawArgs.maxHarvestGames
    : (saved?.maxHarvestGames ?? rawArgs.maxHarvestGames);
  const maxTurns: number = rawArgs.explicit.maxTurns
    ? rawArgs.maxTurns
    : (saved?.maxTurns ?? rawArgs.maxTurns);
  const seed: number = rawArgs.explicit.seed
    ? rawArgs.seed
    : (saved?.seed ?? rawArgs.seed);
  const tempSlug =
    temperature !== undefined ? `-t${String(temperature).replace(/\./g, '_')}` : '';
  const outPath: string = rawArgs.explicit.outPath
    ? rawArgs.outPath
    : loaded && ckptPath
      ? deriveHtmlPathFromCheckpoint(ckptPath)
      : path.resolve(`card-rankings-${variant}-${aiBackend}${tempSlug}.html`);
  const jsonOutPath = rawArgs.jsonOutPath;
  const workers = rawArgs.workers;

  const needsTD = isTDBackend(aiBackend) || isTDBackend(harvestAIBackend);
  const modelWeights = loadWeightsForVariant(variant, rawArgs.weightsPath, needsTD);
  const weightsFingerprint = computeWeightsFingerprint(modelWeights);

  if (loaded) {
    validateCheckpointCompatibility(loaded.config, {
      ...(rawArgs.explicit.variant ? { variant } : {}),
      ...(rawArgs.explicit.aiBackend ? { aiBackend } : {}),
      ...(rawArgs.explicit.harvestAIBackend ? { harvestAIBackend } : {}),
      ...(rawArgs.explicit.age1Source ? { age1Source } : {}),
      ...(rawArgs.explicit.ages ? { ages } : {}),
      ...(rawArgs.explicit.seed ? { seed } : {}),
      ...(rawArgs.explicit.pairs ? { pairs } : {}),
      ...(rawArgs.explicit.temperature ? { temperature } : {}),
      ...(rawArgs.explicit.harvestTemperature ? { harvestTemperature } : {}),
      ...(needsTD ? { weightsFingerprint } : {}),
    });
  }

  if (temperature !== undefined && !isTDBackend(aiBackend)) {
    console.warn(
      `[Warning] --temp ${temperature} has no effect on non-TD backend "${aiBackend}".`
    );
  }
  if (harvestTemperature !== undefined && !isTDBackend(harvestAIBackend)) {
    console.warn(
      `[Warning] --harvest-temp ${harvestTemperature} has no effect on non-TD backend "${harvestAIBackend}".`
    );
  }

  const localModel = modelWeights ? hydrateTDModel(modelWeights) : undefined;
  const priorElapsedMs = loaded?.priorElapsedMs ?? 0;

  const targetCardCount = BASE_CARD_DATABASE.filter((c) =>
    ages.includes(c.age)
  ).length;
  const approxTotalPairs = ages.reduce((sum, age) => {
    const cnt = BASE_CARD_DATABASE.filter((c) => c.age === age).length;
    return sum + Math.ceil((cnt * pairs) / 2);
  }, 0);

  const rolloutLabel =
    temperature !== undefined ? `${aiBackend} (temp=${temperature})` : aiBackend;
  const harvestLabel =
    harvestTemperature !== undefined
      ? `${harvestAIBackend} (temp=${harvestTemperature})`
      : harvestAIBackend;

  console.log('=== Innovation 4E — Counterfactual Card Strength Ranker (Method 3) ===');
  console.log(
    `Variant: ${variant} | Rollout AI: ${rolloutLabel} | Harvest AI: ${harvestLabel}`
  );
  console.log(
    `Ages: [${ages.join(', ')}] (${targetCardCount} cards) | Age-1 Source: ${age1Source}`
  );
  console.log(
    `Pairs/Card: ${pairs} (~${approxTotalPairs} pairs / ${approxTotalPairs * 2} rollouts) | Snapshots/Age: ${snapshots} | Workers: ${workers} | Seed: ${seed}`
  );
  console.log(`Output HTML: ${outPath}`);
  if (ckptPath) {
    console.log(
      `Checkpoint: ${ckptPath}${loaded ? ' (RESUMING)' : ''}${rawArgs.saveHtmlEverySec > 0 ? ` | Live HTML every ${rawArgs.saveHtmlEverySec}s` : ''}`
    );
  } else {
    console.log('Checkpoint: DISABLED (--no-checkpoint)');
  }
  console.log('');

  if (ckptPath && !loaded) {
    const ckptConfig: CheckpointConfig = {
      variant,
      aiBackend,
      harvestAIBackend,
      ...(temperature !== undefined ? { temperature } : {}),
      ...(harvestTemperature !== undefined ? { harvestTemperature } : {}),
      ages,
      age1Source,
      pairs,
      snapshots,
      maxHarvestGames,
      maxTurns,
      seed,
      weightsFingerprint,
    };
    initCheckpointFile(ckptPath, ckptConfig);
  }

  let stopRequested = false;
  const onStopSignal = (signal: NodeJS.Signals) => {
    if (stopRequested) {
      console.error(`\n[rank:cards] Second ${signal} received; exiting immediately.`);
      process.exit(130);
    }
    stopRequested = true;
    console.log(
      `\n[rank:cards] Stop requested (${signal}). Finishing active batch, saving checkpoint & partial HTML... (Press Ctrl+C again to force exit)`
    );
  };
  process.on('SIGINT', onStopSignal);
  process.on('SIGTERM', onStopSignal);

  const pool =
    workers > 1
      ? new ScriptWorkerPool<RankCardsWorkerTask, RankCardsWorkerResponse>(
          new URL('./rank-cards-worker.ts', import.meta.url),
          workers
        )
      : null;

  try {
    const snapshotsByAge = new Map<Age, CounterfactualSnapshot[]>();
    for (const age of ages) {
      snapshotsByAge.set(age, []);
    }

    let nextSnapshotId = 1;
    let harvestGamesPlayed = 0;

    if (loaded) {
      for (const snap of loaded.snapshots) {
        if (!snapshotsByAge.has(snap.age)) {
          snapshotsByAge.set(snap.age, []);
        }
        snapshotsByAge.get(snap.age)!.push(snap);
        if (snap.snapshotId >= nextSnapshotId) {
          nextSnapshotId = snap.snapshotId + 1;
        }
      }
      harvestGamesPlayed = loaded.harvestGamesPlayed;
      console.log(
        `[Resume] Loaded ${loaded.snapshots.length} snapshots, ${harvestGamesPlayed} harvest games, ${loaded.outcomes.length} completed pairs.`
      );
    }

    let evaluableAges: Age[] = [];
    let warnings: string[] = [];
    let allTasks: PairedSwapTask[] = [];

    if (loaded?.schedule) {
      evaluableAges = [...loaded.schedule.evaluableAges];
      warnings = [...loaded.schedule.warnings];
      allTasks = [...loaded.schedule.tasks];
      console.log(
        `[Phase 1] Skipped (schedule restored from checkpoint: ${allTasks.length} pairs across Ages [${evaluableAges.join(', ')}]).`
      );

      if (pairs > loaded.schedule.pairsTarget) {
        let added = 0;
        let maxPairId = allTasks.reduce((m, t) => (t.pairId > m ? t.pairId : m), 0);
        for (const age of evaluableAges) {
          const snaps = snapshotsByAge.get(age) ?? [];
          const extra = scheduleBalancedPairsForAge({
            age,
            snapshots: snaps,
            pairsPerCard: pairs,
            seed: ((seed + age * 4099) >>> 0) || 1,
            startingPairId: maxPairId + 1,
            existingTasks: allTasks,
          });
          maxPairId += extra.length;
          added += extra.length;
          for (const t of extra) {
            allTasks.push(t);
          }
        }
        if (added > 0) {
          console.log(
            `[Top-Up] Scheduled ${added} additional pairs to raise target from ${loaded.schedule.pairsTarget} to ${pairs} pairs/card (${allTasks.length} total pairs).`
          );
          if (ckptPath) {
            appendCheckpointRecords(ckptPath, [
              {
                type: 'schedule',
                evaluableAges,
                warnings,
                tasks: allTasks,
                pairsTarget: pairs,
              },
            ]);
          }
        }
      }
    } else {
      // Phase 1A: Age-1 Opening Setup Snapshots
      if (ages.includes(1) && age1Source !== 'draw') {
        const setupTarget =
          age1Source === 'both' ? Math.ceil(snapshots / 2) : snapshots;
        const age1List = snapshotsByAge.get(1)!;
        const existingSetupCount = age1List.filter((s) => s.source === 'setup').length;
        const newSetupRecords: CheckpointRecord[] = [];

        for (let i = existingSetupCount; i < setupTarget; i++) {
          const snapSeed = ((seed + i * 104729 + 17) >>> 0) || 1;
          const snap = createSetupSnapshot({
            snapshotId: nextSnapshotId++,
            variant,
            aiBackend,
            seed: snapSeed,
          });
          age1List.push(snap);
          newSetupRecords.push({ type: 'snapshot', snapshot: snap });
        }
        if (ckptPath && newSetupRecords.length > 0) {
          appendCheckpointRecords(ckptPath, newSetupRecords);
        }
        console.log(
          `[Phase 1] Ready with ${age1List.filter((s) => s.source === 'setup').length} Age-1 opening setup snapshots.`
        );
      }

      // Phase 1B: Mid-Game Draw Snapshots
      const drawTargetByAge = new Map<Age, number>();
      for (const age of ages) {
        if (age === 1) {
          if (age1Source === 'draw') {
            drawTargetByAge.set(1, snapshots);
          } else if (age1Source === 'both') {
            drawTargetByAge.set(1, Math.floor(snapshots / 2));
          }
        } else {
          drawTargetByAge.set(age, snapshots);
        }
      }

      const maxCapturesPerMatchByAge: Partial<Record<Age, number>> = {};
      for (const age of ALL_AGES) {
        maxCapturesPerMatchByAge[age] = age >= 9 ? 4 : 2;
      }

      const inputSize = getTDInputSize(variant);
      const localFeatBuf = new Float32Array(inputSize);
      const localWs = createForwardWorkspace(
        variant === '1v1v1' ? 3 : 2,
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
          `[Phase 1] Harvesting mid-game pre-draw snapshots for Ages [${remainingDrawAges.join(', ')}] (max ${maxHarvestGames} games)...`
        );
      }

      while (
        !stopRequested &&
        remainingDrawAges.length > 0 &&
        harvestGamesPlayed < maxHarvestGames
      ) {
        const gamesRemainingBudget = maxHarvestGames - harvestGamesPlayed;
        const waveSize = Math.min(
          gamesRemainingBudget,
          Math.max(workers * 4, 8)
        );
        const waveSeeds = Array.from({ length: waveSize }, (_, idx) => {
          const gameIdx = harvestGamesPlayed + idx;
          return ((seed + 900001 + gameIdx * 2654435) >>> 0) || 1;
        });
        harvestGamesPlayed += waveSize;

        let waveSnapshots: CounterfactualSnapshot[] = [];
        if (pool) {
          const chunks: number[][] = Array.from(
            { length: Math.min(workers, waveSeeds.length) },
            () => []
          );
          waveSeeds.forEach((s, idx) => {
            chunks[idx % chunks.length].push(s);
          });
          const responses = await Promise.all(
            chunks.map((seeds, wIdx) =>
              pool.run(wIdx, {
                kind: 'harvest',
                variant,
                aiBackend: harvestAIBackend,
                seeds,
                targetAges: remainingDrawAges,
                maxCapturesPerMatchByAge,
                maxTurns,
                temperature: harvestTemperature,
                modelWeights: isTDBackend(harvestAIBackend)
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
          for (const hSeed of waveSeeds) {
            const captured = harvestDrawSnapshotsFromMatch({
              variant,
              aiBackend: harvestAIBackend,
              seed: hSeed,
              targetAges: remainingDrawAges,
              maxCapturesPerMatchByAge,
              maxTurns,
              temperature: harvestTemperature,
              modelOverride: isTDBackend(harvestAIBackend)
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

        const waveRecords: CheckpointRecord[] = [];
        for (const snap of waveSnapshots) {
          const target = drawTargetByAge.get(snap.age);
          if (target === undefined) continue;
          const list = snapshotsByAge.get(snap.age)!;
          const curDrawCount = list.filter((s) => s.source === 'draw').length;
          if (curDrawCount < target) {
            snap.snapshotId = nextSnapshotId++;
            list.push(snap);
            waveRecords.push({ type: 'snapshot', snapshot: snap });
          }
        }
        waveRecords.push({
          type: 'harvest_progress',
          harvestGamesPlayed,
          elapsedMs: priorElapsedMs + (Date.now() - sessionStartTime),
        });
        if (ckptPath) {
          appendCheckpointRecords(ckptPath, waveRecords);
        }

        remainingDrawAges = getRemainingDrawAges();
        const statusSummary = ages
          .map((a) => `A${a}:${snapshotsByAge.get(a)?.length ?? 0}`)
          .join(' ');
        console.log(
          `  Harvest wave (${harvestGamesPlayed}/${maxHarvestGames} games) -> ${statusSummary}`
        );
      }

      if (stopRequested) {
        console.log('');
        console.log(
          `[Paused] Saved Phase 1 progress (${harvestGamesPlayed} harvest games) to:\n  ${ckptPath}`
        );
        console.log(
          `Resume with:\n  npm run rank:cards -- --resume ${JSON.stringify(ckptPath)}`
        );
        return;
      }

      // Warn on shortfalls or missing ages
      for (const age of ages) {
        const snaps = snapshotsByAge.get(age) ?? [];
        if (snaps.length === 0) {
          const msg = `Age ${age} had 0 draw snapshots within ${maxHarvestGames} harvest games and was skipped.`;
          warnings.push(msg);
          console.warn(`[Warning] ${msg}`);
        } else {
          if (snaps.length < snapshots) {
            const msg = `Age ${age} collected ${snaps.length}/${snapshots} snapshots (rare late-game age); counterfactual pairs reuse available snapshots.`;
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

      let nextPairId = 1;
      for (const age of evaluableAges) {
        const snaps = snapshotsByAge.get(age) ?? [];
        const ageTasks = scheduleBalancedPairsForAge({
          age,
          snapshots: snaps,
          pairsPerCard: pairs,
          seed: ((seed + age * 4099) >>> 0) || 1,
          startingPairId: nextPairId,
        });
        nextPairId += ageTasks.length;
        for (const t of ageTasks) {
          allTasks.push(t);
        }
      }

      if (ckptPath) {
        appendCheckpointRecords(ckptPath, [
          {
            type: 'schedule',
            evaluableAges,
            warnings,
            tasks: allTasks,
            pairsTarget: pairs,
          },
        ]);
      }
    }

    // Phase 2: Execute remaining paired counterfactual rollouts
    const snapshotById = new Map<number, CounterfactualSnapshot>();
    for (const age of evaluableAges) {
      for (const snap of snapshotsByAge.get(age) ?? []) {
        snapshotById.set(snap.snapshotId, snap);
      }
    }

    const outcomesByPairId = new Map<number, PairedSwapOutcome>();
    if (loaded) {
      for (const out of loaded.outcomes) {
        outcomesByPairId.set(out.pairId, out);
      }
    }

    const remainingTasks = allTasks.filter((t) => !outcomesByPairId.has(t.pairId));
    const initialDone = outcomesByPairId.size;

    console.log('');
    if (remainingTasks.length === 0) {
      console.log(
        `[Phase 2] All ${allTasks.length} paired counterfactual trials are already complete.`
      );
    } else {
      console.log(
        `[Phase 2] Running ${remainingTasks.length} remaining paired counterfactual trials (${initialDone}/${allTasks.length} already done)...`
      );
    }

    const phase2Start = Date.now();
    let sessionCompleted = 0;
    let lastLogPct =
      allTasks.length > 0 ? Math.floor((initialDone / allTasks.length) * 100) : 0;
    let lastHtmlWriteAt = Date.now();

    const maybeFlushLiveHtml = (force = false) => {
      if (outcomesByPairId.size === 0) return;
      if (!force) {
        if (rawArgs.saveHtmlEverySec <= 0) return;
        if (Date.now() - lastHtmlWriteAt < rawArgs.saveHtmlEverySec * 1000) return;
      }
      lastHtmlWriteAt = Date.now();
      const totalElapsed = priorElapsedMs + (Date.now() - sessionStartTime);
      const isPartial = outcomesByPairId.size < allTasks.length;
      const liveWarnings = isPartial
        ? [
            ...warnings,
            `Partial snapshot: ${outcomesByPairId.size}/${allTasks.length} paired trials completed (${((outcomesByPairId.size / allTasks.length) * 100).toFixed(1)}%). Resume to finish.`,
          ]
        : warnings;

      writeReportOutputs({
        outPath,
        jsonOutPath,
        variant,
        aiBackend,
        harvestAIBackend,
        temperature,
        harvestTemperature,
        age1Source,
        evaluableAges,
        pairsTarget: pairs,
        snapshotsTarget: snapshots,
        baseSeed: seed,
        harvestGamesPlayed,
        elapsedMs: totalElapsed,
        warnings: liveWarnings,
        snapshotsByAge,
        outcomes: Array.from(outcomesByPairId.values()),
        writeJson: force && !isPartial,
      });
    };

    const recordCompletedOutcomes = (batchOutcomes: PairedSwapOutcome[]) => {
      for (const out of batchOutcomes) {
        outcomesByPairId.set(out.pairId, out);
      }
      sessionCompleted += batchOutcomes.length;
      if (ckptPath) {
        appendCheckpointRecords(ckptPath, [
          {
            type: 'outcomes',
            outcomes: batchOutcomes,
            elapsedMs: priorElapsedMs + (Date.now() - sessionStartTime),
          },
        ]);
      }
      const totalDone = outcomesByPairId.size;
      const pct = Math.floor((totalDone / allTasks.length) * 100);
      if (pct >= lastLogPct + 10 || totalDone === allTasks.length) {
        lastLogPct = pct;
        const sessionElapsed = Date.now() - phase2Start;
        const etaMs =
          sessionCompleted > 0
            ? (sessionElapsed / sessionCompleted) *
              (remainingTasks.length - sessionCompleted)
            : 0;
        console.log(
          `  Progress: ${totalDone}/${allTasks.length} pairs (${pct}%) · elapsed ${formatDurationMs(priorElapsedMs + (Date.now() - sessionStartTime))} · ETA ${formatDurationMs(etaMs)}`
        );
      }
      maybeFlushLiveHtml(false);
    };

    if (remainingTasks.length > 0 && pool) {
      const pairsBySnapshot = new Map<number, PairedSwapTask[]>();
      for (const task of remainingTasks) {
        let list = pairsBySnapshot.get(task.snapshotId);
        if (!list) {
          list = [];
          pairsBySnapshot.set(task.snapshotId, list);
        }
        list.push(task);
      }

      const batches: Array<
        Array<{ snapshot: CounterfactualSnapshot; pairs: PairedSwapTask[] }>
      > = [];
      let currentBatch: Array<{
        snapshot: CounterfactualSnapshot;
        pairs: PairedSwapTask[];
      }> = [];
      let currentBatchSize = 0;

      for (const [snapshotId, pairsList] of pairsBySnapshot.entries()) {
        const snap = snapshotById.get(snapshotId)!;
        for (let i = 0; i < pairsList.length; i += 8) {
          const slice = pairsList.slice(i, i + 8);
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
      const workerPromises = Array.from(
        { length: Math.min(workers, batches.length) },
        async (_, wIdx) => {
          while (!stopRequested && nextBatchIdx < batches.length) {
            const batchIdx = nextBatchIdx++;
            const groups = batches[batchIdx];
            const resp = await pool.run(wIdx, {
              kind: 'rollout',
              variant,
              aiBackend,
              maxTurns,
              temperature,
              modelWeights: isTDBackend(aiBackend) ? modelWeights : undefined,
              groups,
            });
            if (resp.kind === 'rollout') {
              recordCompletedOutcomes(resp.outcomes);
            }
          }
        }
      );
      await Promise.all(workerPromises);
    } else if (remainingTasks.length > 0) {
      const inputSize = getTDInputSize(variant);
      const localFeatBuf = new Float32Array(inputSize);
      const localWs = createForwardWorkspace(
        variant === '1v1v1' ? 3 : 2,
        inputSize
      );
      for (const task of remainingTasks) {
        if (stopRequested) break;
        const snap = snapshotById.get(task.snapshotId)!;
        const outcome = runPairedCounterfactualRollout(snap, task, {
          aiBackend,
          maxTurns,
          temperature,
          modelOverride: isTDBackend(aiBackend) ? localModel : undefined,
          featureBuf: localFeatBuf,
          workspace: localWs,
        });
        recordCompletedOutcomes([outcome]);
      }
    }

    // Phase 3: Aggregate & Render Final (or Partial-if-Paused) Report
    const elapsedMs = priorElapsedMs + (Date.now() - sessionStartTime);
    const isPartial = outcomesByPairId.size < allTasks.length;
    const finalWarnings = isPartial
      ? [
          ...warnings,
          `Partial snapshot: ${outcomesByPairId.size}/${allTasks.length} paired trials completed (${((outcomesByPairId.size / allTasks.length) * 100).toFixed(1)}%). Resume to finish.`,
        ]
      : warnings;

    const report = writeReportOutputs({
      outPath,
      jsonOutPath,
      variant,
      aiBackend,
      harvestAIBackend,
      temperature,
      harvestTemperature,
      age1Source,
      evaluableAges,
      pairsTarget: pairs,
      snapshotsTarget: snapshots,
      baseSeed: seed,
      harvestGamesPlayed,
      elapsedMs,
      warnings: finalWarnings,
      snapshotsByAge,
      outcomes: Array.from(outcomesByPairId.values()),
      writeJson: true,
    });

    console.log('');
    console.log(
      isPartial
        ? `=== Partial Summary (${outcomesByPairId.size}/${allTasks.length} pairs completed) ===`
        : '=== Summary by Age (Top 3 & Bottom 3 by Causal dWR) ==='
    );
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
      `${isPartial ? 'Paused' : 'Done'} in ${formatDurationMs(elapsedMs)}. Interactive HTML report written to:\n  ${outPath}`
    );
    if (jsonOutPath) {
      console.log(`Raw JSON report written to:\n  ${jsonOutPath}`);
    }
    if (ckptPath) {
      console.log(`Checkpoint saved at:\n  ${ckptPath}`);
      if (isPartial) {
        console.log(
          `\nResume later with:\n  npm run rank:cards -- --resume ${JSON.stringify(ckptPath)}`
        );
      }
    }
  } finally {
    process.off('SIGINT', onStopSignal);
    process.off('SIGTERM', onStopSignal);
    if (pool) {
      await pool.close();
    }
  }
}

main().catch((err) => {
  console.error('[rank:cards] Fatal error:', err);
  process.exit(1);
});
