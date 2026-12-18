import AIWorker from '../engine/ai.worker?worker&inline';
import type { AIWorkerRequest, AIWorkerResponse } from '../engine/ai.worker';
import {
  runHeadlessBenchmarkMatchAsync,
  type BenchmarkMatchResult,
  type RunBenchmarkMatchOptions,
} from '../engine/tdBenchmark';
import {
  evaluateFairPlayAssist,
  evaluatePerspectiveAllPlayers,
  evaluateTrueAllPlayers,
  evaluateTrueWinProb,
  replayMatchTurnStates,
  type LiveAssistResult,
  type MatchEvalPoint,
} from '../engine/tdEval';
import { getTDInputSize } from '../engine/tdFeatures';
import { createForwardWorkspace, type TDFunnelModel } from '../engine/tdNetwork';
import {
  chooseActionForBackend,
  getActiveTDModel,
  getAIDifficultyProfile,
} from '../engine/tdWeights';
import type {
  AIBackend,
  AIDecisionTrace,
  GameState,
  GameVariant,
  MatchHistory,
  PlayerView,
  TurnAction,
} from '../engine/types';

function spawnAIWorker(): Worker | null {
  try {
    if (typeof Worker === 'undefined') return null;
    return new AIWorker();
  } catch {
    return null;
  }
}

export interface ArenaMatchRunner {
  runMatch: (
    options: Omit<RunBenchmarkMatchOptions, 'onTurnProgress'>,
    onTurnProgress?: (turn: number) => void
  ) => Promise<BenchmarkMatchResult | null>;
  terminate: () => void;
}

/**
 * Runs AI Arena matches off the main UI thread via an inline Web Worker so Expert TD
 * never freezes the UI. Transfers each variant's active weights once per change instead
 * of bundling a second copy of the JSON weight files inside the worker.
 */
export function createArenaMatchRunner(): ArenaMatchRunner {
  let worker: Worker | null = spawnAIWorker();
  let respawnsRemaining = 2;
  let cancelled = false;
  let nextId = 1;
  let sentModels: Partial<Record<GameVariant, TDFunnelModel>> = {};
  const inflight = new Map<
    number,
    {
      resolve: (res: BenchmarkMatchResult | null) => void;
      reject: (err: unknown) => void;
      onTurnProgress?: (turn: number) => void;
    }
  >();

  const attachWorker = (w: Worker) => {
    w.onmessage = (event: MessageEvent<AIWorkerResponse>) => {
      const msg = event.data;
      const entry = inflight.get(msg.id);
      if (!entry) return;
      if (msg.type === 'match_progress') {
        entry.onTurnProgress?.(msg.turn);
        return;
      }
      inflight.delete(msg.id);
      if (msg.type === 'match_done') {
        entry.resolve(cancelled ? null : msg.result);
        return;
      }
      if (msg.type === 'error') {
        entry.reject(new Error(msg.message));
      }
    };
    w.onerror = () => {
      const pending = Array.from(inflight.entries());
      inflight.clear();
      sentModels = {};
      worker?.terminate();
      worker = null;
      if (!cancelled && respawnsRemaining > 0) {
        respawnsRemaining -= 1;
        const replacement = spawnAIWorker();
        if (replacement) {
          worker = replacement;
          attachWorker(replacement);
        }
      }
      for (const [, entry] of pending) {
        entry.reject(new Error('AI Worker failed'));
      }
    };
  };

  if (worker) {
    attachWorker(worker);
  }

  return {
    async runMatch(options, onTurnProgress) {
      if (cancelled) return null;
      if (worker) {
        const id = nextId++;
        try {
          const model = options.modelOverride ?? getActiveTDModel(options.variant);
          let payloadOptions = options;
          let sentNewModel = false;
          if (model && sentModels[options.variant] === model) {
            // Worker already cached this model instance; omit redundant cloning.
            const { modelOverride: _omitted, ...rest } = options;
            payloadOptions = rest;
          } else if (model) {
            sentNewModel = true;
            payloadOptions = { ...options, modelOverride: model };
          }
          return await new Promise<BenchmarkMatchResult | null>((resolve, reject) => {
            inflight.set(id, { resolve, reject, onTurnProgress });
            const req: AIWorkerRequest = { type: 'run_match', id, options: payloadOptions };
            try {
              worker!.postMessage(req);
              if (sentNewModel && model) {
                sentModels[options.variant] = model;
              }
            } catch (postErr) {
              inflight.delete(id);
              reject(postErr);
            }
          });
        } catch {
          if (cancelled) return null;
          // Fall through to async fallback
        }
      }
      return runHeadlessBenchmarkMatchAsync(
        { ...options, onTurnProgress },
        () => cancelled
      );
    },
    terminate() {
      cancelled = true;
      sentModels = {};
      for (const [, entry] of inflight) {
        entry.resolve(null);
      }
      inflight.clear();
      if (worker) {
        worker.terminate();
        worker = null;
      }
    },
  };
}

