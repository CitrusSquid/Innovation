import fs from 'node:fs';
import path from 'node:path';
import type {
  Age1SourceMode,
  CounterfactualSnapshot,
  PairedSwapOutcome,
  PairedSwapTask,
} from '../../src/engine/cardCounterfactual';
import type { TDVariantWeights } from '../../src/engine/tdNetwork';
import type { CanonicalAIBackend } from '../../src/engine/tdProfiles';
import type { Age, GameVariant } from '../../src/engine/types';

export interface CheckpointConfig {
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
  seed: number;
  weightsFingerprint: string;
}

export interface CheckpointSchedule {
  evaluableAges: Age[];
  warnings: string[];
  tasks: PairedSwapTask[];
  pairsTarget: number;
}

export type CheckpointRecord =
  | {
      type: 'meta';
      version: 1;
      createdAt: string;
      config: CheckpointConfig;
    }
  | {
      type: 'snapshot';
      snapshot: CounterfactualSnapshot;
    }
  | {
      type: 'harvest_progress';
      harvestGamesPlayed: number;
      elapsedMs: number;
    }
  | {
      type: 'schedule';
      evaluableAges: Age[];
      warnings: string[];
      tasks: PairedSwapTask[];
      pairsTarget: number;
    }
  | {
      type: 'outcomes';
      outcomes: PairedSwapOutcome[];
      elapsedMs: number;
    };

export interface LoadedCheckpoint {
  version: 1;
  createdAt: string;
  config: CheckpointConfig;
  snapshots: CounterfactualSnapshot[];
  harvestGamesPlayed: number;
  schedule: CheckpointSchedule | null;
  outcomes: PairedSwapOutcome[];
  priorElapsedMs: number;
  truncatedTrailingLine: boolean;
}

export function getDefaultCheckpointPath(outHtmlPath: string): string {
  if (/\.html$/i.test(outHtmlPath)) {
    return outHtmlPath.replace(/\.html$/i, '.ckpt.jsonl');
  }
  return `${outHtmlPath}.ckpt.jsonl`;
}

export function computeWeightsFingerprint(weights?: TDVariantWeights): string {
  if (!weights) return 'none';
  return `${weights.variant}|${weights.trainedAt}|${weights.warmstartGames}|${weights.trainedGames}|${weights.w1[0] ?? 0}|${weights.w2[0] ?? 0}|${weights.w3[0] ?? 0}`;
}

export function initCheckpointFile(ckptPath: string, config: CheckpointConfig): void {
  fs.mkdirSync(path.dirname(ckptPath), { recursive: true });
  const metaRecord: CheckpointRecord = {
    type: 'meta',
    version: 1,
    createdAt: new Date().toISOString(),
    config,
  };
  fs.writeFileSync(ckptPath, `${JSON.stringify(metaRecord)}\n`, 'utf-8');
}

export function appendCheckpointRecords(
  ckptPath: string,
  records: ReadonlyArray<CheckpointRecord>
): void {
  if (records.length === 0) return;
  const payload = records.map((r) => JSON.stringify(r)).join('\n') + '\n';
  fs.appendFileSync(ckptPath, payload, 'utf-8');
}

/**
 * Strips a corrupted trailing line left by a mid-write crash so subsequent
 * appends always start cleanly on a new JSONL line.
 */
export function repairCheckpointTrailingLine(ckptPath: string): void {
  if (!fs.existsSync(ckptPath)) return;
  const raw = fs.readFileSync(ckptPath, 'utf-8');
  const lines = raw.split(/\r?\n/);
  while (lines.length > 0 && lines[lines.length - 1].trim().length === 0) {
    lines.pop();
  }
  if (lines.length === 0) return;
  try {
    JSON.parse(lines[lines.length - 1]);
    return; // Last line is already valid
  } catch {
    lines.pop();
  }
  const clean = lines.filter((l) => l.trim().length > 0).join('\n') + '\n';
  writeFileAtomic(ckptPath, clean);
}

