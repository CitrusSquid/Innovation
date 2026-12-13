import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import type { CanonicalAIBackend } from '../src/engine/tdWeights';
import type { GameVariant } from '../src/engine/types';
import type {
  DuelMatchResult,
  DuelWorkerResponse,
  DuelWorkerTask,
} from './duel-worker';

function parseBackend(raw: string): CanonicalAIBackend {
  const norm = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  switch (norm) {
    case 'heuristic':
    case 'heur':
    case 'h':
      return 'heuristic';
    case 'td_very_easy':
    case 'very_easy':
    case 'veasy':
      return 'td_very_easy';
    case 'td_easy':
    case 'easy':
      return 'td_easy';
    case 'td_medium':
    case 'med':
    case 'medium':
      return 'td_medium';
    case 'td_hard':
    case 'hard':
      return 'td_hard';
    case 'td_expert':
    case 'expert':
    case 'td_full':
    case 'full':
    case 'td':
      return 'td_expert';
    default:
      throw new Error(
        `Unknown backend "${raw}". Use heuristic, td_very_easy, td_easy, td_medium, td_hard, or td_expert.`
      );
  }
}

function parseOldBackend(raw: string): string {
  const norm = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  switch (norm) {
    case 'heuristic':
    case 'heur':
    case 'h':
      return 'heuristic';
    case 'td_easy':
    case 'easy':
      return 'td_easy';
    case 'td_medium':
    case 'med':
    case 'medium':
      return 'td_medium';
    case 'td_hard':
    case 'hard':
      return 'td_hard';
    case 'td_full':
    case 'full':
    case 'td':
    case 'td_expert':
    case 'expert':
      return 'td_full';
    default:
      return raw.trim();
  }
}

function parseArgs(argv: string[]) {
  const getVal = (flag: string): string | undefined => {
    const idx = argv.indexOf(flag);
    return idx !== -1 && idx + 1 < argv.length ? argv[idx + 1] : undefined;
  };

  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(`
Head-to-Head Cross-Commit AI Duel (zero src/ legacy clutter)

Usage:
  npx tsx scripts/duel-vs-git.ts [options]

Options:
  --old-ref <ref>       Git commit/branch/tag for the Old AI (default: HEAD)
  --variant <v>         1v1 | 1v1v1 | 2v2 (default: 1v1)
  --games <N>           Number of paired matches (default: 40)
  --new-backend <tier>  Working-tree AI tier (default: td_expert)
  --old-backend <tier>  Old-commit AI tier (default: td_full)
  --seed <N>            Base deterministic seed (default: 202611)
  --max-turns <N>       Turn cap per game (default: 450)
  --workers <N>         Parallel worker threads (default: auto up to 8)
`.trim());
    process.exit(0);
  }

  const variantRaw = (getVal('--variant') ?? '1v1').toLowerCase();
  if (variantRaw !== '1v1' && variantRaw !== '1v1v1' && variantRaw !== '2v2') {
    throw new Error(`Invalid --variant "${variantRaw}". Use 1v1, 1v1v1, or 2v2.`);
  }

  const defaultWorkers = Math.max(1, Math.min(8, Math.floor(os.cpus().length / 2)));

  return {
    oldRef: getVal('--old-ref') ?? 'HEAD',
    variant: variantRaw as GameVariant,
    games: Math.max(1, Number(getVal('--games') ?? 40)),
    newBackend: parseBackend(getVal('--new-backend') ?? 'td_expert'),
    oldBackend: parseOldBackend(getVal('--old-backend') ?? 'td_full'),
    seed: Number(getVal('--seed') ?? 202611),
    maxTurns: Math.max(10, Number(getVal('--max-turns') ?? 450)),
    workers: Math.max(1, Number(getVal('--workers') ?? defaultWorkers)),
  };
}

const RESPONDER_SOURCE = `
import readline from 'node:readline';
import { chooseActionForBackend } from './src/engine/tdWeights';

function makeSeededRng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line: string) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  const rng = makeSeededRng(req.rngSeed);
  const action = chooseActionForBackend(req.view, req.backend, undefined, { rng });
  process.stdout.write(JSON.stringify({ id: req.id, action }) + '\\n');
});
`;

class DuelWorkerPool {
  private workers: Worker[] = [];
  private nextId = 1;
  private inflight = new Map<
    number,
    { resolve: (r: DuelWorkerResponse) => void; reject: (err: unknown) => void }
  >();

  constructor(size: number) {
    const workerUrl = new URL('./duel-worker.ts', import.meta.url);
    const execArgv = process.execArgv.filter((a) => !a.startsWith('--eval'));
    for (let i = 0; i < size; i++) {
      const w = new Worker(workerUrl, { execArgv });
      w.on('message', (msg: DuelWorkerResponse) => {
        const cb = this.inflight.get(msg.id);
        if (cb) {
          this.inflight.delete(msg.id);
          cb.resolve(msg);
        }
      });
      w.on('error', (err) => {
        for (const cb of this.inflight.values()) cb.reject(err);
        this.inflight.clear();
      });
      this.workers.push(w);
    }
  }