let sharedGameplayWorker: Worker | null | undefined;
let sharedRespawnsRemaining = 2;
let sharedSentModels: Partial<Record<GameVariant, TDFunnelModel>> = {};
let sharedNextId = 1;
const sharedInflight = new Map<
  number,
  {
    resolve: (res: { action: TurnAction; trace?: AIDecisionTrace }) => void;
    reject: (err: unknown) => void;
  }
>();

function getSharedGameplayWorker(): Worker | null {
  if (sharedGameplayWorker !== undefined) return sharedGameplayWorker;
  const w = spawnAIWorker();
  if (!w) {
    sharedGameplayWorker = null;
    return null;
  }
  w.onmessage = (event: MessageEvent<AIWorkerResponse>) => {
    const msg = event.data;
    if (msg.type !== 'action_done' && msg.type !== 'error') return;
    const entry = sharedInflight.get(msg.id);
    if (!entry) return;
    sharedInflight.delete(msg.id);
    if (msg.type === 'action_done') {
      entry.resolve({ action: msg.action, trace: msg.trace });
    } else {
      entry.reject(new Error(msg.message));
    }
  };
  w.onerror = () => {
    const pending = Array.from(sharedInflight.values());
    sharedInflight.clear();
    sharedSentModels = {};
    w.terminate();
    if (sharedRespawnsRemaining > 0) {
      sharedRespawnsRemaining -= 1;
      sharedGameplayWorker = undefined;
    } else {
      sharedGameplayWorker = null;
    }
    for (const p of pending) p.reject(new Error('AI Worker failed'));
  };
  sharedGameplayWorker = w;
  return w;
}

/**
 * Evaluates a single live-game AI move off the main UI thread when Web Workers are available,
 * sending each variant's active model once per weight change and copying trace fields back.
 */
export async function chooseActionForBackendAsync(
  view: PlayerView,
  backend?: AIBackend,
  traceOut?: AIDecisionTrace
): Promise<TurnAction> {
  const worker = getSharedGameplayWorker();
  const profile = getAIDifficultyProfile(backend);
  const activeModel = profile.isTD ? getActiveTDModel(view.variant) : undefined;

  if (worker) {
    const id = sharedNextId++;
    try {
      const modelToSend =
        activeModel && sharedSentModels[view.variant] !== activeModel ? activeModel : undefined;

      const { action, trace } = await new Promise<{
        action: TurnAction;
        trace?: AIDecisionTrace;
      }>((resolve, reject) => {
        sharedInflight.set(id, { resolve, reject });
        const req: AIWorkerRequest = {
          type: 'choose_action',
          id,
          view,
          backend,
          trace: traceOut ? { ...traceOut, candidates: [] } : undefined,
          overrideModel: modelToSend,
        };
        try {
          worker.postMessage(req);
          if (modelToSend && activeModel) {
            sharedSentModels[view.variant] = activeModel;
          }
        } catch (postErr) {
          sharedInflight.delete(id);
          reject(postErr);
        }
      });
      if (traceOut && trace) {
        Object.assign(traceOut, trace);
      }
      return action;
    } catch {
      // Fall back to synchronous call below
    }
  }

  return chooseActionForBackend(view, backend, traceOut, undefined, activeModel);
}

