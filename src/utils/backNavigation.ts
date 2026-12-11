export interface BackHistoryState {
  __innBack: true;
  depth: number;
  token: string;
}

export interface HistoryAdapter {
  getState: () => unknown;
  replaceState: (data: unknown) => void;
  pushState: (data: unknown) => void;
  go: (delta: number) => void;
}

interface RegisteredBackHandler {
  id: string;
  priority: number;
  seq: number;
  onBack: () => void;
}

const DEFAULT_SYNC_TIMEOUT_MS = 250;
const POP_FALLBACK_RECONCILE_MS = 60;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function buildBackHistoryState(
  depth: number,
  token: string,
  baseState?: unknown
): BackHistoryState & Record<string, unknown> {
  const extra = isPlainRecord(baseState) ? baseState : {};
  return {
    ...extra,
    __innBack: true,
    depth,
    token,
  };
}

export function createBrowserHistoryAdapter(): HistoryAdapter | null {
  if (typeof window === 'undefined' || !window.history) return null;
  return {
    getState: () => window.history.state,
    replaceState: (data) => {
      window.history.replaceState(data, '');
    },
    pushState: (data) => {
      window.history.pushState(data, '');
    },
    go: (delta) => {
      window.history.go(delta);
    },
  };
}

export class BackNavigationController {
  private readonly history: HistoryAdapter;
  private readonly token: string;
  private readonly handlers = new Map<string, RegisteredBackHandler>();
  private nextSeq = 1;
  private currentDepth = 0;
  private activated: boolean;
  private pendingSyncTarget: number | null = null;
  private pendingSyncTimer: ReturnType<typeof setTimeout> | null = null;
  private popFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private reconcileScheduled = false;
  private destroyed = false;

