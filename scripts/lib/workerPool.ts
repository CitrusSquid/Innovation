import { Worker } from 'node:worker_threads';

export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export interface ScriptWorkerPoolOptions<TReq extends { id: number }, TResp extends { id: number }> {
  onBeforeClose?: (pool: ScriptWorkerPool<TReq, TResp>, workerIndex: number) => Promise<void>;
}

/**
 * Generic typed worker pool for CLI scripts (`train-td`, `benchmark-ai`, `compare-models`, `duel-vs-git`).
 * Rejects pending requests on worker errors, unexpected exits, or postMessage failures.
 */
export class ScriptWorkerPool<
  TReq extends { id: number },
  TResp extends { id: number },
> {
  private workers: Worker[] = [];
  private nextId = 1;
  private closing = false;
  private inflight = new Map<
    number,
    { resolve: (r: TResp) => void; reject: (err: unknown) => void; workerIdx: number }
  >();
  private onBeforeClose?: ScriptWorkerPoolOptions<TReq, TResp>['onBeforeClose'];

  constructor(
    workerUrl: URL,
    size: number,
    options?: ScriptWorkerPoolOptions<TReq, TResp>
  ) {
    this.onBeforeClose = options?.onBeforeClose;
    const execArgv = process.execArgv.filter((a) => !a.startsWith('--eval'));

    for (let i = 0; i < size; i++) {
      const workerIdx = i;
      const w = new Worker(workerUrl, { execArgv });

      w.on('message', (msg: TResp) => {
        const entry = this.inflight.get(msg.id);
        if (entry) {
          this.inflight.delete(msg.id);
          entry.resolve(msg);
        }
      });

      const rejectWorkerInflight = (err: unknown) => {
        for (const [id, entry] of Array.from(this.inflight.entries())) {
          if (entry.workerIdx === workerIdx) {
            this.inflight.delete(id);
            entry.reject(err);
          }
        }
      };

      w.on('error', (err) => {
        if (!this.closing) {
          rejectWorkerInflight(err instanceof Error ? err : new Error(String(err)));
        }
      });

      w.on('exit', (code) => {
        if (!this.closing) {
          const msg = `Worker #${workerIdx} exited unexpectedly (code=${String(code)})`;
          rejectWorkerInflight(new Error(msg));
        }
      });

      this.workers.push(w);
    }
  }

  run(workerIndex: number, reqWithoutId: DistributiveOmit<TReq, 'id'>): Promise<TResp> {
    if (this.closing || this.workers.length === 0) {
      return Promise.reject(new Error('WorkerPool is closed.'));
    }
    const id = this.nextId++;
    const idx = ((workerIndex % this.workers.length) + this.workers.length) % this.workers.length;
    const req = { ...reqWithoutId, id } as unknown as TReq;
    return new Promise((resolve, reject) => {
      this.inflight.set(id, { resolve, reject, workerIdx: idx });
      try {
        this.workers[idx].postMessage(req);
      } catch (err) {
        this.inflight.delete(id);
        reject(err);
      }
    });
  }

  async close(): Promise<void> {
    if (this.onBeforeClose && !this.closing) {
      await Promise.all(
        this.workers.map((_, idx) => this.onBeforeClose!(this, idx).catch(() => undefined))
      );
    }
    this.closing = true;
    const closeErr = new Error('WorkerPool closed.');
    for (const [, entry] of this.inflight) {
      entry.reject(closeErr);
    }
    this.inflight.clear();
    await Promise.all(
      this.workers.map((w) =>
        w.terminate().catch(() => undefined)
      )
    );
    this.workers = [];
  }
}