export interface AssistEvaluator {
  evaluate: (params: {
    view: PlayerView;
    includeTrue: boolean;
    trueState?: GameState;
  }) => Promise<LiveAssistResult | null>;
  terminate: () => void;
}

/**
 * Dedicated coalescing Web Worker client for live AI Engine Assistance.
 * Maintains at most 1 in-flight request + 1 pending latest request so fast AI vs AI
 * turns never queue a backlog.
 */
export function createAssistEvaluator(): AssistEvaluator {
  let worker: Worker | null = spawnAIWorker();
  let respawnsRemaining = 2;
  let sentModels: Partial<Record<GameVariant, TDFunnelModel>> = {};
  let nextId = 1;
  let disposed = false;
  let fallbackBusy = false;

  let inflight: {
    id: number;
    resolve: (res: LiveAssistResult | null) => void;
    reject: (err: unknown) => void;
  } | null = null;

  let pending: {
    view: PlayerView;
    includeTrue: boolean;
    trueState?: GameState;
    resolve: (res: LiveAssistResult | null) => void;
    reject: (err: unknown) => void;
  } | null = null;

  const dispatchNext = () => {
    if (disposed || inflight || fallbackBusy || !pending) return;
    const job = pending;
    pending = null;
    const id = nextId++;
    const activeModel = getActiveTDModel(job.view.variant);

    if (worker) {
      const modelToSend = sentModels[job.view.variant] !== activeModel ? activeModel : undefined;
      inflight = { id, resolve: job.resolve, reject: job.reject };
      const req: AIWorkerRequest = {
        type: 'eval_assist',
        id,
        view: job.view,
        includeTrue: job.includeTrue,
        trueState: job.includeTrue ? job.trueState : undefined,
        overrideModel: modelToSend,
      };
      try {
        worker.postMessage(req);
        if (modelToSend) {
          sentModels[job.view.variant] = activeModel;
        }
        return;
      } catch {
        inflight = null;
      }
    }

    // Main-thread async fallback
    fallbackBusy = true;
    window.setTimeout(() => {
      if (disposed) {
        fallbackBusy = false;
        job.resolve(null);
        return;
      }
      try {
        const res = evaluateFairPlayAssist(job.view, activeModel);
        if (job.includeTrue && job.trueState) {
          res.trueWinProb = evaluateTrueWinProb(job.trueState, job.view.viewerId, activeModel);
        }
        job.resolve(res);
      } catch (err) {
        job.reject(err);
      } finally {
        fallbackBusy = false;
        dispatchNext();
      }
    }, 0);
  };

  const attachWorker = (w: Worker) => {
    w.onmessage = (event: MessageEvent<AIWorkerResponse>) => {
      const msg = event.data;
      if (msg.type !== 'assist_done' && msg.type !== 'error') return;
      if (!inflight || inflight.id !== msg.id) return;
      const current = inflight;
      inflight = null;
      if (msg.type === 'assist_done') {
        current.resolve(disposed ? null : msg.result);
      } else {
        current.reject(new Error(msg.message));
      }
      dispatchNext();
    };
    w.onerror = () => {
      const current = inflight;
      inflight = null;
      sentModels = {};
      w.terminate();
      worker = null;
      if (!disposed && respawnsRemaining > 0) {
        respawnsRemaining -= 1;
        const replacement = spawnAIWorker();
        if (replacement) {
          worker = replacement;
          attachWorker(replacement);
        }
      }
      if (current) {
        current.reject(new Error('Assist Worker failed'));
      }
      dispatchNext();
    };
  };

  if (worker) {
    attachWorker(worker);
  }

  return {
    evaluate({ view, includeTrue, trueState }) {
      if (disposed) return Promise.resolve(null);
      return new Promise<LiveAssistResult | null>((resolve, reject) => {
        if (pending) {
          pending.resolve(null);
        }
        pending = { view, includeTrue, trueState, resolve, reject };
        dispatchNext();
      });
    },
    terminate() {
      disposed = true;
      if (pending) {
        pending.resolve(null);
        pending = null;
      }
      if (inflight) {
        inflight.resolve(null);
        inflight = null;
      }
      if (worker) {
        worker.terminate();
        worker = null;
      }
    },
  };
}

