import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { applyAction, createGame } from '../src/engine/engine';
import { projectPlayerView } from '../src/engine/playerView';
import { formatVictoryDetailLabel } from '../src/engine/tdBenchmark';
import { getTDInputSize } from '../src/engine/tdFeatures';
import { createForwardWorkspace } from '../src/engine/tdNetwork';
import {
  chooseActionForBackend,
  type CanonicalAIBackend,
} from '../src/engine/tdWeights';
import type { GameVariant, PlayerView, TurnAction } from '../src/engine/types';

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
`.trim());
    process.exit(0);
  }

  const variantRaw = (getVal('--variant') ?? '1v1').toLowerCase();
  if (variantRaw !== '1v1' && variantRaw !== '1v1v1' && variantRaw !== '2v2') {
    throw new Error(`Invalid --variant "${variantRaw}". Use 1v1, 1v1v1, or 2v2.`);
  }

  return {
    oldRef: getVal('--old-ref') ?? 'HEAD',
    variant: variantRaw as GameVariant,
    games: Math.max(1, Number(getVal('--games') ?? 40)),
    newBackend: parseBackend(getVal('--new-backend') ?? 'td_expert'),
    oldBackend: parseOldBackend(getVal('--old-backend') ?? 'td_full'),
    seed: Number(getVal('--seed') ?? 202611),
    maxTurns: Math.max(10, Number(getVal('--max-turns') ?? 450)),
  };
}

function makeSeededRng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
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

class OldCommitBridge {
  private child: ChildProcess;
  private nextId = 1;
  private inflight = new Map<number, { resolve: (a: TurnAction) => void; reject: (e: unknown) => void }>();

  constructor(worktreeDir: string) {
    const responderPath = path.join(worktreeDir, '.duel_responder.ts');
    fs.writeFileSync(responderPath, RESPONDER_SOURCE, 'utf-8');
    const tsxCli = path.resolve('node_modules/tsx/dist/cli.mjs');
    this.child = spawn(process.execPath, [tsxCli, responderPath], {
      cwd: worktreeDir,
      stdio: ['pipe', 'pipe', 'inherit'],
    });

    const rl = readline.createInterface({ input: this.child.stdout!, crlfDelay: Infinity });
    rl.on('line', (line: string) => {
      if (!line.trim()) return;
      try {
        const msg = JSON.parse(line) as { id: number; action: TurnAction };
        const entry = this.inflight.get(msg.id);
        if (entry) {
          this.inflight.delete(msg.id);
          entry.resolve(msg.action);
        }
      } catch (err) {
        for (const [, p] of this.inflight) p.reject(err);
        this.inflight.clear();
      }
    });

    this.child.on('exit', (code) => {
      if (this.inflight.size > 0) {
        const err = new Error(`Old-commit responder exited unexpectedly (code=${String(code)})`);
        for (const [, p] of this.inflight) p.reject(err);
        this.inflight.clear();
      }
    });
  }

  chooseAction(view: PlayerView, backend: string, rngSeed: number): Promise<TurnAction> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.inflight.set(id, { resolve, reject });
      this.child.stdin!.write(JSON.stringify({ id, view, backend, rngSeed }) + '\n');
    });
  }

  async close(): Promise<void> {
    if (this.child.exitCode !== null || this.child.killed) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        try {
          this.child.kill('SIGKILL');
        } catch {
          // ignore
        }
        resolve();
      }, 1500);
      this.child.once('close', () => {
        clearTimeout(timer);
        resolve();
      });
      try {
        this.child.stdin?.end();
      } catch {
        // ignore
      }
      try {
        this.child.kill();
      } catch {
        clearTimeout(timer);
        resolve();
      }
    });
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const repoRoot = process.cwd();
  const worktreeDir = path.resolve(repoRoot, '.duel-old-worktree');
  let bridge: OldCommitBridge | null = null;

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
    if (bridge) {
      await bridge.close();
      bridge = null;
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

    console.log(
      `=== Cross-Commit Duel: New (${args.newBackend}) vs Old @ ${args.oldRef} (${resolvedSha}, ${args.oldBackend}) | ${args.variant} | ${args.games} games ===`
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
    bridge = new OldCommitBridge(worktreeDir);

    const seatCount = args.variant === '1v1' ? 2 : args.variant === '1v1v1' ? 3 : 4;
    const inputSize = getTDInputSize(args.variant);
    const featBuf = new Float32Array(inputSize);
    const ws = createForwardWorkspace(args.variant === '1v1v1' ? 3 : 2, inputSize);

    let newWins = 0;
    let oldWins = 0;
    let draws = 0;
    let totalTurns = 0;
    const reasons: Record<string, number> = {};
    const reportEvery = args.games <= 10 ? 1 : 5;
    const t0 = Date.now();

    for (let g = 0; g < args.games; g++) {
      const newSeatIds = new Set<string>();
      let gameSeed: number;
      if (args.variant === '1v1') {
        gameSeed = args.seed + Math.floor(g / 2) * 101;
        newSeatIds.add(g % 2 === 1 ? 'p2' : 'p1');
      } else if (args.variant === '2v2') {
        gameSeed = args.seed + Math.floor(g / 2) * 101;
        if (g % 2 === 1) {
          newSeatIds.add('p2');
          newSeatIds.add('p4');
        } else {
          newSeatIds.add('p1');
          newSeatIds.add('p3');
        }
      } else {
        gameSeed = args.seed + Math.floor(g / 3) * 101;
        newSeatIds.add(`p${(g % 3) + 1}`);
      }

      const state = createGame({
        variant: args.variant,
        controlMode: 'vs_ai',
        playerNames: Array.from({ length: seatCount }, (_, idx) => {
          const pid = `p${idx + 1}`;
          return newSeatIds.has(pid) ? `New_${pid}` : `Old_${pid}`;
        }),
        playerIsAI: Array.from({ length: seatCount }, () => true),
        seed: gameSeed,
        fastSimulation: true,
      });

      const rng = makeSeededRng(gameSeed + 7919);
      let actionRngSeed = (gameSeed + 1337) >>> 0 || 1;
      let steps = 0;

      while (state.phase !== 'gameover' && state.turnNumber <= args.maxTurns && steps < 4000) {
        steps += 1;
        const actorId =
          state.pendingPrompts[0]?.playerId ?? state.players[state.currentPlayerIndex]?.id;
        if (!actorId) break;
        const pv = projectPlayerView(state, actorId);

        let action: TurnAction;
        if (newSeatIds.has(actorId)) {
          action = chooseActionForBackend(pv, args.newBackend, undefined, {
            rng,
            featureBuf: featBuf,
            workspace: ws,
          });
        } else {
          actionRngSeed = (Math.imul(actionRngSeed, 1664525) + 1013904223) >>> 0;
          action = await bridge.chooseAction(pv, args.oldBackend, actionRngSeed);
        }

        applyAction(state, action, { mutateInPlace: true });
      }

      totalTurns += state.turnNumber;
      const reasonLabel = formatVictoryDetailLabel(
        state.victory?.reason ?? 'turn_cap',
        state.victory?.summary
      );
      reasons[reasonLabel] = (reasons[reasonLabel] ?? 0) + 1;

      const winners = state.victory?.winnerPlayerIds ?? [];
      if (winners.length === 0) {
        draws += 1;
      } else if (winners.some((id) => newSeatIds.has(id))) {
        newWins += 1;
      } else {
        oldWins += 1;
      }

      const done = g + 1;
      if (done % reportEvery === 0 || done === args.games) {
        const rate = ((newWins + 0.5 * draws) / done) * 100;
        const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
        console.log(
          `  [${done}/${args.games}] New ${newWins}W - ${oldWins}L - ${draws}D (${rate.toFixed(1)}%) | avgTurns=${(totalTurns / done).toFixed(1)} | ${elapsed}s`
        );
      }
    }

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
