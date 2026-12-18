import {
  runHeadlessBenchmarkMatchWithModel,
  type BenchmarkMatchResult,
  type RunBenchmarkMatchOptions,
} from './tdBenchmarkCore';
import {
  evaluateFairPlayAssist,
  evaluatePerspectiveAllPlayers,
  evaluateTrueAllPlayers,
  evaluateTrueWinProb,
  replayMatchTurnStates,
  type LiveAssistResult,
  type MatchEvalPoint,
} from './tdEval';
import { getTDInputSize } from './tdFeatures';
import { createForwardWorkspace, type TDFunnelModel } from './tdNetwork';
import { chooseActionWithOptionalModel } from './tdProfiles';
import type {
  AIBackend,
  AIDecisionTrace,
  GameState,
  GameVariant,
  MatchHistory,
  PlayerView,
  TurnAction,
} from './types';

export type AIWorkerRequest =
  | {
      type: 'set_model';
      variant: GameVariant;
      model: TDFunnelModel;
    }
  | {
      type: 'run_match';
      id: number;
      options: Omit<RunBenchmarkMatchOptions, 'onTurnProgress'>;
    }
  | {
      type: 'choose_action';
      id: number;
      view: PlayerView;
      backend?: AIBackend;
      trace?: AIDecisionTrace;
      overrideModel?: TDFunnelModel;
    }
  | {
      type: 'eval_assist';
      id: number;
      view: PlayerView;
      includeTrue: boolean;
      trueState?: GameState;
      overrideModel?: TDFunnelModel;
    }
  | {
      type: 'eval_match_graph';
      id: number;
      matchHistory: MatchHistory;
      mode: 'true' | 'perspective';
      overrideModel?: TDFunnelModel;
    };

export type AIWorkerResponse =
  | {
      type: 'match_progress';
      id: number;
      turn: number;
    }
  | {
      type: 'match_done';
      id: number;
      result: BenchmarkMatchResult;
    }
  | {
      type: 'action_done';
      id: number;
      action: TurnAction;
      trace?: AIDecisionTrace;
    }
  | {
      type: 'assist_done';
      id: number;
      result: LiveAssistResult;
    }
  | {
      type: 'eval_graph_init';
      id: number;
      totalPoints: number;
    }
  | {
      type: 'eval_graph_point';
      id: number;
      index: number;
      point: MatchEvalPoint;
    }
  | {
      type: 'eval_graph_done';
      id: number;
    }
  | {
      type: 'error';
      id: number;
      message: string;
    };

const cachedModels: Partial<Record<GameVariant, TDFunnelModel>> = {};

self.onmessage = (event: MessageEvent<AIWorkerRequest>) => {
  const req = event.data;
  try {
    if (req.type === 'set_model') {
      cachedModels[req.variant] = req.model;
      return;
    }

    if (req.type === 'run_match') {
      if (req.options.modelOverride) {
        cachedModels[req.options.variant] = req.options.modelOverride;
      }
      const result = runHeadlessBenchmarkMatchWithModel(
        {
          ...req.options,
          onTurnProgress: (turn) => {
            const msg: AIWorkerResponse = { type: 'match_progress', id: req.id, turn };
            self.postMessage(msg);
          },
        },
        (variant) => cachedModels[variant]
      );
      const done: AIWorkerResponse = { type: 'match_done', id: req.id, result };
      self.postMessage(done);
      return;
    }

    if (req.type === 'choose_action') {
      if (req.overrideModel) {
        cachedModels[req.view.variant] = req.overrideModel;
      }
      const model = req.overrideModel ?? cachedModels[req.view.variant];
      const trace = req.trace;
      const action = chooseActionWithOptionalModel(req.view, req.backend, model, trace);
      const done: AIWorkerResponse = { type: 'action_done', id: req.id, action, trace };
      self.postMessage(done);
      return;
    }

    if (req.type === 'eval_assist') {
      if (req.overrideModel) {
        cachedModels[req.view.variant] = req.overrideModel;
      }
      const model = req.overrideModel ?? cachedModels[req.view.variant];
      if (!model) {
        throw new Error(`No TD model loaded for ${req.view.variant}`);
      }
      const featureBuf = new Float32Array(getTDInputSize(req.view.variant));
      const ws = createForwardWorkspace(model.outputSize, model.inputSize);
      const result = evaluateFairPlayAssist(req.view, model, featureBuf, ws);
      if (req.includeTrue && req.trueState) {
        result.trueWinProb = evaluateTrueWinProb(
          req.trueState,
          req.view.viewerId,
          model,
          featureBuf,
          ws
        );
      }
      const done: AIWorkerResponse = { type: 'assist_done', id: req.id, result };
      self.postMessage(done);
      return;
    }

    if (req.type === 'eval_match_graph') {
      const variant = req.matchHistory.variant;
      if (req.overrideModel) {
        cachedModels[variant] = req.overrideModel;
      }
      const model = req.overrideModel ?? cachedModels[variant];
      if (!model) {
        throw new Error(`No TD model loaded for ${variant}`);
      }
      const snapshots = replayMatchTurnStates(req.matchHistory);
      const initMsg: AIWorkerResponse = {
        type: 'eval_graph_init',
        id: req.id,
        totalPoints: snapshots.length,
      };
      self.postMessage(initMsg);

      const featureBuf = new Float32Array(getTDInputSize(variant));
      const ws = createForwardWorkspace(model.outputSize, model.inputSize);

      for (let i = 0; i < snapshots.length; i++) {
        const snap = snapshots[i];
        let point: MatchEvalPoint;
        if (req.mode === 'true') {
          const res = evaluateTrueAllPlayers(snap.state, model, featureBuf, ws);
          point = {
            turn: snap.turn,
            activePlayerId: snap.activePlayerId,
            truePrimaryProb: res.truePrimaryProb,
            trueProbsByPlayer: res.trueProbsByPlayer,
          };
        } else {
          const perspectiveProbs = evaluatePerspectiveAllPlayers(snap.state, model, featureBuf, ws);
          point = {
            turn: snap.turn,
            activePlayerId: snap.activePlayerId,
            truePrimaryProb: 0,
            trueProbsByPlayer: {},
            perspectiveProbsByPlayer: perspectiveProbs,
          };
        }
        const ptMsg: AIWorkerResponse = {
          type: 'eval_graph_point',
          id: req.id,
          index: i,
          point,
        };
        self.postMessage(ptMsg);
      }

      const doneMsg: AIWorkerResponse = { type: 'eval_graph_done', id: req.id };
      self.postMessage(doneMsg);
    }
  } catch (err) {
    const resp: AIWorkerResponse = {
      type: 'error',
      id: 'id' in req ? req.id : -1,
      message: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(resp);
  }
};
