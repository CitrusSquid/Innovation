import { applyAction, createGame } from './engine';
import {
  extractTDFeaturesFromState,
  getTDFeatureDescriptors,
  getTDInputSize,
  type TDFeatureDescriptor,
} from './tdFeatures';
import { projectPlayerView } from './playerView';
import { createForwardWorkspace } from './tdNetwork';
import { chooseActionForBackend, type CanonicalAIBackend } from './tdWeights';
import type { GameVariant } from './types';

export type FeatureSlotStatus = 'always_zero' | 'constant_nonzero' | 'active';

export interface FeatureSlotUsage extends TDFeatureDescriptor {
  samples: number;
  nonZeroCount: number;
  nonZeroRate: number;
  min: number;
  max: number;
  mean: number;
  status: FeatureSlotStatus;
}

export interface BlockUsageSummary {
  total: number;
  active: number;
  alwaysZero: number;
  constantNonZero: number;
}

export interface VariantFeatureAuditResult {
  variant: GameVariant;
  inputSize: number;
  games: number;
  totalSamples: number;
  avgTurns: number;
  slots: FeatureSlotUsage[];
  alwaysZero: FeatureSlotUsage[];
  constantNonZero: FeatureSlotUsage[];
  nonCardAlwaysZero: FeatureSlotUsage[];
  blockSummary: Record<string, BlockUsageSummary>;
}

export interface FeatureAuditSummary {
  perVariant: VariantFeatureAuditResult[];
}

export interface FeatureAuditOptions {
  variants?: GameVariant[];
  gamesPerVariant?: number;
  backend?: CanonicalAIBackend | 'mixed';
  seed?: number;
  maxTurns?: number;
}

function makeSeededRng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function classifySlotStatus(nonZeroCount: number, min: number, max: number): FeatureSlotStatus {
  if (nonZeroCount === 0) return 'always_zero';
  if (Math.abs(max - min) < 1e-7) return 'constant_nonzero';
  return 'active';
}

/**
 * Simulates games across the requested variants and records per-slot empirical
 * activation stats for every compact per-variant v4 TD input feature.
 */
export function auditTDFeatureUsage(opts: FeatureAuditOptions = {}): FeatureAuditSummary {
  const variants: GameVariant[] = opts.variants ?? ['1v1', '1v1v1', '2v2'];
  const gamesPerVariant = Math.max(1, opts.gamesPerVariant ?? 30);
  const backendMode = opts.backend ?? 'mixed';
  const baseSeed = opts.seed ?? 202611;
  const maxTurns = opts.maxTurns ?? 450;

  const perVariant: VariantFeatureAuditResult[] = [];

  for (let vIdx = 0; vIdx < variants.length; vIdx++) {
    const variant = variants[vIdx];
    const inputSize = getTDInputSize(variant);
    const descriptors = getTDFeatureDescriptors(variant);
    if (descriptors.length !== inputSize) {
      throw new Error(`Descriptor count mismatch for ${variant}: ${descriptors.length} vs ${inputSize}`);
    }

    const seatCount = variant === '1v1' ? 2 : variant === '1v1v1' ? 3 : 4;
    const nonZeroCount = new Int32Array(inputSize);
    const minVal = new Float64Array(inputSize).fill(Infinity);
    const maxVal = new Float64Array(inputSize).fill(-Infinity);
    const sumVal = new Float64Array(inputSize);

    let totalSamples = 0;
    let totalTurns = 0;
    const featBuf = new Float32Array(inputSize);
    const ws = createForwardWorkspace(variant === '1v1v1' ? 3 : 2, inputSize);

    const recordVector = (vec: Float32Array) => {
      totalSamples += 1;
      for (let i = 0; i < inputSize; i++) {
        const val = vec[i];
        if (val !== 0) nonZeroCount[i] += 1;
        if (val < minVal[i]) minVal[i] = val;
        if (val > maxVal[i]) maxVal[i] = val;
        sumVal[i] += val;
      }
    };

    for (let g = 0; g < gamesPerVariant; g++) {
      const seed = baseSeed + vIdx * 10000 + g * 37;
      const rng = makeSeededRng(seed + 7919);

      const playerAIBackends: CanonicalAIBackend[] = Array.from({ length: seatCount }, (_, s) => {
        if (backendMode !== 'mixed') return backendMode;
        if (g % 3 === 0) return 'heuristic';
        if (g % 3 === 1) return s % 2 === 0 ? 'td_medium' : 'heuristic';
        return 'td_medium';
      });

      let state = createGame({
        variant,
        controlMode: 'vs_ai',
        playerNames: Array.from({ length: seatCount }, (_, s) => `Bot ${s + 1}`),
        playerIsAI: Array.from({ length: seatCount }, () => true),
        playerAIBackends,
        seed,
        fastSimulation: true,
      });

      let steps = 0;
      while (state.phase !== 'gameover' && state.turnNumber <= maxTurns && steps < 4000) {
        steps += 1;
        const actorId =
          state.pendingPrompts[0]?.playerId ?? state.players[state.currentPlayerIndex]?.id;
        const actor = state.players.find((p) => p.id === actorId);
        if (!actor) break;

        if (state.phase === 'playing') {
          extractTDFeaturesFromState(state, actor.id, featBuf);
          recordVector(featBuf);

          if (state.pendingPrompts.length === 0) {
            const actorIdx = state.players.findIndex((p) => p.id === actor.id);
            const observer = state.players[(actorIdx + 1) % seatCount];
            if (observer && observer.id !== actor.id && !observer.eliminated) {
              extractTDFeaturesFromState(state, observer.id, featBuf);
              recordVector(featBuf);
            }
          }
        }

        const view = projectPlayerView(state, actor.id);
        const action = chooseActionForBackend(view, actor.aiBackend, undefined, {
          rng,
          featureBuf: featBuf,
          workspace: ws,
        });
        state = applyAction(state, action, { mutateInPlace: true });
      }

      totalTurns += state.turnNumber;
    }

    const slots: FeatureSlotUsage[] = descriptors.map((desc) => {
      const i = desc.index;
      const nz = nonZeroCount[i];
      const mn = totalSamples > 0 ? minVal[i] : 0;
      const mx = totalSamples > 0 ? maxVal[i] : 0;
      return {
        ...desc,
        samples: totalSamples,
        nonZeroCount: nz,
        nonZeroRate: totalSamples > 0 ? nz / totalSamples : 0,
        min: mn,
        max: mx,
        mean: totalSamples > 0 ? sumVal[i] / totalSamples : 0,
        status: classifySlotStatus(nz, mn, mx),
      };
    });

    const blockSummary: Record<string, BlockUsageSummary> = {};
    for (const s of slots) {
      if (!blockSummary[s.block]) {
        blockSummary[s.block] = { total: 0, active: 0, alwaysZero: 0, constantNonZero: 0 };
      }
      const b = blockSummary[s.block];
      b.total += 1;
      if (s.status === 'active') b.active += 1;
      else if (s.status === 'always_zero') b.alwaysZero += 1;
      else b.constantNonZero += 1;
    }

    const alwaysZero = slots.filter((s) => s.status === 'always_zero');
    const constantNonZero = slots.filter((s) => s.status === 'constant_nonzero');
    const nonCardAlwaysZero = alwaysZero.filter((s) => !s.block.startsWith('E'));

    perVariant.push({
      variant,
      inputSize,
      games: gamesPerVariant,
      totalSamples,
      avgTurns: gamesPerVariant > 0 ? totalTurns / gamesPerVariant : 0,
      slots,
      alwaysZero,
      constantNonZero,
      nonCardAlwaysZero,
      blockSummary,
    });
  }

  return { perVariant };
}

