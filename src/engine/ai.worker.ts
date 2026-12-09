import {
  runHeadlessBenchmarkMatchWithModel,
  type BenchmarkMatchResult,
  type RunBenchmarkMatchOptions,
} from './tdBenchmarkCore';
import type { TDFunnelModel } from './tdNetwork';
import { chooseActionWithOptionalModel } from './tdProfiles';
import type { AIBackend, AIDecisionTrace, GameVariant, PlayerView, TurnAction } from './types';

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
