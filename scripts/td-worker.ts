import { parentPort } from 'node:worker_threads';
import { chooseAIAction } from '../src/engine/ai';
import { projectPlayerView } from '../src/engine/playerView';
import { getTDInputSize } from '../src/engine/tdFeatures';
import {
  createForwardWorkspace,
  TD_MAX_HIDDEN_1,
  type TDActivation,
  type TDFunnelModel,
} from '../src/engine/tdNetwork';
import { chooseTDActionWithModel } from '../src/engine/tdPlanner';
import {
  computeTurnExplorationScale,
  getLeagueOpponentConfig,
  getSymmetricChallengerSeats,
  playFastTrainingEpisode,
  type EpisodeResult,
} from '../src/engine/tdTrainer';
import type { GameVariant } from '../src/engine/types';

export interface SerializedModelPayload {
  variant: GameVariant;
  activation: TDActivation;
  inputSize: number;
  hidden1Size: number;
  hidden2Size: number;
  outputSize: number;
  warmstartGames: number;
  trainedGames: number;
  trainedAt: string;
  w1: Float32Array;
  b1: Float32Array;
  w2: Float32Array;
  b2: Float32Array;
  w3: Float32Array;
  b3: Float32Array;
}

export type WorkerJobRequest =
  | {
      id: number;
      mode: 'warmstart';
      variant: GameVariant;
      seeds: number[];
      recordDistill?: boolean;
    }
  | {
      id: number;
      mode: 'td';
      variant: GameVariant;
      seeds: number[];
      gameIndices: number[];
      epsilon: number;
      temperature: number;
      drawSamples: number;
      dogmaSamples: number;
      model: SerializedModelPayload;
      checkpointModel?: SerializedModelPayload;
    }
  | {
      id: number;
      mode: 'eval';
      variant: GameVariant;
      gameIndices: number[];
      seedBase: number;
      model: SerializedModelPayload;
    }
  | {
      id: number;
      mode: 'eval-td';
      variant: GameVariant;
      gameIndices: number[];
      seedBase: number;
      challengerModel: SerializedModelPayload;
      opponentModel: SerializedModelPayload;
    };

export type WorkerJobResponse =
  | {
      id: number;
      mode: 'warmstart' | 'td';
      episodes: Array<{
        seed: number;
        turns: number;
        winnerIds: string[];
        leagueMode?: 'self' | 'heuristic' | 'checkpoint';
        opponentSeatIds?: string[];
        trajectories: Float32Array[][];
        trajectoryTurns?: number[][];
        targets: Float32Array[];
        distillTargets?: Float32Array[][];
        filteredNoOps: number;
      }>;
    }
  | {
      id: number;
      mode: 'eval';
      tdWins: number;
      heuristicWins: number;
      draws: number;
      drawWeightSum: number;
      totalTurns: number;
    }
  | {
      id: number;
      mode: 'eval-td';
      challengerWins: number;
      opponentWins: number;
      draws: number;
      drawWeightSum: number;
      totalTurns: number;
    };

function makeSeededRng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function toRuntimeModel(payload: SerializedModelPayload): TDFunnelModel {
  return {
    ...payload,
  };
}

