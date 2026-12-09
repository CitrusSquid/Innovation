import {
  runHeadlessBenchmarkMatch,
  type BenchmarkMatchResult,
  type RunBenchmarkMatchOptions,
} from './tdBenchmark';
import type { TDFunnelModel } from './tdNetwork';
import { chooseActionForBackend } from './tdWeights';
import type { AIBackend, AIDecisionTrace, PlayerView, TurnAction } from './types';

export type AIWorkerRequest =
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

self.onmessage = (event: MessageEvent<AIWorkerRequest>) => {
  const req = event.data;
  try {
    if (req.type === 'run_match') {
      const result = runHeadlessBenchmarkMatch({
        ...req.options,
        onTurnProgress: (turn) => {
          const msg: AIWorkerResponse = { type: 'match_progress', id: req.id, turn };
          self.postMessage(msg);
        },
      });
      const done: AIWorkerResponse = { type: 'match_done', id: req.id, result };
      self.postMessage(done);
      return;
    }

    if (req.type === 'choose_action') {
      const trace = req.trace;
      const action = chooseActionForBackend(
        req.view,
        req.backend,
        trace,
        undefined,
        req.overrideModel
      );
      const done: AIWorkerResponse = { type: 'action_done', id: req.id, action, trace };
      self.postMessage(done);
    }
  } catch (err) {
    const resp: AIWorkerResponse = {
      type: 'error',
      id: req.id,
      message: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(resp);
  }
};