  constructor(
    history: HistoryAdapter,
    options?: {
      token?: string;
      initialActivated?: boolean;
      deferAttach?: boolean;
    }
  ) {
    this.history = history;
    this.token =
      options?.token ?? `${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
    this.activated = options?.initialActivated ?? false;

    if (!options?.deferAttach) {
      this.attach();
    }
  }

  attach(): void {
    this.destroyed = false;
    const initialState = this.history.getState();
    this.history.replaceState(buildBackHistoryState(0, this.token, initialState));
    this.currentDepth = 0;
    this.reconcile();
  }

  detach(): void {
    this.destroyed = true;
    this.reconcileScheduled = false;
    this.clearPendingSync();
    this.clearPopFallbackTimer();
  }

  markActivated(): void {
    if (this.destroyed || this.activated) return;
    this.activated = true;
    this.reconcile();
  }

  register(id: string, priority: number, onBack: () => void): void {
    if (this.destroyed) return;
    this.clearPopFallbackTimer();
    const existing = this.handlers.get(id);
    this.handlers.set(id, {
      id,
      priority,
      seq: existing ? existing.seq : this.nextSeq++,
      onBack,
    });
    this.scheduleReconcile();
  }

  update(id: string, priority: number, onBack: () => void): void {
    if (this.destroyed) return;
    const existing = this.handlers.get(id);
    if (!existing) {
      this.register(id, priority, onBack);
      return;
    }
    const priorityChanged = existing.priority !== priority;
    existing.priority = priority;
    existing.onBack = onBack;
    if (priorityChanged) {
      existing.seq = this.nextSeq++;
    }
  }

  unregister(id: string): void {
    if (!this.handlers.delete(id)) return;
    if (!this.destroyed) {
      this.clearPopFallbackTimer();
      this.scheduleReconcile();
    }
  }

  getActiveCount(): number {
    return this.handlers.size;
  }

  getCurrentDepth(): number {
    return this.currentDepth;
  }

  getDesiredDepth(): number {
    if (this.handlers.size > 0) {
      return this.handlers.size + 1;
    }
    return this.activated ? 1 : 0;
  }

  handlePopState(state: unknown): void {
    if (this.destroyed) return;

    const incomingDepth = this.readOwnStateDepth(state);

    if (this.pendingSyncTarget !== null) {
      const target = this.pendingSyncTarget;
      this.clearPendingSync();
      this.currentDepth = incomingDepth;

      if (incomingDepth >= target) {
        // Programmatic history.go() settled (or browser jumped forward).
        this.reconcile();
        return;
      }
      // User also swiped back past the programmatic target: process one back step below.
    } else {
      const prevDepth = this.currentDepth;
      this.currentDepth = incomingDepth;

      if (incomingDepth > prevDepth) {
        // Browser Forward navigation: keep history synced without closing UI.
        this.reconcile();
        return;
      }
    }

    const topHandler = this.getTopHandler();
    if (topHandler) {
      this.schedulePopFallbackReconcile();
      topHandler.onBack();
      return;
    }

    // At root (Title Screen or Game): never quit — immediately re-arm the guard entry.
    this.activated = true;
    this.reconcile();
  }

  reconcile(): void {
    if (this.destroyed) return;
    this.reconcileScheduled = false;

    if (this.pendingSyncTarget !== null) {
      return;
    }

    const desiredDepth = this.getDesiredDepth();

    if (this.currentDepth < desiredDepth) {
      while (this.currentDepth < desiredDepth) {
        this.currentDepth += 1;
        this.history.pushState(buildBackHistoryState(this.currentDepth, this.token));
      }
    } else if (this.currentDepth > desiredDepth) {
      const delta = desiredDepth - this.currentDepth;
      this.pendingSyncTarget = desiredDepth;
      this.currentDepth = desiredDepth;
      this.schedulePendingSyncTimeout(desiredDepth);
      this.history.go(delta);
    }
  }

  destroy(): void {
    this.detach();
    this.handlers.clear();
  }

  private scheduleReconcile(): void {
    if (this.reconcileScheduled || this.destroyed) return;
    this.reconcileScheduled = true;
    queueMicrotask(() => {
      if (!this.destroyed && this.reconcileScheduled) {
        this.reconcile();
      }
    });
  }

  private readOwnStateDepth(state: unknown): number {
    if (
      isPlainRecord(state) &&
      state.__innBack === true &&
      state.token === this.token &&
      typeof state.depth === 'number' &&
      Number.isFinite(state.depth) &&
      state.depth >= 0
    ) {
      return Math.floor(state.depth);
    }
    return 0;
  }

  private getTopHandler(): RegisteredBackHandler | null {
    let top: RegisteredBackHandler | null = null;
    for (const entry of this.handlers.values()) {
      if (
        !top ||
        entry.priority > top.priority ||
        (entry.priority === top.priority && entry.seq > top.seq)
      ) {
        top = entry;
      }
    }
    return top;
  }

  private schedulePendingSyncTimeout(targetDepth: number): void {
    this.clearPendingSyncTimer();
    this.pendingSyncTimer = setTimeout(() => {
      this.pendingSyncTimer = null;
      if (this.destroyed || this.pendingSyncTarget !== targetDepth) return;
      this.pendingSyncTarget = null;
      // Avoid looping history.go() if the environment ignored the navigation call.
      this.currentDepth = this.getDesiredDepth();
    }, DEFAULT_SYNC_TIMEOUT_MS);
  }

  private clearPendingSync(): void {
    this.pendingSyncTarget = null;
    this.clearPendingSyncTimer();
  }

  private clearPendingSyncTimer(): void {
    if (this.pendingSyncTimer !== null) {
      clearTimeout(this.pendingSyncTimer);
      this.pendingSyncTimer = null;
    }
  }

  private schedulePopFallbackReconcile(): void {
    this.clearPopFallbackTimer();
    this.popFallbackTimer = setTimeout(() => {
      this.popFallbackTimer = null;
      if (!this.destroyed) {
        this.reconcile();
      }
    }, POP_FALLBACK_RECONCILE_MS);
  }

  private clearPopFallbackTimer(): void {
    if (this.popFallbackTimer !== null) {
      clearTimeout(this.popFallbackTimer);
      this.popFallbackTimer = null;
    }
  }
}
