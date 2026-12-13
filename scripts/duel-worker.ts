import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import { parentPort } from 'node:worker_threads';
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

class OldCommitBridge {
  readonly worktreeDir: string;
  private child: ChildProcess;
  private nextId = 1;
  private inflight = new Map<
    number,
    { resolve: (a: TurnAction) => void; reject: (e: unknown) => void }
  >();

  constructor(worktreeDir: string) {
    this.worktreeDir = worktreeDir;
    const responderPath = path.join(worktreeDir, '.duel_responder.ts');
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

async function runSingleDuelGame(
  task: DuelWorkerRunTask,
  g: number,
  bridge: OldCommitBridge,
  featBuf: Float32Array,
  ws: ReturnType<typeof createForwardWorkspace>
): Promise<DuelMatchResult> {
  const seatCount = task.variant === '1v1' ? 2 : task.variant === '1v1v1' ? 3 : 4;
  const newSeatIds = new Set<string>();
  let gameSeed: number;
  if (task.variant === '1v1') {
    gameSeed = task.seed + Math.floor(g / 2) * 101;
    newSeatIds.add(g % 2 === 1 ? 'p2' : 'p1');
  } else if (task.variant === '2v2') {
    gameSeed = task.seed + Math.floor(g / 2) * 101;
    if (g % 2 === 1) {
      newSeatIds.add('p2');
      newSeatIds.add('p4');
    } else {
      newSeatIds.add('p1');
      newSeatIds.add('p3');
    }
  } else {
    gameSeed = task.seed + Math.floor(g / 3) * 101;
    newSeatIds.add(`p${(g % 3) + 1}`);
  }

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
