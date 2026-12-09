import AIWorker from '../engine/ai.worker?worker&inline';
import type { AIWorkerRequest, AIWorkerResponse } from '../engine/ai.worker';
import {
  runHeadlessBenchmarkMatchAsync,
  type BenchmarkMatchResult,
  type RunBenchmarkMatchOptions,
} from '../engine/tdBenchmark';
import type { TDFunnelModel } from '../engine/tdNetwork';
import {
  chooseActionForBackend,
  getActiveTDModel,
  getAIDifficultyProfile,
} from '../engine/tdWeights';
import type { AIBackend, AIDecisionTrace, GameVariant, PlayerView, TurnAction } from '../engine/types';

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
  let cancelled = false;
  let nextId = 1;
  const sentModels: Partial<Record<GameVariant, TDFunnelModel>> = {};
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
      worker?.terminate();
      worker = null;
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
          if (model && sentModels[options.variant] === model) {
            // Worker already cached this model instance; omit redundant cloning.
            const { modelOverride: _omitted, ...rest } = options;
            payloadOptions = rest;
          } else if (model) {
            sentModels[options.variant] = model;
            payloadOptions = { ...options, modelOverride: model };
          }
          return await new Promise<BenchmarkMatchResult | null>((resolve, reject) => {
            inflight.set(id, { resolve, reject, onTurnProgress });
            const req: AIWorkerRequest = { type: 'run_match', id, options: payloadOptions };
            worker!.postMessage(req);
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
    sharedGameplayWorker = null;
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
      let modelToSend: TDFunnelModel | undefined;
      if (activeModel && sharedSentModels[view.variant] !== activeModel) {
        sharedSentModels[view.variant] = activeModel;
        modelToSend = activeModel;
      }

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
        worker.postMessage(req);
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
