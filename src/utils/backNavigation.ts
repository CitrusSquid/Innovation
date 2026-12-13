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

export interface BackNavigationOptions {
  token?: string;
  initialActivated?: boolean;
  deferAttach?: boolean;
  exitConfirmTimeoutMs?: number;
  onExitPromptChange?: (visible: boolean) => void;
}

const DEFAULT_SYNC_TIMEOUT_MS = 250;
const POP_FALLBACK_RECONCILE_MS = 60;
const DEFAULT_EXIT_CONFIRM_TIMEOUT_MS = 2000;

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
  private readonly exitConfirmTimeoutMs: number;
  private readonly onExitPromptChange?: (visible: boolean) => void;
  private nextSeq = 1;
  private popStateSeq = 0;
  private currentDepth = 0;
  private maxDepth = 0;
  private activated: boolean;
  private exitArmed = false;
  private preferForwardRestore = false;
  private pendingSyncTarget: number | null = null;
  private pendingSyncMode: 'back' | 'forward' | null = null;
  private pendingSyncTimer: ReturnType<typeof setTimeout> | null = null;
  private popFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private exitTimer: ReturnType<typeof setTimeout> | null = null;
  private reconcileScheduled = false;
  private destroyed = false;

  constructor(history: HistoryAdapter, options?: BackNavigationOptions) {
    this.history = history;
    this.token =
      options?.token ?? `${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
    this.activated = options?.initialActivated ?? false;
    this.exitConfirmTimeoutMs = options?.exitConfirmTimeoutMs ?? DEFAULT_EXIT_CONFIRM_TIMEOUT_MS;
    this.onExitPromptChange = options?.onExitPromptChange;

    if (!options?.deferAttach) {
      this.attach();
    }
  }

  attach(): void {
    this.destroyed = false;
    const initialState = this.history.getState();
    this.history.replaceState(buildBackHistoryState(0, this.token, initialState));
    this.currentDepth = 0;
    this.maxDepth = 0;
    this.preferForwardRestore = false;
    this.reconcile();
  }

  detach(): void {
    this.destroyed = true;
    this.reconcileScheduled = false;
    this.preferForwardRestore = false;
    this.clearPendingSync();
    this.clearPopFallbackTimer();
    this.setExitArmed(false);
  }

  markActivated(): void {
    if (this.destroyed) return;
    if (this.exitArmed) {
      // User interacted instead of pressing Back again: dismiss prompt and re-arm synchronously
      // inside this user gesture so Chrome never marks entry 0 as skippable.
      this.setExitArmed(false);
      this.activated = true;
      this.preferForwardRestore = false;
      this.pushToDepth(this.getDesiredDepth());
      return;
    }
    if (this.activated) return;
    this.activated = true;
    this.reconcile();
  }

  isExitArmed(): boolean {
    return this.exitArmed;
  }

  getPopStateSeq(): number {
    return this.popStateSeq;
  }

  triggerTopBack(): boolean {
    if (this.destroyed) return false;
    const topHandler = this.getTopHandler();
    if (!topHandler) return false;
    this.setExitArmed(false);
    topHandler.onBack();
    return true;
  }

  syncFromHistoryState(): void {
    if (this.destroyed) return;
    this.setExitArmed(false);
    this.clearPendingSync();
    const state = this.history.getState();
    if (this.isOwnState(state)) {
      this.currentDepth = Math.floor(state.depth);
      if (this.currentDepth > this.maxDepth) {
        this.maxDepth = this.currentDepth;
      }
    } else {
      this.history.replaceState(buildBackHistoryState(0, this.token, state));
      this.currentDepth = 0;
      this.maxDepth = 0;
    }
    if (this.currentDepth < this.getDesiredDepth() && this.maxDepth >= this.getDesiredDepth()) {
      this.preferForwardRestore = true;
    }
    this.reconcile();
  }

  handleVisibilityVisible(): void {
    if (this.destroyed) return;
    if (this.exitArmed) {
      this.setExitArmed(false);
    }
    this.syncFromHistoryState();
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
    this.popStateSeq += 1;

    const ownState = this.isOwnState(state);
    const incomingDepth = ownState ? Math.floor(state.depth) : 0;
    if (!ownState) {
      this.maxDepth = 0;
    }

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
        this.setExitArmed(false);
        this.reconcile();
        return;
      }
    }

    const topHandler = this.getTopHandler();
    if (topHandler) {
      this.setExitArmed(false);
      // If a guard entry was skipped (e.g. 2 -> 0) or this is a no-op blocker (e.g. PrivacyCurtain),
      // restore depth via forward traversal (history.go) instead of pushState so entry 0 stays unskippable.
      this.preferForwardRestore = true;
      this.schedulePopFallbackReconcile();
      topHandler.onBack();
      return;
    }

    // At root (Title Screen or raw Game screen): capture the first back press and show
    // "Back again exits" while sitting on depth 0 so a quick second back exits naturally.
    this.activated = true;
    this.preferForwardRestore = false;
    this.setExitArmed(true);
  }

  reconcile(): void {
    if (this.destroyed) return;
    this.reconcileScheduled = false;

    if (this.pendingSyncTarget !== null) {
      return;
    }

    if (this.exitArmed && this.handlers.size > 0) {
      this.setExitArmed(false);
    }

    if (this.exitArmed && this.handlers.size === 0) {
      return;
    }

    const desiredDepth = this.getDesiredDepth();

    if (this.currentDepth < desiredDepth) {
      const shouldUseForwardGo = this.preferForwardRestore && this.maxDepth >= desiredDepth;
      this.preferForwardRestore = false;
      if (shouldUseForwardGo) {
        const delta = desiredDepth - this.currentDepth;
        this.pendingSyncTarget = desiredDepth;
        this.pendingSyncMode = 'forward';
        this.currentDepth = desiredDepth;
        this.schedulePendingSyncTimeout(desiredDepth, 'forward');
        this.history.go(delta);
        return;
      }
      this.pushToDepth(desiredDepth);
    } else if (this.currentDepth > desiredDepth) {
      this.preferForwardRestore = false;
      const delta = desiredDepth - this.currentDepth;
      this.pendingSyncTarget = desiredDepth;
      this.pendingSyncMode = 'back';
      this.currentDepth = desiredDepth;
      this.schedulePendingSyncTimeout(desiredDepth, 'back');
      this.history.go(delta);
    } else {
      this.preferForwardRestore = false;
    }
  }

  destroy(): void {
    this.detach();
    this.handlers.clear();
  }

  private pushToDepth(targetDepth: number): void {
    if (this.pendingSyncTarget !== null) return;
    while (this.currentDepth < targetDepth) {
      this.currentDepth += 1;
      this.history.pushState(buildBackHistoryState(this.currentDepth, this.token));
    }
    this.maxDepth = this.currentDepth;
  }

  private setExitArmed(armed: boolean): void {
    this.clearExitTimer();
    const changed = this.exitArmed !== armed;
    this.exitArmed = armed;

    if (armed) {
      this.exitTimer = setTimeout(() => {
        this.exitTimer = null;
        if (this.destroyed || !this.exitArmed) return;
        this.exitArmed = false;
        this.onExitPromptChange?.(false);
        this.preferForwardRestore = true;
        this.reconcile();
      }, this.exitConfirmTimeoutMs);
    }

    if (changed) {
      this.onExitPromptChange?.(armed);
    }
  }

  private clearExitTimer(): void {
    if (this.exitTimer !== null) {
      clearTimeout(this.exitTimer);
      this.exitTimer = null;
    }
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

  private isOwnState(state: unknown): state is BackHistoryState & Record<string, unknown> {
    return (
      isPlainRecord(state) &&
      state.__innBack === true &&
      state.token === this.token &&
      typeof state.depth === 'number' &&
      Number.isFinite(state.depth) &&
      state.depth >= 0
    );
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

  private schedulePendingSyncTimeout(targetDepth: number, mode: 'back' | 'forward'): void {
    this.clearPendingSyncTimer();
    this.pendingSyncTimer = setTimeout(() => {
      this.pendingSyncTimer = null;
      if (this.destroyed || this.pendingSyncTarget !== targetDepth) return;
      this.pendingSyncTarget = null;
      this.pendingSyncMode = null;
      // Avoid looping history.go() if the environment ignored the navigation call.
      const state = this.history.getState();
      const actualDepth = this.isOwnState(state) ? Math.floor(state.depth) : 0;
      if (mode === 'forward' && actualDepth < targetDepth) {
        this.currentDepth = actualDepth;
        this.maxDepth = actualDepth;
      } else {
        this.currentDepth = this.getDesiredDepth();
      }
    }, DEFAULT_SYNC_TIMEOUT_MS);
  }

  private clearPendingSync(): void {
    this.pendingSyncTarget = null;
    this.pendingSyncMode = null;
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
