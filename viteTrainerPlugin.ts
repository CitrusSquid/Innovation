import type { Plugin } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { spawn, type ChildProcess } from 'node:child_process';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { TD_FEATURE_VERSION } from './src/engine/tdFeatures';
import { validateTDModelBundle, type TDModelBundle, type TDVariantWeights } from './src/engine/tdNetwork';
import type { GameVariant } from './src/engine/types';

const ALL_VARIANTS: readonly GameVariant[] = ['1v1', '1v1v1', '2v2'];
const ALLOWED_ACTIVATIONS = new Set(['tanh', 'leaky_relu']);
const ALLOWED_BENCH_MODES = new Set(['matchup', 'gauntlet', 'round-robin']);
const ALLOWED_BACKENDS = new Set([
  'heuristic',
  'td_very_easy',
  'td_easy',
  'td_medium',
  'td_hard',
  'td_expert',
]);

export interface VariantMetaInfo {
  activation: string;
  layerSizes: [number, number, number, number];
  warmstartGames: number;
  trainedGames: number;
  trainedAt: string;
  benchmarkWinRate?: number;
  fileSizeKB: number;
}

export interface StoredModelMeta {
  id: string;
  name: string;
  notes: string;
  createdAt: string;
  updatedAt: string;
  resumedFrom?: string;
  variants: Partial<Record<GameVariant, VariantMetaInfo>>;
  lastTrainConfig?: Record<string, unknown>;
}

interface TrainMetricPoint {
  variant: GameVariant;
  phase: 'warmstart' | 'td-selfplay';
  done: number;
  total: number;
  loss: number;
  windowLoss: number;
  avgTurns: number;
  vsHeurRate?: number;
}

interface TrainJobState {
  id: string;
  running: boolean;
  modelId: string;
  modelName: string;
  variants: GameVariant[];
  currentVariant: GameVariant | null;
  startedAt: string;
  finishedAt: string | null;
  exitCode: number | null;
  error: string | null;
  logs: string[];
  metrics: TrainMetricPoint[];
  latestProgress: TrainMetricPoint | null;
}

interface BenchmarkJobState {
  id: string;
  running: boolean;
  startedAt: string;
  finishedAt: string | null;
  exitCode: number | null;
  error: string | null;
  progress: {
    doneGames: number;
    totalGames: number;
    pairIndex: number;
    totalPairs: number;
    pairLabel: string;
  } | null;
  logs: string[];
  result: unknown | null;
}

function sendJson(res: ServerResponse, status: number, payload: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

async function readJsonBody<T = Record<string, unknown>>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 64 * 1024 * 1024) {
      throw new Error('Request payload exceeds 64MB limit.');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf-8').trim();
  if (!raw) return {} as T;
  return JSON.parse(raw) as T;
}

function slugifyId(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36);
  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
  const rand = Math.random().toString(36).slice(2, 6).padEnd(4, '0');
  return `${base || 'td-model'}-${stamp}-${rand}`;
}

function isSafeModelId(id: string): boolean {
  return (
    /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(id) &&
    id !== '.' &&
    id !== '..' &&
    !id.includes('..')
  );
}

function resolveSafeModelDir(modelsRoot: string, id: string): string | null {
  if (!isSafeModelId(id)) return null;
  const resolvedRoot = path.resolve(modelsRoot);
  const resolvedDir = path.resolve(resolvedRoot, id);
  if (!resolvedDir.startsWith(resolvedRoot + path.sep)) return null;
  return resolvedDir;
}

function writeFileAtomicSync(targetPath: string, content: string): void {
  const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, content, 'utf-8');
  fs.renameSync(tmpPath, targetPath);
}

function isLoopbackRequest(req: IncomingMessage): boolean {
  const remote = req.socket?.remoteAddress ?? '';
  const isLoopbackIp =
    remote === '127.0.0.1' ||
    remote === '::1' ||
    remote === '::ffff:127.0.0.1' ||
    remote === '';
  if (!isLoopbackIp) return false;
  const origin = req.headers.origin;
  if (origin) {
    try {
      const parsed = new URL(origin);
      if (
        parsed.hostname !== 'localhost' &&
        parsed.hostname !== '127.0.0.1' &&
        parsed.hostname !== '[::1]' &&
        parsed.hostname !== '::1'
      ) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

function parseFiniteInt(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
  fieldName: string
): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Invalid numeric value for ${fieldName}.`);
  }
  return Math.max(min, Math.min(max, Math.floor(value)));
}

function parseFiniteFloat(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
  fieldName: string
): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Invalid numeric value for ${fieldName}.`);
  }
  return Math.max(min, Math.min(max, value));
}

function extractVariantMeta(vw: TDVariantWeights, fileBytes: number): VariantMetaInfo {
  return {
    activation: vw.activation,
    layerSizes: [...vw.layerSizes] as [number, number, number, number],
    warmstartGames: vw.warmstartGames,
    trainedGames: vw.trainedGames,
    trainedAt: vw.trainedAt,
    benchmarkWinRate: vw.benchmarkWinRate,
    fileSizeKB: Number((fileBytes / 1024).toFixed(1)),
  };
}

