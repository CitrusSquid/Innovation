import { parentPort } from 'node:worker_threads';
import {
  harvestDrawSnapshotsFromMatch,
  runPairedCounterfactualRollout,
  type CounterfactualSnapshot,
  type PairedSwapOutcome,
  type PairedSwapTask,
} from '../src/engine/cardCounterfactual';
import { getTDInputSize } from '../src/engine/tdFeatures';
import {
  createForwardWorkspace,
  hydrateTDModel,
  type TDFunnelModel,
  type TDForwardWorkspace,
  type TDVariantWeights,
} from '../src/engine/tdNetwork';
import type { CanonicalAIBackend } from '../src/engine/tdProfiles';
import type { Age, GameVariant } from '../src/engine/types';

export type RankCardsWorkerTask =
  | {
      id: number;
      kind: 'harvest';
      variant: GameVariant;
      aiBackend: CanonicalAIBackend;
      seeds: number[];
      targetAges: Age[];
      maxCapturesPerMatchByAge: Partial<Record<Age, number>>;
      maxTurns: number;
      temperature?: number;
      modelWeights?: TDVariantWeights;
    }
  | {
      id: number;
      kind: 'rollout';
      variant: GameVariant;
      aiBackend: CanonicalAIBackend;
      maxTurns: number;
      temperature?: number;
      modelWeights?: TDVariantWeights;
      groups: Array<{
        snapshot: CounterfactualSnapshot;
        pairs: PairedSwapTask[];
      }>;
    };

export type RankCardsWorkerResponse =
  | {
      id: number;
      kind: 'harvest';
      snapshots: CounterfactualSnapshot[];
      gamesPlayed: number;
    }
  | {
      id: number;
      kind: 'rollout';
      outcomes: PairedSwapOutcome[];
    };

const hydratedModelCache = new Map<string, TDFunnelModel>();
const workspaceCache = new Map<
  GameVariant,
  { featureBuf: Float32Array; workspace: TDForwardWorkspace }
>();

function getOrHydrateModel(weights: TDVariantWeights): TDFunnelModel {
  const key = `${weights.variant}|${weights.activation}|${weights.trainedAt}|${weights.warmstartGames}|${weights.trainedGames}|${weights.w1[0] ?? 0}|${weights.w2[0] ?? 0}|${weights.w3[0] ?? 0}|${weights.b3[0] ?? 0}`;
  let cached = hydratedModelCache.get(key);
  if (!cached) {
    if (hydratedModelCache.size > 16) {
      hydratedModelCache.clear();
    }
    cached = hydrateTDModel(weights);
    hydratedModelCache.set(key, cached);
  }
  return cached;
}

function getVariantWorkspace(variant: GameVariant): {
  featureBuf: Float32Array;
  workspace: TDForwardWorkspace;
} {
  let cached = workspaceCache.get(variant);
  if (!cached) {
    const inputSize = getTDInputSize(variant);
    cached = {
      featureBuf: new Float32Array(inputSize),
      workspace: createForwardWorkspace(variant === '1v1v1' ? 3 : 2, inputSize),
    };
    workspaceCache.set(variant, cached);
  }
  return cached;
}

if (parentPort) {
  parentPort.on('message', (req: RankCardsWorkerTask) => {
    const modelOverride = req.modelWeights
      ? getOrHydrateModel(req.modelWeights)
      : undefined;
    const { featureBuf, workspace } = getVariantWorkspace(req.variant);

    if (req.kind === 'harvest') {
      const snapshots: CounterfactualSnapshot[] = [];
      for (const seed of req.seeds) {
        const captured = harvestDrawSnapshotsFromMatch({
          variant: req.variant,
          aiBackend: req.aiBackend,
          seed,
          targetAges: req.targetAges,
          maxCapturesPerMatchByAge: req.maxCapturesPerMatchByAge,
          maxTurns: req.maxTurns,
          temperature: req.temperature,
          modelOverride,
          featureBuf,
          workspace,
        });
        for (const snap of captured) {
          snapshots.push(snap);
        }
      }
      const resp: RankCardsWorkerResponse = {
        id: req.id,
        kind: 'harvest',
        snapshots,
        gamesPlayed: req.seeds.length,
      };
      parentPort!.postMessage(resp);
      return;
    }

    const outcomes: PairedSwapOutcome[] = [];
    for (const group of req.groups) {
      for (const pair of group.pairs) {
        outcomes.push(
          runPairedCounterfactualRollout(group.snapshot, pair, {
            aiBackend: req.aiBackend,
            maxTurns: req.maxTurns,
            temperature: req.temperature,
            modelOverride,
            featureBuf,
            workspace,
          })
        );
      }
    }
    const resp: RankCardsWorkerResponse = {
      id: req.id,
      kind: 'rollout',
      outcomes,
    };
    parentPort!.postMessage(resp);
  });
}