export function loadCheckpointFile(ckptPath: string): LoadedCheckpoint {
  if (!fs.existsSync(ckptPath)) {
    throw new Error(`Checkpoint file not found: ${ckptPath}`);
  }
  const raw = fs.readFileSync(ckptPath, 'utf-8');
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) {
    throw new Error(`Checkpoint file is empty: ${ckptPath}`);
  }

  let version: number | undefined;
  let createdAt: string | undefined;
  let config: CheckpointConfig | undefined;
  const snapshotsById = new Map<number, CounterfactualSnapshot>();
  let harvestGamesPlayed = 0;
  let schedule: CheckpointSchedule | null = null;
  const outcomesByPairId = new Map<number, PairedSwapOutcome>();
  let priorElapsedMs = 0;
  let truncatedTrailingLine = false;

  for (let i = 0; i < lines.length; i++) {
    let record: CheckpointRecord;
    try {
      record = JSON.parse(lines[i]) as CheckpointRecord;
    } catch (err) {
      if (i === lines.length - 1) {
        truncatedTrailingLine = true;
        break;
      }
      throw new Error(
        `Corrupted checkpoint at ${ckptPath} line ${i + 1}: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    switch (record.type) {
      case 'meta':
        version = record.version;
        createdAt = record.createdAt;
        config = record.config;
        break;
      case 'snapshot':
        if (!snapshotsById.has(record.snapshot.snapshotId)) {
          snapshotsById.set(record.snapshot.snapshotId, record.snapshot);
        }
        break;
      case 'harvest_progress':
        if (record.harvestGamesPlayed > harvestGamesPlayed) {
          harvestGamesPlayed = record.harvestGamesPlayed;
        }
        if (Number.isFinite(record.elapsedMs) && record.elapsedMs > priorElapsedMs) {
          priorElapsedMs = record.elapsedMs;
        }
        break;
      case 'schedule':
        schedule = {
          evaluableAges: record.evaluableAges,
          warnings: record.warnings,
          tasks: record.tasks,
          pairsTarget: record.pairsTarget,
        };
        break;
      case 'outcomes':
        for (const out of record.outcomes) {
          outcomesByPairId.set(out.pairId, out);
        }
        if (Number.isFinite(record.elapsedMs) && record.elapsedMs > priorElapsedMs) {
          priorElapsedMs = record.elapsedMs;
        }
        break;
      default:
        throw new Error(
          `Unknown checkpoint record type at ${ckptPath} line ${i + 1}.`
        );
    }
  }

  if (version !== 1 || !config || !createdAt) {
    throw new Error(
      `Invalid or unsupported checkpoint metadata in ${ckptPath} (expected version 1).`
    );
  }

  return {
    version: 1,
    createdAt,
    config,
    snapshots: Array.from(snapshotsById.values()),
    harvestGamesPlayed,
    schedule,
    outcomes: Array.from(outcomesByPairId.values()),
    priorElapsedMs,
    truncatedTrailingLine,
  };
}

function sameAges(a: readonly Age[], b: readonly Age[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function validateCheckpointCompatibility(
  saved: CheckpointConfig,
  explicitOverrides: Partial<CheckpointConfig>
): void {
  if (
    explicitOverrides.variant !== undefined &&
    explicitOverrides.variant !== saved.variant
  ) {
    throw new Error(
      `Cannot resume: --variant "${explicitOverrides.variant}" does not match checkpoint variant "${saved.variant}".`
    );
  }
  if (
    explicitOverrides.aiBackend !== undefined &&
    explicitOverrides.aiBackend !== saved.aiBackend
  ) {
    throw new Error(
      `Cannot resume: --ai "${explicitOverrides.aiBackend}" does not match checkpoint AI "${saved.aiBackend}".`
    );
  }
  if (
    explicitOverrides.harvestAIBackend !== undefined &&
    explicitOverrides.harvestAIBackend !== saved.harvestAIBackend
  ) {
    throw new Error(
      `Cannot resume: --harvest-ai "${explicitOverrides.harvestAIBackend}" does not match checkpoint harvest AI "${saved.harvestAIBackend}".`
    );
  }
  if (
    explicitOverrides.age1Source !== undefined &&
    explicitOverrides.age1Source !== saved.age1Source
  ) {
    throw new Error(
      `Cannot resume: --age1-source "${explicitOverrides.age1Source}" does not match checkpoint age1Source "${saved.age1Source}".`
    );
  }
  if (
    explicitOverrides.ages !== undefined &&
    !sameAges(explicitOverrides.ages, saved.ages)
  ) {
    throw new Error(
      `Cannot resume: --ages [${explicitOverrides.ages.join(', ')}] does not match checkpoint ages [${saved.ages.join(', ')}].`
    );
  }
  if (
    explicitOverrides.seed !== undefined &&
    explicitOverrides.seed !== saved.seed
  ) {
    throw new Error(
      `Cannot resume: --seed ${explicitOverrides.seed} does not match checkpoint seed ${saved.seed}.`
    );
  }
  if (
    explicitOverrides.weightsFingerprint !== undefined &&
    explicitOverrides.weightsFingerprint !== saved.weightsFingerprint
  ) {
    throw new Error(
      `Cannot resume: TD model weights do not match the checkpoint's saved weights fingerprint.`
    );
  }
  if (
    explicitOverrides.pairs !== undefined &&
    explicitOverrides.pairs < saved.pairs
  ) {
    throw new Error(
      `Cannot resume with smaller --pairs (${explicitOverrides.pairs} < checkpoint ${saved.pairs}). Pass --pairs >= ${saved.pairs} to top up or omit --pairs to keep ${saved.pairs}.`
    );
  }
  if (
    explicitOverrides.temperature !== undefined &&
    explicitOverrides.temperature !== saved.temperature
  ) {
    throw new Error(
      `Cannot resume: --temp ${explicitOverrides.temperature} does not match checkpoint temp ${saved.temperature ?? 'profile default'}.`
    );
  }
  if (
    explicitOverrides.harvestTemperature !== undefined &&
    explicitOverrides.harvestTemperature !== saved.harvestTemperature
  ) {
    throw new Error(
      `Cannot resume: --harvest-temp ${explicitOverrides.harvestTemperature} does not match checkpoint harvest temp ${saved.harvestTemperature ?? 'profile default'}.`
    );
  }
}

export function writeFileAtomic(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, content, 'utf-8');
  try {
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') {
      // On Windows a browser tab may briefly hold the HTML file open during refresh
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup failure
      }
      fs.writeFileSync(filePath, content, 'utf-8');
      return;
    }
    throw err;
  }
}