export interface MatchEvalRunner {
  run: (
    matchHistory: MatchHistory,
    mode: 'true' | 'perspective',
    callbacks: {
      onInit?: (totalPoints: number) => void;
      onPoint: (index: number, point: MatchEvalPoint) => void;
      onDone: () => void;
      onError?: (err: Error) => void;
    }
  ) => void;
  cancel: () => void;
}

/**
 * Progressive off-thread runner for End-of-Game Eval Graphs.
 * Terminates the active worker immediately on cancel so switching views or leaving
 * the victory screen stops computation cleanly.
 */
export function createMatchEvalRunner(): MatchEvalRunner {
  let worker: Worker | null = null;
  let activeRunId = 0;

  const stopWorker = () => {
    activeRunId += 1;
    if (worker) {
      worker.terminate();
      worker = null;
    }
  };

  return {
    run(matchHistory, mode, callbacks) {
      stopWorker();
      const runId = activeRunId;
      const model = getActiveTDModel(matchHistory.variant);

      const spawned = spawnAIWorker();
      if (spawned) {
        worker = spawned;
        spawned.onmessage = (event: MessageEvent<AIWorkerResponse>) => {
          if (runId !== activeRunId) return;
          const msg = event.data;
          if (msg.id !== runId) return;
          if (msg.type === 'eval_graph_init') {
            callbacks.onInit?.(msg.totalPoints);
          } else if (msg.type === 'eval_graph_point') {
            callbacks.onPoint(msg.index, msg.point);
          } else if (msg.type === 'eval_graph_done') {
            stopWorker();
            callbacks.onDone();
          } else if (msg.type === 'error') {
            stopWorker();
            callbacks.onError?.(new Error(msg.message));
          }
        };
        spawned.onerror = () => {
          if (runId !== activeRunId) return;
          stopWorker();
          callbacks.onError?.(new Error('Eval Graph worker failed'));
        };
        const req: AIWorkerRequest = {
          type: 'eval_match_graph',
          id: runId,
          matchHistory,
          mode,
          overrideModel: model,
        };
        try {
          spawned.postMessage(req);
        } catch (err) {
          stopWorker();
          callbacks.onError?.(err instanceof Error ? err : new Error(String(err)));
        }
        return;
      }

      // Chunked setTimeout fallback when Web Workers are unavailable
      try {
        const snapshots = replayMatchTurnStates(matchHistory);
        callbacks.onInit?.(snapshots.length);
        const featureBuf = new Float32Array(getTDInputSize(matchHistory.variant));
        const ws = createForwardWorkspace(model.outputSize, model.inputSize);
        let idx = 0;

        const stepChunk = () => {
          if (runId !== activeRunId) return;
          if (idx >= snapshots.length) {
            callbacks.onDone();
            return;
          }
          const snap = snapshots[idx];
          let point: MatchEvalPoint;
          if (mode === 'true') {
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
          callbacks.onPoint(idx, point);
          idx += 1;
          window.setTimeout(stepChunk, 0);
        };
        window.setTimeout(stepChunk, 0);
      } catch (err) {
        callbacks.onError?.(err instanceof Error ? err : new Error(String(err)));
      }
    },
    cancel() {
      stopWorker();
    },
  };
}