  run(workerIdx: number, task: DuelWorkerTask): Promise<DuelWorkerResponse> {
    return new Promise((resolve, reject) => {
      this.inflight.set(task.id, { resolve, reject });
      this.workers[workerIdx].postMessage(task);
    });
  }

  nextTaskId(): number {
    return this.nextId++;
  }

  async close(): Promise<void> {
    await Promise.all(
      this.workers.map(async (w, idx) => {
        try {
          await Promise.race([
            this.run(idx, { type: 'shutdown', id: this.nextTaskId() }),
            new Promise((resolve) => setTimeout(resolve, 2500)),
          ]);
        } catch {
          // ignore
        }
        try {
          await w.terminate();
        } catch {
          // ignore
        }
      })
    );
    this.workers = [];
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const repoRoot = process.cwd();
  const worktreeDir = path.resolve(repoRoot, '.duel-old-worktree');
  let pool: DuelWorkerPool | null = null;

  const cleanupSync = () => {
    try {
      if (fs.existsSync(worktreeDir)) {
        fs.rmSync(worktreeDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
    } catch {
      // ignore
    }
  };

  const cleanup = async () => {
    if (pool) {
      await pool.close();
      pool = null;
    }
    cleanupSync();
  };

  const onSig = () => {
    cleanupSync();
    process.exit(130);
  };
  process.on('SIGINT', onSig);
  process.on('SIGTERM', onSig);

  try {
    await cleanup();
    const resolvedSha = execFileSync('git', ['rev-parse', '--short', args.oldRef], {
      cwd: repoRoot,
      encoding: 'utf-8',
    }).trim();
    const numWorkers = Math.min(args.workers, args.games);

    console.log(
      `=== Cross-Commit Duel: New (${args.newBackend}) vs Old @ ${args.oldRef} (${resolvedSha}, ${args.oldBackend}) | ${args.variant} | ${args.games} games | ${numWorkers} workers ===`
    );

    fs.mkdirSync(worktreeDir, { recursive: true });
    const tarPath = path.join(worktreeDir, 'old.tar');
    execFileSync(
      'git',
      ['archive', '--format=tar', '-o', tarPath, args.oldRef, 'src', 'package.json', 'tsconfig.json'],
      { cwd: repoRoot, stdio: 'pipe' }
    );
    execFileSync('tar', ['-xf', tarPath, '-C', worktreeDir], { stdio: 'pipe' });
    fs.rmSync(tarPath, { force: true });
    fs.writeFileSync(path.join(worktreeDir, '.duel_responder.ts'), RESPONDER_SOURCE, 'utf-8');

    pool = new DuelWorkerPool(numWorkers);

    let newWins = 0;
    let oldWins = 0;
    let draws = 0;
    let totalTurns = 0;
    let done = 0;
    const reasons: Record<string, number> = {};
    const reportEvery = args.games <= 10 ? 1 : 5;
    let nextReport = reportEvery;
    let nextGame = 0;
    const t0 = Date.now();

    await Promise.all(
      Array.from({ length: numWorkers }, async (_, workerIdx) => {
        while (nextGame < args.games) {
          const g = nextGame++;
          const resp = await pool!.run(workerIdx, {
            type: 'run',
            id: pool!.nextTaskId(),
            worktreeDir,
            variant: args.variant,
            newBackend: args.newBackend,
            oldBackend: args.oldBackend,
            seed: args.seed,
            maxTurns: args.maxTurns,
            gameIndices: [g],
          });
          for (const res of resp.results ?? []) {
            done += 1;
            totalTurns += res.turns;
            reasons[res.reasonLabel] = (reasons[res.reasonLabel] ?? 0) + 1;
            if (res.winner === 'new') newWins += 1;
            else if (res.winner === 'old') oldWins += 1;
            else draws += 1;
          }
          if (done >= nextReport || done === args.games) {
            while (nextReport <= done) nextReport += reportEvery;
            const rate = ((newWins + 0.5 * draws) / done) * 100;
            const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
            console.log(
              `  [${done}/${args.games}] New ${newWins}W - ${oldWins}L - ${draws}D (${rate.toFixed(1)}%) | avgTurns=${(totalTurns / done).toFixed(1)} | ${elapsed}s`
            );
          }
        }
      })
    );

    const p = (newWins + 0.5 * draws) / args.games;
    const ci95 = 1.96 * Math.sqrt((p * (1 - p)) / args.games);
    const parity = args.variant === '1v1v1' ? '33.3%' : '50.0%';

    console.log('');
    console.log(
      `FINAL RESULT (${args.variant}): New (${args.newBackend}) ${newWins}W - ${oldWins}L - ${draws}D | Win Rate ${(p * 100).toFixed(1)}% ± ${(ci95 * 100).toFixed(1)}% (parity ${parity}) | Avg ${(totalTurns / args.games).toFixed(1)} turns`
    );
    console.log(
      `Victory Breakdown: ${Object.entries(reasons)
        .sort((a, b) => b[1] - a[1])
        .map(([k, v]) => `${k}=${v}`)
        .join(', ')}`
    );
  } finally {
    process.off('SIGINT', onSig);
    process.off('SIGTERM', onSig);
    await cleanup();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