if (parentPort) {
  const bufCache = new Map<GameVariant, Float32Array>();
  const getFeatBuf = (variant: GameVariant) => {
    let b = bufCache.get(variant);
    if (!b) {
      b = new Float32Array(getTDInputSize(variant));
      bufCache.set(variant, b);
    }
    return b;
  };
  const wsCache = new Map<string, ReturnType<typeof createForwardWorkspace>>();
  const getWs = (
    variant: GameVariant,
    outSize: number,
    inputSize: number,
    hidden1Size = TD_MAX_HIDDEN_1
  ) => {
    const key = `${variant}_${outSize}_${inputSize}_${hidden1Size}`;
    let ws = wsCache.get(key);
    if (!ws) {
      ws = createForwardWorkspace(outSize, inputSize, hidden1Size);
      wsCache.set(key, ws);
    }
    return ws;
  };

  parentPort.on('message', (req: WorkerJobRequest) => {
    const featBuf = getFeatBuf(req.variant);

    if (req.mode === 'warmstart') {
      const episodes = req.seeds.map((seed) => {
        const ep: EpisodeResult = playFastTrainingEpisode(
          req.variant,
          seed,
          (state, actorId) => chooseAIAction(projectPlayerView(state, actorId)),
          true,
          450,
          Boolean(req.recordDistill),
          true
        );
        return {
          seed,
          turns: ep.turns,
          winnerIds: ep.winnerIds,
          trajectories: ep.trajectories,
          ...(ep.trajectoryTurns ? { trajectoryTurns: ep.trajectoryTurns } : {}),
          targets: ep.targets,
          ...(ep.distillTargets ? { distillTargets: ep.distillTargets } : {}),
          filteredNoOps: ep.filteredNoOps,
        };
      });
      const resp: WorkerJobResponse = { id: req.id, mode: 'warmstart', episodes };
      parentPort!.postMessage(resp);
      return;
    }

    if (req.mode === 'td') {
      const model = toRuntimeModel(req.model);
      const ckptModel = req.checkpointModel ? toRuntimeModel(req.checkpointModel) : undefined;
      const ws = getWs(req.variant, model.outputSize, model.inputSize);
      const episodes = req.seeds.map((seed, idx) => {
        const gameIdx = req.gameIndices[idx];
        const league = getLeagueOpponentConfig(req.variant, gameIdx, Boolean(ckptModel));
        const rng = makeSeededRng(seed + 777);
        const ep = playFastTrainingEpisode(
          req.variant,
          seed,
          (state, actorId) => {
            const pv = projectPlayerView(state, actorId);
            if (league.mode === 'heuristic' && league.opponentSeats.has(actorId)) {
              return chooseAIAction(pv);
            }
            if (league.mode === 'checkpoint' && ckptModel && league.opponentSeats.has(actorId)) {
              return chooseTDActionWithModel(pv, ckptModel, undefined, {
                drawSamples: req.drawSamples,
                dogmaSamples: req.dogmaSamples,
                enableOpponentReply: true,
                action2BeamWidth: 0,
                enableOppTwoAction: false,
                temperature: 0.05,
                achieveTemperature: 0.02,
                promptTemperature: 0,
                preserveImmediateWin: true,
                rng,
                featureBuf: featBuf,
                workspace: ws,
              });
            }
            const turnScale = computeTurnExplorationScale(state.turnNumber);
            const effTemp = req.temperature * turnScale;
            return chooseTDActionWithModel(pv, model, undefined, {
              drawSamples: req.drawSamples,
              dogmaSamples: req.dogmaSamples,
              enableOpponentReply: true,
              action2BeamWidth: 0,
              enableOppTwoAction: false,
              epsilon: req.epsilon * turnScale,
              temperature: effTemp,
              achieveTemperature: 0.03,
              promptTemperature: effTemp * 0.35,
              preserveImmediateWin: true,
              rng,
              featureBuf: featBuf,
              workspace: ws,
            });
          },
          true,
          450,
          false,
          true
        );
        return {
          seed,
          turns: ep.turns,
          winnerIds: ep.winnerIds,
          leagueMode: league.mode,
          opponentSeatIds: Array.from(league.opponentSeats),
          trajectories: ep.trajectories,
          ...(ep.trajectoryTurns ? { trajectoryTurns: ep.trajectoryTurns } : {}),
          targets: ep.targets,
          filteredNoOps: ep.filteredNoOps,
        };
      });
      const resp: WorkerJobResponse = { id: req.id, mode: 'td', episodes };
      parentPort!.postMessage(resp);
      return;
    }

    if (req.mode === 'eval') {
      const model = toRuntimeModel(req.model);
      const ws = getWs(req.variant, model.outputSize, model.inputSize);
      const seatCount = req.variant === '1v1v1' ? 3 : req.variant === '2v2' ? 4 : 2;
      let tdWins = 0;
      let heuristicWins = 0;
      let draws = 0;
      let drawWeightSum = 0;
      let totalTurns = 0;

      for (const g of req.gameIndices) {
        const { seed, challengerIds: tdIds } = getSymmetricChallengerSeats(
          req.variant,
          g,
          req.seedBase
        );

        const ep = playFastTrainingEpisode(
          req.variant,
          seed,
          (state, actorId) => {
            const pv = projectPlayerView(state, actorId);
            if (tdIds.has(actorId)) {
              return chooseTDActionWithModel(pv, model, undefined, {
                drawSamples: 6,
                dogmaSamples: 3,
                enableOpponentReply: true,
                action2BeamWidth: 4,
                oppReplySamples: 2,
                enableOppTwoAction: true,
                preserveImmediateWin: true,
                featureBuf: featBuf,
                workspace: ws,
              });
            }
            return chooseAIAction(pv);
          },
          false
        );

        totalTurns += ep.turns;
        if (ep.winnerIds.length === 0) {
          draws += 1;
          drawWeightSum += tdIds.size / seatCount;
        } else if (ep.winnerIds.some((id) => tdIds.has(id))) {
          tdWins += 1;
        } else {
          heuristicWins += 1;
        }
      }

      const resp: WorkerJobResponse = {
        id: req.id,
        mode: 'eval',
        tdWins,
        heuristicWins,
        draws,
        drawWeightSum,
        totalTurns,
      };
      parentPort!.postMessage(resp);
      return;
    }

    if (req.mode === 'eval-td') {
      const challenger = toRuntimeModel(req.challengerModel);
      const opponent = toRuntimeModel(req.opponentModel);
      const maxH1 = Math.max(TD_MAX_HIDDEN_1, challenger.hidden1Size, opponent.hidden1Size);
      const ws = getWs(req.variant, challenger.outputSize, challenger.inputSize, maxH1);
      const seatCount = req.variant === '1v1v1' ? 3 : req.variant === '2v2' ? 4 : 2;
      let challengerWins = 0;
      let opponentWins = 0;
      let draws = 0;
      let drawWeightSum = 0;
      let totalTurns = 0;

      for (const g of req.gameIndices) {
        const { seed, challengerIds } = getSymmetricChallengerSeats(req.variant, g, req.seedBase);
        const ep = playFastTrainingEpisode(
          req.variant,
          seed,
          (state, actorId) => {
            const pv = projectPlayerView(state, actorId);
            const activeModel = challengerIds.has(actorId) ? challenger : opponent;
            return chooseTDActionWithModel(pv, activeModel, undefined, {
              drawSamples: 6,
              dogmaSamples: 3,
              enableOpponentReply: true,
              action2BeamWidth: 4,
              oppReplySamples: 2,
              enableOppTwoAction: true,
              preserveImmediateWin: true,
              featureBuf: featBuf,
              workspace: ws,
            });
          },
          false
        );

        totalTurns += ep.turns;
        if (ep.winnerIds.length === 0) {
          draws += 1;
          drawWeightSum += challengerIds.size / seatCount;
        } else if (ep.winnerIds.some((id) => challengerIds.has(id))) {
          challengerWins += 1;
        } else {
          opponentWins += 1;
        }
      }

      const resp: WorkerJobResponse = {
        id: req.id,
        mode: 'eval-td',
        challengerWins,
        opponentWins,
        draws,
        drawWeightSum,
        totalTurns,
      };
      parentPort!.postMessage(resp);
    }
  });
}
