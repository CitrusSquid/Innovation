import { parentPort } from 'node:worker_threads';
import {
  hydrateTDModel,
  type TDFunnelModel,
  type TDVariantWeights,
} from '../src/engine/tdNetwork';
import {
  runHeadlessBenchmarkMatch,
  type BenchmarkMatchResult,
} from '../src/engine/tdBenchmark';
import type { CanonicalAIBackend } from '../src/engine/tdWeights';
import type { GameVariant } from '../src/engine/types';

export interface BenchWorkerTask {
  id: number;
  variant: GameVariant;
  matches: Array<{
    matchIndex: number;
    seed: number;
    playerNames: string[];
    playerAIBackends: CanonicalAIBackend[];
    modelWeightsBySeat?: Array<TDVariantWeights | undefined>;
    captureFinalState?: boolean;
  }>;
  modelWeights?: TDVariantWeights;
}

export interface BenchWorkerResponse {
  id: number;
  results: BenchmarkMatchResult[];
}

const hydratedModelCache = new Map<string, TDFunnelModel>();

function getOrHydrateModel(weights: TDVariantWeights): TDFunnelModel {
  const key = `${weights.variant}|${weights.activation}|${weights.trainedAt}|${weights.warmstartGames}|${weights.trainedGames}|${weights.w1[0] ?? 0}|${weights.w2[0] ?? 0}|${weights.w3[0] ?? 0}|${weights.b3[0] ?? 0}`;
  let cached = hydratedModelCache.get(key);
  if (!cached) {
    if (hydratedModelCache.size > 24) {
      hydratedModelCache.clear();
    }
    cached = hydrateTDModel(weights);
    hydratedModelCache.set(key, cached);
  }
  return cached;
}

if (parentPort) {
  parentPort.on('message', (req: BenchWorkerTask) => {
    const modelOverride = req.modelWeights ? getOrHydrateModel(req.modelWeights) : undefined;
    const results = req.matches.map((m) =>
      runHeadlessBenchmarkMatch({
        matchIndex: m.matchIndex,
        variant: req.variant,
        playerNames: m.playerNames,
        playerAIBackends: m.playerAIBackends,
        seed: m.seed,
        modelOverride,
        modelOverridesBySeat: m.modelWeightsBySeat?.map((w) =>
          w ? getOrHydrateModel(w) : undefined
        ),
        captureFinalState: m.captureFinalState,
      })
    );
    const resp: BenchWorkerResponse = { id: req.id, results };
    parentPort!.postMessage(resp);
  });
}