export function trainerStudioPlugin(): Plugin {
  const rootDir = __dirname;
  const modelsRoot = path.join(rootDir, 'trained-models');
  const dataRoot = path.join(rootDir, 'src', 'data');
  const primaryMarkerPath = path.join(modelsRoot, 'primary.json');

  const getPrimaryModelId = (): string => {
    try {
      if (fs.existsSync(primaryMarkerPath)) {
        const raw = JSON.parse(fs.readFileSync(primaryMarkerPath, 'utf-8')) as {
          primaryModelId?: string;
        };
        if (raw.primaryModelId && fs.existsSync(path.join(modelsRoot, raw.primaryModelId))) {
          return raw.primaryModelId;
        }
      }
    } catch {
      // ignore
    }
    return 'bundled-primary';
  };

  const setPrimaryModelId = (id: string) => {
    fs.mkdirSync(modelsRoot, { recursive: true });
    fs.writeFileSync(
      primaryMarkerPath,
      JSON.stringify({ primaryModelId: id, updatedAt: new Date().toISOString() }, null, 2),
      'utf-8'
    );
  };

  const variantMetaCache = new Map<string, { mtimeMs: number; size: number; info: VariantMetaInfo }>();

  const readVariantMetaCached = async (
    fPath: string,
    v: GameVariant
  ): Promise<VariantMetaInfo | null> => {
    try {
      const st = await fs.promises.stat(fPath);
      if (!st.isFile()) return null;
      const cached = variantMetaCache.get(fPath);
      if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
        return cached.info;
      }
      const rawText = await fs.promises.readFile(fPath, 'utf-8');
      const checked = validateTDModelBundle(JSON.parse(rawText));
      if (checked.valid && checked.bundle?.variants[v]) {
        const info = extractVariantMeta(checked.bundle.variants[v]!, st.size);
        variantMetaCache.set(fPath, { mtimeMs: st.mtimeMs, size: st.size, info });
        return info;
      }
    } catch {
      // skip missing or corrupt file
    }
    return null;
  };

  const readModelMetaAsync = async (
    modelDir: string,
    fallbackName: string,
    persistIfMissing = false
  ): Promise<StoredModelMeta | null> => {
    try {
      const st = await fs.promises.stat(modelDir);
      if (!st.isDirectory()) return null;
    } catch {
      return null;
    }
    const id = path.basename(modelDir);
    const metaPath = path.join(modelDir, 'meta.json');
    let existing: Partial<StoredModelMeta> = {};
    let hasMetaFile = false;
    try {
      existing = JSON.parse(await fs.promises.readFile(metaPath, 'utf-8')) as Partial<StoredModelMeta>;
      hasMetaFile = true;
    } catch {
      existing = {};
    }

    const variants: Partial<Record<GameVariant, VariantMetaInfo>> = {};
    for (const v of ALL_VARIANTS) {
      const fPath = path.join(modelDir, `tdWeights.${v}.json`);
      const info = await readVariantMetaCached(fPath, v);
      if (info) variants[v] = info;
    }

    const now = new Date().toISOString();
    const meta: StoredModelMeta = {
      id,
      name: existing.name || fallbackName || id,
      notes: existing.notes ?? '',
      createdAt: existing.createdAt || now,
      updatedAt: existing.updatedAt || now,
      ...(existing.resumedFrom ? { resumedFrom: existing.resumedFrom } : {}),
      ...(existing.lastTrainConfig ? { lastTrainConfig: existing.lastTrainConfig } : {}),
      variants,
    };
    if (persistIfMissing && !hasMetaFile) {
      writeFileAtomicSync(metaPath, JSON.stringify(meta, null, 2));
    }
    return meta;
  };

  const refreshModelMetaFromDisk = (modelDir: string, fallbackName: string): StoredModelMeta | null => {
    if (!fs.existsSync(modelDir) || !fs.statSync(modelDir).isDirectory()) return null;
    const id = path.basename(modelDir);
    const metaPath = path.join(modelDir, 'meta.json');
    let existing: Partial<StoredModelMeta> = {};
    if (fs.existsSync(metaPath)) {
      try {
        existing = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as Partial<StoredModelMeta>;
      } catch {
        existing = {};
      }
    }

    const variants: Partial<Record<GameVariant, VariantMetaInfo>> = {};
    for (const v of ALL_VARIANTS) {
      const fPath = path.join(modelDir, `tdWeights.${v}.json`);
      if (!fs.existsSync(fPath)) continue;
      try {
        const st = fs.statSync(fPath);
        const cached = variantMetaCache.get(fPath);
        if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
          variants[v] = cached.info;
          continue;
        }
        const rawText = fs.readFileSync(fPath, 'utf-8');
        const checked = validateTDModelBundle(JSON.parse(rawText));
        if (checked.valid && checked.bundle?.variants[v]) {
          const info = extractVariantMeta(checked.bundle.variants[v]!, st.size);
          variantMetaCache.set(fPath, { mtimeMs: st.mtimeMs, size: st.size, info });
          variants[v] = info;
        }
      } catch {
        // skip corrupt file
      }
    }

    const now = new Date().toISOString();
    const meta: StoredModelMeta = {
      id,
      name: existing.name || fallbackName || id,
      notes: existing.notes ?? '',
      createdAt: existing.createdAt || now,
      updatedAt: existing.updatedAt || now,
      ...(existing.resumedFrom ? { resumedFrom: existing.resumedFrom } : {}),
      ...(existing.lastTrainConfig ? { lastTrainConfig: existing.lastTrainConfig } : {}),
      variants,
    };
    writeFileAtomicSync(metaPath, JSON.stringify(meta, null, 2));
    return meta;
  };

  const ensureBundledSeeded = () => {
    fs.mkdirSync(modelsRoot, { recursive: true });
    const bundledDir = path.join(modelsRoot, 'bundled-primary');
    if (!fs.existsSync(bundledDir)) {
      fs.mkdirSync(bundledDir, { recursive: true });
      for (const v of ALL_VARIANTS) {
        const src = path.join(dataRoot, `tdWeights.${v}.json`);
        if (fs.existsSync(src)) {
          fs.copyFileSync(src, path.join(bundledDir, `tdWeights.${v}.json`));
        }
      }
      const meta: StoredModelMeta = {
        id: 'bundled-primary',
        name: 'Bundled Primary (Default)',
        notes: 'Initial bundled weights snapshot preserved before custom training runs.',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        variants: {},
      };
      fs.writeFileSync(path.join(bundledDir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf-8');
      refreshModelMetaFromDisk(bundledDir, meta.name);
      if (!fs.existsSync(primaryMarkerPath)) {
        setPrimaryModelId('bundled-primary');
      }
    }
  };

  const listAllModelsAsync = async (): Promise<{ primaryModelId: string; models: StoredModelMeta[] }> => {
    ensureBundledSeeded();
    const primaryModelId = getPrimaryModelId();
    const entries = await fs.promises.readdir(modelsRoot, { withFileTypes: true });
    const models: StoredModelMeta[] = [];
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      const meta = await readModelMetaAsync(path.join(modelsRoot, ent.name), ent.name);
      if (meta) models.push(meta);
    }
    models.sort((a, b) => {
      if (a.id === primaryModelId) return -1;
      if (b.id === primaryModelId) return 1;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
    return { primaryModelId, models };
  };

  const resolveTsxCommand = (): { cmd: string; prefixArgs: string[] } => {
    // Run tsx's JS CLI directly via the active Node binary with shell: false.
    // This prevents Windows cmd.exe from splitting project paths or allowing shell injection.
    try {
      const req = createRequire(import.meta.url);
      const tsxPkgPath = req.resolve('tsx/package.json');
      const pkg = JSON.parse(fs.readFileSync(tsxPkgPath, 'utf-8')) as {
        bin?: string | Record<string, string>;
      };
      const relBin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.tsx;
      if (relBin) {
        const cliPath = path.resolve(path.dirname(tsxPkgPath), relBin);
        if (fs.existsSync(cliPath)) {
          return { cmd: process.execPath, prefixArgs: [cliPath] };
        }
      }
    } catch {
      // Fall through to direct cli.mjs check
    }
    const directCli = path.join(rootDir, 'node_modules', 'tsx', 'dist', 'cli.mjs');
    if (fs.existsSync(directCli)) {
      return { cmd: process.execPath, prefixArgs: [directCli] };
    }
    if (process.platform !== 'win32') {
      const localBin = path.join(rootDir, 'node_modules', '.bin', 'tsx');
      if (fs.existsSync(localBin)) {
        return { cmd: localBin, prefixArgs: [] };
      }
    }
    throw new Error('Could not locate tsx CLI in node_modules. Run npm install.');
  };

  let activeTrainChild: ChildProcess | null = null;
  let trainCancelRequested = false;
  let trainJob: TrainJobState | null = null;

  let activeBenchChild: ChildProcess | null = null;
  let benchCancelRequested = false;
  let benchJob: BenchmarkJobState | null = null;

  const parseProgressLine = (variant: GameVariant, line: string): TrainMetricPoint | null => {
    // Matches both multi-worker (with "(win=...)") and single-worker (without "(win=...)") progress lines.
    const m = /\[(1v1v1|1v1|2v2)\]\s+(warmstart|td-selfplay)\s+(\d+)\/(\d+)\s+\|\s+loss=([\d.]+)(?:\s+\(win=([\d.]+)\))?\s+\|\s+avgTurns=([\d.]+)/.exec(
      line
    );
    if (!m) return null;
    const vsHeur = /vsHeur\s+\d+W-\d+L-\d+D\s+\(([\d.]+)%\)/.exec(line);
    const loss = Number(m[5]);
    const windowLoss = m[6] !== undefined ? Number(m[6]) : loss;
    return {
      variant: (m[1] as GameVariant) || variant,
      phase: m[2] as 'warmstart' | 'td-selfplay',
      done: Number(m[3]),
      total: Number(m[4]),
      loss,
      windowLoss,
      avgTurns: Number(m[7]),
      ...(vsHeur ? { vsHeurRate: Number(vsHeur[1]) / 100 } : {}),
    };
  };

  const cleanupChildren = () => {
    if (activeTrainChild) {
      trainCancelRequested = true;
      try {
        activeTrainChild.kill('SIGTERM');
      } catch {
        // ignore
      }
      activeTrainChild = null;
    }
    if (activeBenchChild) {
      benchCancelRequested = true;
      try {
        activeBenchChild.kill('SIGTERM');
      } catch {
        // ignore
      }
      activeBenchChild = null;
    }
  };

  return {
    name: 'td-trainer-studio-dev-api',
    configureServer(server) {
      server.httpServer?.once('close', cleanupChildren);

      server.middlewares.use(async (req, res, next) => {
        const rawUrl = req.url ?? '';
        if (!rawUrl.startsWith('/__trainer_api/')) {
          return next();
        }
        if (!isLoopbackRequest(req)) {
          return sendJson(res, 403, {
            error: 'Trainer Studio API is restricted to localhost loopback requests.',
          });
        }
        const [pathname] = rawUrl.split('?');
        const method = (req.method ?? 'GET').toUpperCase();
        if (method === 'POST') {
          const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
          if (!contentType.includes('application/json')) {
            return sendJson(res, 415, { error: 'Content-Type must be application/json.' });
          }
        }

        try {
          if (pathname === '/__trainer_api/system' && method === 'GET') {
            return sendJson(res, 200, {
              cpuCount: os.cpus().length,
              defaultTrainWorkers: Math.min(4, Math.max(1, os.cpus().length)),
              defaultBenchWorkers: Math.min(8, Math.max(1, os.cpus().length - 1 || 1)),
            });
          }

          if (pathname === '/__trainer_api/models' && method === 'GET') {
            return sendJson(res, 200, await listAllModelsAsync());
          }

          if (pathname === '/__trainer_api/models/import' && method === 'POST') {
            const body = await readJsonBody<{
              name?: string;
              notes?: string;
              bundles?: Array<{ fileName?: string; content: string }>;
            }>(req);

            if (!Array.isArray(body.bundles) || body.bundles.length === 0) {
              return sendJson(res, 400, { error: 'No weight JSON files provided.' });
            }

            const mergedVariants: Partial<Record<GameVariant, TDVariantWeights>> = {};
            for (const b of body.bundles) {
              if (!b || typeof b.content !== 'string') {
                return sendJson(res, 400, {
                  error: `${b?.fileName || 'Bundle'}: Missing string JSON content.`,
                });
              }
              let parsedBundle: unknown;
              try {
                parsedBundle = JSON.parse(b.content);
              } catch {
                return sendJson(res, 400, {
                  error: `${b.fileName || 'Bundle'}: Invalid JSON syntax.`,
                });
              }
              const checked = validateTDModelBundle(parsedBundle);
              if (!checked.valid || !checked.bundle) {
                return sendJson(res, 400, {
                  error: `${b.fileName || 'Bundle'}: ${checked.error ?? 'Invalid bundle'}`,
                });
              }
              Object.assign(mergedVariants, checked.bundle.variants);
            }

            const variantKeys = Object.keys(mergedVariants) as GameVariant[];
            if (variantKeys.length === 0) {
              return sendJson(res, 400, { error: 'Imported JSON contains no valid variants.' });
            }

            const modelName = (body.name || 'Imported Model').trim();
            const id = slugifyId(modelName);
            const dir = resolveSafeModelDir(modelsRoot, id);
            if (!dir) {
              return sendJson(res, 400, { error: 'Generated invalid model ID.' });
            }
            fs.mkdirSync(dir, { recursive: true });

            for (const v of variantKeys) {
              const singleBundle: TDModelBundle = {
                schemaVersion: 1,
                featureVersion: TD_FEATURE_VERSION,
                variants: { [v]: mergedVariants[v]! },
              };
              writeFileAtomicSync(
                path.join(dir, `tdWeights.${v}.json`),
                JSON.stringify(singleBundle)
              );
            }

            const now = new Date().toISOString();
            const meta: StoredModelMeta = {
              id,
              name: modelName,
              notes: (body.notes || '').trim(),
              createdAt: now,
              updatedAt: now,
              variants: {},
            };
            writeFileAtomicSync(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2));
            const refreshed = refreshModelMetaFromDisk(dir, modelName);
            return sendJson(res, 200, { model: refreshed, ...(await listAllModelsAsync()) });
          }

          const modelActionMatch = /^\/__trainer_api\/models\/([^/]+)\/([a-z-]+)(?:\/(1v1v1|1v1|2v2))?$/.exec(
            pathname
          );
          if (modelActionMatch) {
            const modelId = decodeURIComponent(modelActionMatch[1]);
            const modelDir = resolveSafeModelDir(modelsRoot, modelId);
            if (!modelDir) {
              return sendJson(res, 400, { error: 'Invalid model ID.' });
            }
            const action = modelActionMatch[2];
            const variantArg = modelActionMatch[3] as GameVariant | undefined;

            if (!fs.existsSync(modelDir)) {
              return sendJson(res, 404, { error: `Model "${modelId}" not found.` });
            }

            if (action === 'set-primary' && method === 'POST') {
              const body = await readJsonBody<{ allowPartial?: boolean }>(req);
              const available = ALL_VARIANTS.filter((v) =>
                fs.existsSync(path.join(modelDir, `tdWeights.${v}.json`))
              );
              const missing = ALL_VARIANTS.filter((v) => !available.includes(v));
              if (available.length === 0) {
                return sendJson(res, 400, {
                  error: 'Model has no valid variant weights to promote to primary.',
                });
              }
              if (missing.length > 0 && !body.allowPartial) {
                return sendJson(res, 400, {
                  error: `Model is missing variant(s): ${missing.join(', ')}. Promoting would mix variants with the previous Primary model. Pass allowPartial: true to promote anyway.`,
                  missingVariants: missing,
                  availableVariants: available,
                });
              }
              for (const v of available) {
                fs.copyFileSync(
                  path.join(modelDir, `tdWeights.${v}.json`),
                  path.join(dataRoot, `tdWeights.${v}.json`)
                );
              }
              setPrimaryModelId(modelId);
              return sendJson(res, 200, {
                ok: true,
                copiedVariants: available.length,
                updatedVariants: available,
                keptVariants: missing,
                ...(await listAllModelsAsync()),
              });
            }

            if (action === 'clone' && method === 'POST') {
              const body = await readJsonBody<{ name?: string; notes?: string }>(req);
              const srcMeta = refreshModelMetaFromDisk(modelDir, modelId);
              const newName = (body.name || `${srcMeta?.name || modelId} Copy`).trim();
              const newId = slugifyId(newName);
              const newDir = resolveSafeModelDir(modelsRoot, newId);
              if (!newDir) {
                return sendJson(res, 400, { error: 'Invalid clone ID.' });
              }
              fs.mkdirSync(newDir, { recursive: true });
              for (const v of ALL_VARIANTS) {
                const src = path.join(modelDir, `tdWeights.${v}.json`);
                if (fs.existsSync(src)) {
                  fs.copyFileSync(src, path.join(newDir, `tdWeights.${v}.json`));
                }
              }
              const now = new Date().toISOString();
              const meta: StoredModelMeta = {
                id: newId,
                name: newName,
                notes: (body.notes ?? srcMeta?.notes ?? '').trim(),
                createdAt: now,
                updatedAt: now,
                resumedFrom: modelId,
                variants: {},
              };
              writeFileAtomicSync(path.join(newDir, 'meta.json'), JSON.stringify(meta, null, 2));
              const refreshed = refreshModelMetaFromDisk(newDir, newName);
              return sendJson(res, 200, { model: refreshed, ...(await listAllModelsAsync()) });
            }

            if (action === 'rename' && method === 'POST') {
              const body = await readJsonBody<{ name?: string; notes?: string }>(req);
              const meta = refreshModelMetaFromDisk(modelDir, modelId);
              if (!meta) return sendJson(res, 404, { error: 'Model metadata not found.' });
              if (body.name?.trim()) meta.name = body.name.trim();
              if (body.notes !== undefined) meta.notes = body.notes.trim();
              meta.updatedAt = new Date().toISOString();
              writeFileAtomicSync(path.join(modelDir, 'meta.json'), JSON.stringify(meta, null, 2));
              return sendJson(res, 200, { model: meta, ...(await listAllModelsAsync()) });
            }

            if (action === 'export' && method === 'GET' && variantArg) {
              const fPath = path.join(modelDir, `tdWeights.${variantArg}.json`);
              if (!fs.existsSync(fPath)) {
                return sendJson(res, 404, { error: `Variant ${variantArg} not present.` });
              }
              res.statusCode = 200;
              res.setHeader('Content-Type', 'application/json; charset=utf-8');
              res.setHeader(
                'Content-Disposition',
                `attachment; filename="${modelId}.tdWeights.${variantArg}.json"`
              );
              res.end(await fs.promises.readFile(fPath, 'utf-8'));
              return;
            }
          }

          const deleteMatch = /^\/__trainer_api\/models\/([^/]+)$/.exec(pathname);
          if (deleteMatch && method === 'DELETE') {
            const modelId = decodeURIComponent(deleteMatch[1]);
            const modelDir = resolveSafeModelDir(modelsRoot, modelId);
            if (!modelDir) {
              return sendJson(res, 400, { error: 'Invalid model ID.' });
            }
            if (modelId === getPrimaryModelId()) {
              return sendJson(res, 400, {
                error: 'Cannot delete the active Primary model. Select another Primary model first.',
              });
            }
            if (!fs.existsSync(modelDir)) {
              return sendJson(res, 404, { error: 'Model not found.' });
            }
            fs.rmSync(modelDir, { recursive: true, force: true });
            return sendJson(res, 200, await listAllModelsAsync());
          }

          // Start TD training into a brand new model folder (never deleting previous weights!)
          if (pathname === '/__trainer_api/train/start' && method === 'POST') {
            if (activeTrainChild || trainJob?.running) {
              return sendJson(res, 409, { error: 'A training job is already running.' });
            }

            const body = await readJsonBody<{
              modelName?: string;
              notes?: string;
              resumeModelId?: string;
              variant?: GameVariant | 'all';
              activation?: 'tanh' | 'leaky_relu';
              warmstartGames?: number;
              games?: number;
              lambda?: number;
              alpha?: number;
              warmstartAlpha?: number;
              batchSize?: number;
              distillWeight?: number;
              evalGames?: number;
              workers?: number;
              seed?: number;
              logEvery?: number;
              evalOnly?: boolean;
            }>(req);

            let resumeDir: string | null = null;
            if (body.resumeModelId) {
              resumeDir = resolveSafeModelDir(modelsRoot, body.resumeModelId);
              if (!resumeDir) {
                return sendJson(res, 400, { error: 'Invalid resume model ID.' });
              }
              if (!fs.existsSync(resumeDir)) {
                return sendJson(res, 404, { error: `Resume model "${body.resumeModelId}" not found.` });
              }
            }

            if (
              body.variant !== undefined &&
              body.variant !== 'all' &&
              !ALL_VARIANTS.includes(body.variant)
            ) {
              return sendJson(res, 400, { error: 'Invalid variant specified.' });
            }
            const activation = body.activation ?? 'tanh';
            if (!ALLOWED_ACTIVATIONS.has(activation)) {
              return sendJson(res, 400, { error: 'Invalid activation function.' });
            }

            let warmstartGames: number;
            let tdGames: number;
            let lambdaVal: number;
            let alphaVal: number;
            let warmstartAlphaVal: number;
            let batchSize: number;
            let distillWeight: number;
            let evalGames: number;
            let workers: number;
            let seed: number;
            let logEvery: number;
            try {
              warmstartGames = parseFiniteInt(body.warmstartGames, 5000, 0, 1_000_000, 'warmstartGames');
              tdGames = parseFiniteInt(body.games, 2000, 0, 1_000_000, 'games');
              lambdaVal = parseFiniteFloat(body.lambda, 0.7, 0, 1, 'lambda');
              alphaVal = parseFiniteFloat(body.alpha, 0.0003, 0, 1, 'alpha');
              warmstartAlphaVal = parseFiniteFloat(body.warmstartAlpha, 0.0008, 0, 1, 'warmstartAlpha');
              batchSize = parseFiniteInt(body.batchSize, 32, 1, 4096, 'batchSize');
              distillWeight = parseFiniteFloat(body.distillWeight, 0.55, 0, 1, 'distillWeight');
              evalGames = parseFiniteInt(body.evalGames, 40, 0, 10_000, 'evalGames');
              workers = parseFiniteInt(
                body.workers,
                Math.min(4, Math.max(1, os.cpus().length)),
                1,
                Math.max(1, os.cpus().length * 2),
                'workers'
              );
              seed = parseFiniteInt(body.seed, 202611, -2_000_000_000, 2_000_000_000, 'seed');
              logEvery = parseFiniteInt(body.logEvery, 100, 1, 100_000, 'logEvery');
            } catch (err) {
              return sendJson(res, 400, {
                error: err instanceof Error ? err.message : 'Invalid training parameter.',
              });
            }

            ensureBundledSeeded();
            const variants: GameVariant[] =
              !body.variant || body.variant === 'all' ? ['1v1', '1v1v1', '2v2'] : [body.variant];

            const evalOnly = Boolean(body.evalOnly);
            const modelName = (body.modelName || `TD Run (${variants.join(',')})`).trim();
            const modelId = evalOnly ? (body.resumeModelId || 'eval-only') : slugifyId(modelName);
            const targetDir = evalOnly ? null : resolveSafeModelDir(modelsRoot, modelId);
            if (!evalOnly && !targetDir) {
              return sendJson(res, 400, { error: 'Generated invalid model ID.' });
            }
            const evalLogDir = evalOnly ? os.tmpdir() : targetDir!;

            const now = new Date().toISOString();
            if (targetDir) {
              fs.mkdirSync(targetDir, { recursive: true });
              // If resuming from an existing model, pre-copy any un-trained variants so the new model keeps complete coverage
              if (resumeDir) {
                for (const v of ALL_VARIANTS) {
                  const srcFile = path.join(resumeDir, `tdWeights.${v}.json`);
                  if (fs.existsSync(srcFile)) {
                    fs.copyFileSync(srcFile, path.join(targetDir, `tdWeights.${v}.json`));
                  }
                }
              }

              const initialMeta: StoredModelMeta = {
                id: modelId,
                name: modelName,
                notes: (body.notes ?? '').trim(),
                createdAt: now,
                updatedAt: now,
                ...(body.resumeModelId ? { resumedFrom: body.resumeModelId } : {}),
                lastTrainConfig: body,
                variants: {},
              };
              writeFileAtomicSync(
                path.join(targetDir, 'meta.json'),
                JSON.stringify(initialMeta, null, 2)
              );
            }

            trainCancelRequested = false;
            const job: TrainJobState = {
              id: `train_${Date.now()}`,
              running: true,
              modelId,
              modelName,
              variants,
              currentVariant: variants[0] ?? null,
              startedAt: now,
              finishedAt: null,
              exitCode: null,
              error: null,
              logs: [
                evalOnly
                  ? `Starting eval-only run on "${body.resumeModelId || 'bundled weights'}"`
                  : `Starting training into new model "${modelName}" (${modelId})`,
                body.resumeModelId
                  ? `Resuming from existing model "${body.resumeModelId}" (existing weights preserved untouched)`
                  : 'Initializing fresh funnel weights (existing weights untouched)',
              ],
              metrics: [],
              latestProgress: null,
            };
            trainJob = job;

            const { cmd, prefixArgs } = resolveTsxCommand();
            const runSequence = async () => {
              try {
                for (let i = 0; i < variants.length; i++) {
                  if (trainCancelRequested) break;
                  const v = variants[i];
                  job.currentVariant = v;

                  const outPath = targetDir
                    ? path.join(targetDir, `tdWeights.${v}.json`)
                    : path.join(evalLogDir, `tdWeights.eval.${v}.json`);
                  const args = [
                    ...prefixArgs,
                    path.join(rootDir, 'scripts', 'train-td.ts'),
                    '--variant',
                    v,
                    '--activation',
                    activation,
                    '--warmstart-games',
                    String(warmstartGames),
                    '--games',
                    String(tdGames),
                    '--lambda',
                    String(lambdaVal),
                    '--alpha',
                    String(alphaVal),
                    '--warmstart-alpha',
                    String(warmstartAlphaVal),
                    '--batch-size',
                    String(batchSize),
                    '--distill',
                    String(distillWeight),
                    '--eval-games',
                    String(evalGames),
                    '--workers',
                    String(workers),
                    '--seed',
                    String(seed + i * 10000),
                    '--log-every',
                    String(logEvery),
                    '--log-file',
                    path.join(evalLogDir, evalOnly ? `tdEval-${Date.now()}.log` : 'tdTraining.log'),
                    '--out',
                    outPath,
                  ];

                  if (resumeDir && fs.existsSync(path.join(resumeDir, `tdWeights.${v}.json`))) {
                    args.push('--resume', path.join(resumeDir, `tdWeights.${v}.json`));
                  }
                  if (evalOnly) {
                    args.push('--eval-only');
                  }

                  const code = await new Promise<number>((resolve) => {
                    let settled = false;
                    const finish = (exitCode: number) => {
                      if (settled) return;
                      settled = true;
                      if (activeTrainChild === child) {
                        activeTrainChild = null;
                      }
                      resolve(exitCode);
                    };

                    const child = spawn(cmd, args, {
                      cwd: rootDir,
                      shell: false,
                      stdio: ['ignore', 'pipe', 'pipe'],
                    });
                    activeTrainChild = child;

                    let stdoutBuf = '';
                    let stderrBuf = '';
                    const processLine = (trimmed: string) => {
                      if (!trimmed) return;
                      job.logs.push(trimmed);
                      if (job.logs.length > 500) {
                        job.logs.splice(0, job.logs.length - 500);
                      }
                      const pt = parseProgressLine(v, trimmed);
                      if (pt) {
                        job.latestProgress = pt;
                        job.metrics.push(pt);
                        if (job.metrics.length > 600) {
                          job.metrics.splice(0, job.metrics.length - 600);
                        }
                      }
                    };
                    const handleStream = (isErr: boolean) => (chunk: Buffer) => {
                      const text = chunk.toString('utf-8');
                      if (isErr) {
                        stderrBuf += text;
                        const lines = stderrBuf.split(/\r?\n/);
                        stderrBuf = lines.pop() ?? '';
                        for (const line of lines) processLine(line.trim());
                      } else {
                        stdoutBuf += text;
                        const lines = stdoutBuf.split(/\r?\n/);
                        stdoutBuf = lines.pop() ?? '';
                        for (const line of lines) processLine(line.trim());
                      }
                    };

                    child.stdout?.on('data', handleStream(false));
                    child.stderr?.on('data', handleStream(true));
                    child.on('error', (err) => {
                      job.logs.push(`Failed to launch trainer: ${err.message}`);
                      finish(1);
                    });
                    child.on('close', (exitCode) => {
                      if (stdoutBuf.trim()) processLine(stdoutBuf.trim());
                      if (stderrBuf.trim()) processLine(stderrBuf.trim());
                      finish(exitCode ?? 1);
                    });
                  });

                  if (code !== 0) {
                    job.exitCode = code;
                    job.error = trainCancelRequested
                      ? 'Training cancelled by user.'
                      : `Trainer exited with code ${code} on variant ${v}.`;
                    break;
                  }

                  if (targetDir) {
                    refreshModelMetaFromDisk(targetDir, modelName);
                  }
                }

                if (targetDir) {
                  refreshModelMetaFromDisk(targetDir, modelName);
                }
                if (job.exitCode === null) {
                  job.exitCode = trainCancelRequested ? 130 : 0;
                }
                if (trainCancelRequested && !job.error) {
                  job.error = 'Training cancelled by user.';
                }
                job.running = false;
                job.finishedAt = new Date().toISOString();
              } catch (err) {
                job.running = false;
                job.finishedAt = new Date().toISOString();
                job.exitCode = 1;
                job.error = err instanceof Error ? err.message : String(err);
              }
            };

            void runSequence();
            return sendJson(res, 200, job);
          }

          if (pathname === '/__trainer_api/train/status' && method === 'GET') {
            return sendJson(res, 200, { job: trainJob });
          }

          if (pathname === '/__trainer_api/train/stop' && method === 'POST') {
            trainCancelRequested = true;
            if (activeTrainChild) {
              activeTrainChild.kill('SIGTERM');
            }
            return sendJson(res, 200, { ok: true, job: trainJob });
          }

          if (pathname === '/__trainer_api/benchmark/start' && method === 'POST') {
            if (activeBenchChild || benchJob?.running) {
              return sendJson(res, 409, { error: 'A benchmark job is already running.' });
            }

            const body = await readJsonBody<{
              mode: 'matchup' | 'gauntlet' | 'round-robin';
              variant: GameVariant;
              games: number;
              seed?: number;
              workers?: number;
              contestants: Array<{
                id: string;
                label: string;
                backend: string;
                modelId?: string;
              }>;
            }>(req);

            const mode = body.mode || 'matchup';
            if (!ALLOWED_BENCH_MODES.has(mode)) {
              return sendJson(res, 400, { error: 'Invalid benchmark mode.' });
            }
            const variant = body.variant || '1v1';
            if (!ALL_VARIANTS.includes(variant)) {
              return sendJson(res, 400, { error: 'Invalid benchmark variant.' });
            }
            if (!Array.isArray(body.contestants) || body.contestants.length < 2) {
              return sendJson(res, 400, { error: 'Select at least 2 contestants to compare.' });
            }

            let games: number;
            let seed: number;
            let workers: number;
            try {
              games = parseFiniteInt(body.games, 40, 2, 100_000, 'games');
              seed = parseFiniteInt(body.seed, 202611, -2_000_000_000, 2_000_000_000, 'seed');
              workers = parseFiniteInt(
                body.workers,
                Math.min(8, Math.max(1, os.cpus().length - 1 || 1)),
                1,
                Math.max(1, os.cpus().length * 2),
                'workers'
              );
            } catch (err) {
              return sendJson(res, 400, {
                error: err instanceof Error ? err.message : 'Invalid benchmark parameter.',
              });
            }

            const resolvedContestants = [];
            for (const c of body.contestants) {
              if (!c || typeof c.id !== 'string' || typeof c.label !== 'string' || !ALLOWED_BACKENDS.has(c.backend)) {
                return sendJson(res, 400, { error: 'Invalid contestant configuration.' });
              }
              let weightsPath: string | undefined;
              if (c.backend !== 'heuristic' && c.modelId) {
                const cDir = resolveSafeModelDir(modelsRoot, c.modelId);
                if (!cDir) {
                  return sendJson(res, 400, { error: `Invalid contestant model ID: ${c.modelId}` });
                }
                weightsPath = path.join(cDir, `tdWeights.${variant}.json`);
              }
              resolvedContestants.push({
                id: c.id,
                label: c.label,
                backend: c.backend,
                ...(weightsPath ? { weightsPath } : {}),
              });
            }

            fs.mkdirSync(modelsRoot, { recursive: true });
            const jobCfgPath = path.join(modelsRoot, '.last-benchmark-job.json');
            writeFileAtomicSync(
              jobCfgPath,
              JSON.stringify(
                {
                  mode,
                  variant,
                  games,
                  seed,
                  workers,
                  contestants: resolvedContestants,
                },
                null,
                2
              )
            );

            benchCancelRequested = false;
            const job: BenchmarkJobState = {
              id: `bench_${Date.now()}`,
              running: true,
              startedAt: new Date().toISOString(),
              finishedAt: null,
              exitCode: null,
              error: null,
              progress: {
                doneGames: 0,
                totalGames: games,
                pairIndex: 1,
                totalPairs: 1,
                pairLabel: 'Starting...',
              },
              logs: [`Running ${mode} benchmark (${variant}, ${games} games/pair)`],
              result: null,
            };
            benchJob = job;

            const { cmd, prefixArgs } = resolveTsxCommand();
            const child = spawn(
              cmd,
              [
                ...prefixArgs,
                path.join(rootDir, 'scripts', 'compare-models.ts'),
                '--config',
                jobCfgPath,
              ],
              {
                cwd: rootDir,
                shell: false,
                stdio: ['ignore', 'pipe', 'pipe'],
              }
            );
            activeBenchChild = child;

            let stdoutBuf = '';
            let stderrBuf = '';
            const processLine = (line: string) => {
              if (line.startsWith('__COMPARE_JSON__')) {
                try {
                  const msg = JSON.parse(line.slice('__COMPARE_JSON__'.length)) as {
                    type: string;
                    payload: unknown;
                  };
                  if (msg.type === 'progress') {
                    job.progress = msg.payload as BenchmarkJobState['progress'];
                  } else if (msg.type === 'result') {
                    job.result = msg.payload;
                  }
                } catch {
                  // ignore malformed line
                }
              } else if (line.trim()) {
                job.logs.push(line.trim());
                if (job.logs.length > 500) {
                  job.logs.splice(0, job.logs.length - 500);
                }
              }
            };
            const handleChunk = (isErr: boolean) => (chunk: Buffer) => {
              const text = chunk.toString('utf-8');
              if (isErr) {
                stderrBuf += text;
                const lines = stderrBuf.split(/\r?\n/);
                stderrBuf = lines.pop() ?? '';
                for (const line of lines) processLine(line);
              } else {
                stdoutBuf += text;
                const lines = stdoutBuf.split(/\r?\n/);
                stdoutBuf = lines.pop() ?? '';
                for (const line of lines) processLine(line);
              }
            };

            child.stdout?.on('data', handleChunk(false));
            child.stderr?.on('data', handleChunk(true));
            child.on('error', (err) => {
              if (activeBenchChild === child) activeBenchChild = null;
              job.logs.push(`Failed to launch benchmark: ${err.message}`);
              job.running = false;
              job.finishedAt = new Date().toISOString();
              job.exitCode = 1;
              job.error = err.message;
            });
            child.on('close', (code) => {
              if (stdoutBuf.trim()) processLine(stdoutBuf);
              if (stderrBuf.trim()) processLine(stderrBuf);
              if (activeBenchChild === child) activeBenchChild = null;
              job.running = false;
              job.finishedAt = new Date().toISOString();
              job.exitCode = code ?? (benchCancelRequested ? 130 : 1);
              if (benchCancelRequested) {
                job.error = 'Benchmark cancelled by user.';
              } else if (code !== 0 && !job.error) {
                job.error =
                  job.logs[job.logs.length - 1] ||
                  `Benchmark exited with code ${code ?? 1}.`;
              }
            });

            return sendJson(res, 200, job);
          }

          if (pathname === '/__trainer_api/benchmark/status' && method === 'GET') {
            return sendJson(res, 200, { job: benchJob });
          }

          if (pathname === '/__trainer_api/benchmark/stop' && method === 'POST') {
            benchCancelRequested = true;
            if (activeBenchChild) {
              activeBenchChild.kill('SIGTERM');
            } else if (benchJob?.running) {
              benchJob.running = false;
              benchJob.finishedAt = new Date().toISOString();
              benchJob.error = 'Benchmark cancelled by user.';
            }
            return sendJson(res, 200, { ok: true, job: benchJob });
          }

          return sendJson(res, 404, { error: 'Unknown trainer API endpoint.' });
        } catch (err) {
          return sendJson(res, 500, {
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });
    },
  };
}
