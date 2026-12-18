import bundled1v1Json from '../data/tdWeights.1v1.json';
import bundled1v1v1Json from '../data/tdWeights.1v1v1.json';
import bundled2v2Json from '../data/tdWeights.2v2.json';
import { chooseAIAction } from './ai';
import {
  createRandomFunnelModel,
  hydrateTDModel,
  validateTDModelBundle,
  type TDFunnelModel,
  type TDModelBundle,
  type TDVariantWeights,
} from './tdNetwork';
import { chooseTDActionWithModel, type TDPlannerOptions } from './tdPlanner';
import {
  AI_DIFFICULTY_PROFILES,
  chooseActionWithOptionalModel,
  getAIDifficultyProfile,
  isTDBackend,
  normalizeAIBackend,
  type AIDifficultyProfile,
  type CanonicalAIBackend,
} from './tdProfiles';
import type { AIBackend, AIDecisionTrace, GameVariant, PlayerView, TurnAction } from './types';

export {
  AI_DIFFICULTY_PROFILES,
  getAIDifficultyProfile,
  isTDBackend,
  normalizeAIBackend,
  type AIDifficultyProfile,
  type CanonicalAIBackend,
};

const TD_WEIGHTS_STORAGE_KEY = 'innovation_4e_td_weights_v1';
const TD_WEIGHTS_IDB_NAME = 'innovation_4e_td_weights_db';
const TD_WEIGHTS_IDB_STORE = 'bundles';
const TD_WEIGHTS_IDB_KEY = 'custom_v1';
const ALL_VARIANTS: readonly GameVariant[] = ['1v1', '1v1v1', '2v2'];

export interface TDVariantMetadata {
  variant: GameVariant;
  source: 'custom' | 'bundled' | 'fallback';
  activation: string;
  layerSizes: [number, number, number, number];
  warmstartGames: number;
  trainedGames: number;
  trainedAt: string;
  benchmarkWinRate?: number;
}

const bundledCache = new Map<GameVariant, TDFunnelModel>();
const activeCache = new Map<GameVariant, TDFunnelModel>();
const sourceMap = new Map<GameVariant, 'custom' | 'bundled' | 'fallback'>();
let customBundleCache: TDModelBundle | null | undefined;
let customHydrationPromise: Promise<void> | null = null;
const weightListeners = new Set<() => void>();

export function subscribeTDWeightsChanged(listener: () => void): () => void {
  weightListeners.add(listener);
  return () => {
    weightListeners.delete(listener);
  };
}

function notifyTDWeightsChanged(): void {
  for (const listener of weightListeners) {
    try {
      listener();
    } catch {
      // Ignore subscriber errors
    }
  }
}

const BUNDLED_JSON_BY_VARIANT: Record<GameVariant, unknown> = {
  '1v1': bundled1v1Json,
  '1v1v1': bundled1v1v1Json,
  '2v2': bundled2v2Json,
};

function loadBundledVariantWeights(variant: GameVariant): TDVariantWeights | undefined {
  const checked = validateTDModelBundle(BUNDLED_JSON_BY_VARIANT[variant]);
  if (checked.valid && checked.bundle) {
    return checked.bundle.variants[variant];
  }
  return undefined;
}

