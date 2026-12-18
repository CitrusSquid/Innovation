import { createRequire } from 'node:module';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { parentPort } from 'node:worker_threads';
import { applyAction, createGame } from '../src/engine/engine';
import { projectPlayerView } from '../src/engine/playerView';
import { formatVictoryDetailLabel } from '../src/engine/tdBenchmark';
import { getTDInputSize } from '../src/engine/tdFeatures';
import { createForwardWorkspace } from '../src/engine/tdNetwork';
import { getSymmetricChallengerSeats } from '../src/engine/tdTrainer';
import {
  chooseActionForBackend,
  type CanonicalAIBackend,
} from '../src/engine/tdWeights';
import type { GameVariant, PlayerView, TurnAction } from '../src/engine/types';

export interface DuelWorkerRunTask {
  type: 'run';
  id: number;
  worktreeDir: string;
  variant: GameVariant;
  newBackend: CanonicalAIBackend;
  oldBackend: string;
  seed: number;
  maxTurns: number;
  gameIndices: number[];
}

export interface DuelWorkerShutdownTask {
  type: 'shutdown';
  id: number;
}

export type DuelWorkerTask = DuelWorkerRunTask | DuelWorkerShutdownTask;

export interface DuelMatchResult {
  gameIndex: number;
  winner: 'new' | 'old' | 'draw';
  drawCredit: number;
  turns: number;
  reasonLabel: string;
}

export interface DuelWorkerResponse {
  id: number;
  type: 'run' | 'shutdown';
  results?: DuelMatchResult[];
}

function makeSeededRng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function resolveTsxCliPath(): string {
  try {
    const req = createRequire(import.meta.url);
    return req.resolve('tsx/cli');
  } catch {
    const fallback = path.resolve('node_modules/tsx/dist/cli.mjs');
    if (fs.existsSync(fallback)) return fallback;
    throw new Error('Could not resolve tsx CLI entry point.');
  }
}

class OldCommitBridge {
  readonly worktreeDir: string;
  private child: ChildProcess;
  private nextId = 1;
  private closed = false;
  private inflight = new Map<
    number,
    { resolve: (a: TurnAction) => void; reject: (e: unknown) => void }
  >();

  constructor(worktreeDir: string) {
    this.worktreeDir = worktreeDir;
    const responderPath = path.join(worktreeDir, '.duel_responder.ts');
    const tsxCli = resolveTsxCliPath();
    this.child = spawn(process.execPath, [tsxCli, responderPath], {
      cwd: worktreeDir,
      stdio: ['pipe', 'pipe', 'inherit'],
    });

    const failAll = (err: unknown) => {
      if (this.inflight.size > 0) {
        const error = err instanceof Error ? err : new Error(String(err));
        for (const [, p] of this.inflight) p.reject(error);
        this.inflight.clear();
      }
    };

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
        failAll(err);
      }
    });

    this.child.on('error', (err) => failAll(err));
    this.child.stdin?.on('error', (err) => {
      if (!this.closed) failAll(err);
    });
    this.child.on('exit', (code) => {
      if (!this.closed) {
        failAll(new Error(`Old-commit responder exited unexpectedly (code=${String(code)})`));
      }
    });
  }

  chooseAction(view: PlayerView, backend: string, rngSeed: number): Promise<TurnAction> {
    if (this.closed || !this.child.stdin || this.child.stdin.destroyed) {
      return Promise.reject(new Error('OldCommitBridge is closed'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.inflight.set(id, { resolve, reject });
      try {
        this.child.stdin!.write(JSON.stringify({ id, view, backend, rngSeed }) + '\n', (err) => {
          if (err) {
            const entry = this.inflight.get(id);
            if (entry) {
              this.inflight.delete(id);
              entry.reject(err);
            }
          }
        });
      } catch (err) {
        this.inflight.delete(id);
        reject(err);
      }
    });
  }

  async close(): Promise<void> {
    this.closed = true;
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

async function runSingleDuelGame(
  task: DuelWorkerRunTask,
  g: number,
  bridge: OldCommitBridge,
  featBuf: Float32Array,
  ws: ReturnType<typeof createForwardWorkspace>
): Promise<DuelMatchResult> {
  const seatCount = task.variant === '1v1' ? 2 : task.variant === '1v1v1' ? 3 : 4;
  const { seed: gameSeed, challengerIds: newSeatIds } = getSymmetricChallengerSeats(
    task.variant,
    g,
    task.seed
  );

  const state = createGame({
    variant: task.variant,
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

  while (state.phase !== 'gameover' && state.turnNumber <= task.maxTurns && steps < 4000) {
    steps += 1;
    const actorId =
      state.pendingPrompts[0]?.playerId ?? state.players[state.currentPlayerIndex]?.id;
    if (!actorId) break;
    const pv = projectPlayerView(state, actorId);

    let action: TurnAction;
    if (newSeatIds.has(actorId)) {
      action = chooseActionForBackend(pv, task.newBackend, undefined, {
        rng,
        featureBuf: featBuf,
        workspace: ws,
      });
    } else {
      actionRngSeed = (Math.imul(actionRngSeed, 1664525) + 1013904223) >>> 0;
      action = await bridge.chooseAction(pv, task.oldBackend, actionRngSeed);
    }

    applyAction(state, action, { mutateInPlace: true });
  }

  const reasonLabel = formatVictoryDetailLabel(
    state.victory?.reason ?? 'turn_cap',
    state.victory?.summary
  );
  const winners = state.victory?.winnerPlayerIds ?? [];
  const winner: 'new' | 'old' | 'draw' =
    winners.length === 0
      ? 'draw'
      : winners.some((id) => newSeatIds.has(id))
      ? 'new'
      : 'old';

  return {
    gameIndex: g,
    winner,
    drawCredit: winner === 'draw' ? newSeatIds.size / seatCount : 0,
    turns: state.turnNumber,
    reasonLabel,
  };
}

if (parentPort) {
  let bridge: OldCommitBridge | null = null;
  let cachedInputVariant: GameVariant | null = null;
  let featBuf: Float32Array | null = null;
  let ws: ReturnType<typeof createForwardWorkspace> | null = null;

  parentPort.on('message', async (req: DuelWorkerTask) => {
    try {
      if (req.type === 'shutdown') {
        if (bridge) {
          await bridge.close();
          bridge = null;
        }
        const resp: DuelWorkerResponse = { id: req.id, type: 'shutdown' };
        parentPort!.postMessage(resp);
        return;
      }

      if (!bridge || bridge.worktreeDir !== req.worktreeDir) {
        if (bridge) await bridge.close();
        bridge = new OldCommitBridge(req.worktreeDir);
      }
      if (!featBuf || !ws || cachedInputVariant !== req.variant) {
        const inputSize = getTDInputSize(req.variant);
        featBuf = new Float32Array(inputSize);
        ws = createForwardWorkspace(req.variant === '1v1v1' ? 3 : 2, inputSize);
        cachedInputVariant = req.variant;
      }

      const results: DuelMatchResult[] = [];
      for (const g of req.gameIndices) {
        results.push(await runSingleDuelGame(req, g, bridge, featBuf, ws));
      }
      const resp: DuelWorkerResponse = { id: req.id, type: 'run', results };
      parentPort!.postMessage(resp);
    } catch (err) {
      if (bridge) {
        await bridge.close();
        bridge = null;
      }
      throw err;
    }
  });
}