export function formatFeatureAuditReport(summary: FeatureAuditSummary): string {
  const lines: string[] = ['=== TD Feature Usage Audit (Compact Per-Variant v4) ==='];

  for (const vr of summary.perVariant) {
    lines.push('');
    lines.push(
      `[${vr.variant}] inputSize=${vr.inputSize} | games=${vr.games} | samples=${vr.totalSamples} | avgTurns=${vr.avgTurns.toFixed(1)} | nonCardZero=${vr.nonCardAlwaysZero.length} | cardZero=${vr.alwaysZero.length - vr.nonCardAlwaysZero.length} | constantNonZero=${vr.constantNonZero.length}`
    );
    lines.push('  Block breakdown:');
    for (const [block, stats] of Object.entries(vr.blockSummary)) {
      lines.push(
        `    ${block.padEnd(3)} total=${String(stats.total).padStart(3)} | active=${String(stats.active).padStart(3)} | zero=${String(stats.alwaysZero).padStart(3)} | const=${String(stats.constantNonZero).padStart(2)}`
      );
    }

    if (vr.constantNonZero.length > 0) {
      lines.push('  Constant non-zero slots:');
      for (const s of vr.constantNonZero) {
        lines.push(`    [${s.index}] ${s.block} ${s.name} = ${s.min.toFixed(4)}`);
      }
    } else {
      lines.push('  Constant non-zero slots: none');
    }

    if (vr.nonCardAlwaysZero.length > 0) {
      lines.push('  Always-zero non-card slots:');
      for (const s of vr.nonCardAlwaysZero) {
        lines.push(`    [${s.index}] ${s.block} ${s.name}`);
      }
    } else {
      lines.push('  Always-zero non-card slots: none');
    }

    const cardZeros = vr.alwaysZero.filter((s) => s.block.startsWith('E'));
    if (cardZeros.length > 0) {
      lines.push(`  Rare unseen Block-E card slots (${cardZeros.length}): ${cardZeros.slice(0, 12).map((s) => `[${s.index}] ${s.name}`).join(', ')}${cardZeros.length > 12 ? ` ... (+${cardZeros.length - 12} more)` : ''}`);
    }
  }

  return lines.join('\n');
}