function openWeightsIDB(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(TD_WEIGHTS_IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(TD_WEIGHTS_IDB_STORE)) {
          db.createObjectStore(TD_WEIGHTS_IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function readBundleFromIDB(): Promise<TDModelBundle | null> {
  const db = await openWeightsIDB();
  if (!db) return null;
  try {
    return await new Promise<TDModelBundle | null>((resolve) => {
      try {
        const tx = db.transaction(TD_WEIGHTS_IDB_STORE, 'readonly');
        const store = tx.objectStore(TD_WEIGHTS_IDB_STORE);
        const req = store.get(TD_WEIGHTS_IDB_KEY);
        req.onsuccess = () => {
          const val = req.result;
          if (!val) {
            resolve(null);
            return;
          }
          const checked = validateTDModelBundle(val);
          resolve(checked.valid && checked.bundle ? checked.bundle : null);
        };
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  } finally {
    db.close();
  }
}

async function writeBundleToIDB(bundle: TDModelBundle | null): Promise<{ ok: boolean; error?: string }> {
  const db = await openWeightsIDB();
  if (!db) return { ok: false, error: 'IndexedDB unavailable.' };
  try {
    return await new Promise<{ ok: boolean; error?: string }>((resolve) => {
      try {
        const tx = db.transaction(TD_WEIGHTS_IDB_STORE, 'readwrite');
        const store = tx.objectStore(TD_WEIGHTS_IDB_STORE);
        if (!bundle || Object.keys(bundle.variants).length === 0) {
          store.delete(TD_WEIGHTS_IDB_KEY);
        } else {
          store.put(bundle, TD_WEIGHTS_IDB_KEY);
        }
        tx.oncomplete = () => resolve({ ok: true });
        tx.onerror = () => resolve({ ok: false, error: tx.error?.message ?? 'IndexedDB write failed.' });
        tx.onabort = () => resolve({ ok: false, error: tx.error?.message ?? 'IndexedDB write aborted.' });
      } catch (err) {
        resolve({ ok: false, error: err instanceof Error ? err.message : 'IndexedDB transaction failed.' });
      }
    });
  } finally {
    db.close();
  }
}

function loadCustomLocalStorageBundle(): TDModelBundle | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(TD_WEIGHTS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const checked = validateTDModelBundle(parsed);
    if (checked.valid && checked.bundle) {
      return checked.bundle;
    }
    return null;
  } catch {
    return null;
  }
}

function loadCustomStorageBundle(): TDModelBundle | null {
  if (customBundleCache !== undefined) {
    return customBundleCache;
  }
  const legacy = loadCustomLocalStorageBundle();
  customBundleCache = legacy;
  return legacy;
}

function saveCustomLocalStorageBundle(bundle: TDModelBundle | null): { ok: boolean; error?: string } {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return { ok: true };
    if (!bundle || Object.keys(bundle.variants).length === 0) {
      window.localStorage.removeItem(TD_WEIGHTS_STORAGE_KEY);
      return { ok: true };
    }
    window.localStorage.setItem(TD_WEIGHTS_STORAGE_KEY, JSON.stringify(bundle));
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Browser storage quota exceeded while saving weights.',
    };
  }
}

/**
 * Hydrates custom TD weights from IndexedDB (migrating any legacy localStorage bundle).
 * Safe to invoke once at startup; updates active registry and notifies subscribers.
 */
export function hydrateCustomTDWeightsFromStorage(): Promise<void> {
  if (customHydrationPromise) return customHydrationPromise;
  customHydrationPromise = (async () => {
    try {
      const idbBundle = await readBundleFromIDB();
      if (idbBundle) {
        customBundleCache = idbBundle;
        refreshTDWeightRegistry();
        notifyTDWeightsChanged();
        return;
      }
      const legacy = loadCustomLocalStorageBundle();
      if (legacy) {
        customBundleCache = legacy;
        const migrated = await writeBundleToIDB(legacy);
        if (migrated.ok) {
          saveCustomLocalStorageBundle(null);
        }
        refreshTDWeightRegistry();
        notifyTDWeightsChanged();
      }
    } catch {
      // Ignore IDB initialization failures
    }
  })();
  return customHydrationPromise;
}

function ensureVariantHydrated(variant: GameVariant): TDFunnelModel {
  const cached = activeCache.get(variant);
  if (cached) return cached;

  const customBundle = loadCustomStorageBundle();
  const cw = customBundle?.variants[variant];
  if (cw) {
    const model = hydrateTDModel(cw);
    activeCache.set(variant, model);
    sourceMap.set(variant, 'custom');
    return model;
  }

  let bundledModel = bundledCache.get(variant);
  if (!bundledModel) {
    const bw = loadBundledVariantWeights(variant);
    if (bw) {
      bundledModel = hydrateTDModel(bw);
      bundledCache.set(variant, bundledModel);
    }
  }
  if (bundledModel) {
    activeCache.set(variant, bundledModel);
    sourceMap.set(variant, 'bundled');
    return bundledModel;
  }

  const seed = variant === '1v1' ? 101 : variant === '1v1v1' ? 202 : 303;
  const fallback = createRandomFunnelModel(variant, 'tanh', seed);
  activeCache.set(variant, fallback);
  sourceMap.set(variant, 'fallback');
  return fallback;
}

export function refreshTDWeightRegistry(): void {
  bundledCache.clear();
  activeCache.clear();
  sourceMap.clear();
}

export function hasTrainedTDWeights(variant: GameVariant): boolean {
  ensureVariantHydrated(variant);
  const source = sourceMap.get(variant) ?? 'fallback';
  return source !== 'fallback';
}

export function getActiveTDModel(variant: GameVariant): TDFunnelModel {
  return ensureVariantHydrated(variant);
}

export function getTDWeightMetadata(): TDVariantMetadata[] {
  return ALL_VARIANTS.map((variant) => {
    const m = ensureVariantHydrated(variant);
    return {
      variant,
      source: sourceMap.get(variant) ?? 'fallback',
      activation: m.activation,
      layerSizes: [m.inputSize, m.hidden1Size, m.hidden2Size, m.outputSize],
      warmstartGames: m.warmstartGames,
      trainedGames: m.trainedGames,
      trainedAt: m.trainedAt,
      benchmarkWinRate: m.benchmarkWinRate,
    };
  });
}

function buildMergedBundleFromJson(jsonText: string): {
  ok: boolean;
  error?: string;
  merged?: TDModelBundle;
  updatedVariants?: GameVariant[];
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, error: 'File is not valid JSON.' };
  }

  const checked = validateTDModelBundle(parsed);
  if (!checked.valid || !checked.bundle) {
    return { ok: false, error: checked.error ?? 'Invalid TD weights bundle.' };
  }

  const existing = loadCustomStorageBundle();
  const merged: TDModelBundle = {
    schemaVersion: 1,
    featureVersion: checked.bundle.featureVersion,
    variants: {
      ...(existing?.variants ?? {}),
      ...checked.bundle.variants,
    },
  };
  return {
    ok: true,
    merged,
    updatedVariants: Object.keys(checked.bundle.variants) as GameVariant[],
  };
}

export function importTDWeightBundleJson(jsonText: string): {
  ok: boolean;
  error?: string;
  warning?: string;
  updatedVariants?: GameVariant[];
} {
  const prep = buildMergedBundleFromJson(jsonText);
  if (!prep.ok || !prep.merged) {
    return { ok: false, error: prep.error };
  }
  const merged = prep.merged;
  const hasIDB = typeof indexedDB !== 'undefined';

  if (hasIDB) {
    customBundleCache = merged;
    refreshTDWeightRegistry();
    notifyTDWeightsChanged();
    void writeBundleToIDB(merged).then((res) => {
      if (res.ok) saveCustomLocalStorageBundle(null);
      else saveCustomLocalStorageBundle(merged);
    });
    return { ok: true, updatedVariants: prep.updatedVariants };
  }

  const lsRes = saveCustomLocalStorageBundle(merged);
  if (!lsRes.ok) {
    return { ok: false, error: lsRes.error };
  }
  customBundleCache = merged;
  refreshTDWeightRegistry();
  notifyTDWeightsChanged();

  return {
    ok: true,
    updatedVariants: prep.updatedVariants,
  };
}

export async function importTDWeightBundleJsonAsync(jsonText: string): Promise<{
  ok: boolean;
  error?: string;
  warning?: string;
  updatedVariants?: GameVariant[];
}> {
  const prep = buildMergedBundleFromJson(jsonText);
  if (!prep.ok || !prep.merged) {
    return { ok: false, error: prep.error };
  }
  const merged = prep.merged;
  const prevCache = customBundleCache;

  const idbRes = await writeBundleToIDB(merged);
  if (idbRes.ok) {
    saveCustomLocalStorageBundle(null);
    customBundleCache = merged;
    refreshTDWeightRegistry();
    notifyTDWeightsChanged();
    return { ok: true, updatedVariants: prep.updatedVariants };
  }

  const lsRes = saveCustomLocalStorageBundle(merged);
  if (lsRes.ok) {
    customBundleCache = merged;
    refreshTDWeightRegistry();
    notifyTDWeightsChanged();
    return {
      ok: true,
      warning: typeof window !== 'undefined' ? `Saved to localStorage (IndexedDB unavailable: ${idbRes.error})` : undefined,
      updatedVariants: prep.updatedVariants,
    };
  }

  customBundleCache = prevCache;
  return {
    ok: false,
    error: lsRes.error ?? idbRes.error ?? 'Unable to persist custom TD weights.',
  };
}

export function resetTDWeights(variant?: GameVariant): void {
  const existing = loadCustomStorageBundle();
  let nextBundle: TDModelBundle | null = null;
  if (variant && existing?.variants[variant]) {
    const nextVariants = { ...existing.variants };
    delete nextVariants[variant];
    if (Object.keys(nextVariants).length > 0) {
      nextBundle = { ...existing, variants: nextVariants };
    }
  }
  customBundleCache = nextBundle;
  saveCustomLocalStorageBundle(nextBundle);
  if (typeof indexedDB !== 'undefined') {
    void writeBundleToIDB(nextBundle);
  }
  refreshTDWeightRegistry();
  notifyTDWeightsChanged();
}

export async function resetTDWeightsAsync(variant?: GameVariant): Promise<{ ok: boolean; error?: string }> {
  const existing = loadCustomStorageBundle();
  let nextBundle: TDModelBundle | null = null;
  if (variant && existing?.variants[variant]) {
    const nextVariants = { ...existing.variants };
    delete nextVariants[variant];
    if (Object.keys(nextVariants).length > 0) {
      nextBundle = { ...existing, variants: nextVariants };
    }
  }
  customBundleCache = nextBundle;
  const idbRes = await writeBundleToIDB(nextBundle);
  const lsRes = saveCustomLocalStorageBundle(nextBundle);
  refreshTDWeightRegistry();
  notifyTDWeightsChanged();
  if (!idbRes.ok && !lsRes.ok) {
    return { ok: false, error: lsRes.error ?? idbRes.error };
  }
  return { ok: true };
}

export function chooseTDAIAction(
  view: PlayerView,
  traceOut?: AIDecisionTrace,
  plannerOptions?: TDPlannerOptions
): TurnAction {
  const model = getActiveTDModel(view.variant);
  if (!model) {
    return chooseAIAction(view, traceOut);
  }
  return chooseTDActionWithModel(view, model, traceOut, plannerOptions);
}

export function chooseActionForBackend(
  view: PlayerView,
  backend?: AIBackend,
  traceOut?: AIDecisionTrace,
  extraOptions?: Pick<TDPlannerOptions, 'rng' | 'featureBuf' | 'workspace'>,
  overrideModel?: TDFunnelModel
): TurnAction {
  const profile = getAIDifficultyProfile(backend);
  const model = profile.isTD ? overrideModel ?? getActiveTDModel(view.variant) : undefined;
  return chooseActionWithOptionalModel(view, backend, model, traceOut, extraOptions);
}
