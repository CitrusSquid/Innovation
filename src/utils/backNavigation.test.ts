import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BackNavigationController,
  type HistoryAdapter,
} from './backNavigation';

class MockBrowserHistory implements HistoryAdapter {
  entries: unknown[] = [{ initial: true }];
  index = 0;
  pushCount = 0;
  goCalls: number[] = [];
  private onPopState: ((state: unknown) => void) | null = null;

  bindController(controller: BackNavigationController): void {
    this.onPopState = (state) => controller.handlePopState(state);
  }

  getState(): unknown {
    return this.entries[this.index];
  }

  replaceState(data: unknown): void {
    this.entries[this.index] = data;
  }

  pushState(data: unknown): void {
    this.pushCount += 1;
    this.entries = this.entries.slice(0, this.index + 1);
    this.entries.push(data);
    this.index = this.entries.length - 1;
  }

  go(delta: number): void {
    this.goCalls.push(delta);
    const nextIndex = this.index + delta;
    if (nextIndex < 0 || nextIndex >= this.entries.length) {
      return;
    }
    this.index = nextIndex;
    const state = this.entries[this.index];
    queueMicrotask(() => {
      this.onPopState?.(state);
    });
  }

  simulateUserBack(): boolean {
    if (this.index === 0) {
      return false; // Would exit app / leave site!
    }
    this.index -= 1;
    this.onPopState?.(this.entries[this.index]);
    return true;
  }

  simulateUserBackSkipping(skipCount: number): boolean {
    const nextIndex = this.index - 1 - skipCount;
    if (nextIndex < 0) {
      return false; // Skipped past base -> would exit app!
    }
    this.index = nextIndex;
    this.onPopState?.(this.entries[this.index]);
    return true;
  }

  simulateUserForward(): boolean {
    if (this.index + 1 >= this.entries.length) {
      return false;
    }
    this.index += 1;
    this.onPopState?.(this.entries[this.index]);
    return true;
  }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 10));
}

test('delays guard push until user activation, captures first root back with toast, and exits on quick second back', () => {
  const history = new MockBrowserHistory();
  const promptStates: boolean[] = [];
  const controller = new BackNavigationController(history, {
    token: 'tok1',
    initialActivated: false,
    exitConfirmTimeoutMs: 120,
    onExitPromptChange: (visible) => promptStates.push(visible),
  });
  history.bindController(controller);

  // Before any user interaction, only base entry exists (no un-activated pushState)
  assert.equal(history.entries.length, 1);
  assert.equal(history.index, 0);
  assert.deepEqual(history.getState(), { initial: true, __innBack: true, depth: 0, token: 'tok1' });

  // First user interaction arms the guard entry
  controller.markActivated();
  assert.equal(history.entries.length, 2);
  assert.equal(history.index, 1);

  // First back at root lands on base (index 0), captures it, and shows exit prompt without pushState
  const pushesBefore = history.pushCount;
  assert.equal(history.simulateUserBack(), true);
  assert.equal(history.index, 0);
  assert.equal(history.pushCount, pushesBefore);
  assert.equal(controller.isExitArmed(), true);
  assert.deepEqual(promptStates, [true]);

  // Quick second back at index 0 exits naturally
  assert.equal(history.simulateUserBack(), false);

  controller.destroy();
});

test('re-arms guard via history.go(+1) after exit prompt timeout expires so next back stays in app', async () => {
  const history = new MockBrowserHistory();
  const promptStates: boolean[] = [];
  const controller = new BackNavigationController(history, {
    token: 'tok_timeout',
    initialActivated: true,
    exitConfirmTimeoutMs: 40,
    onExitPromptChange: (visible) => promptStates.push(visible),
  });
  history.bindController(controller);

  assert.equal(history.index, 1);
  const pushesBefore = history.pushCount;

  // First back at root -> shows toast, sits at index 0
  assert.equal(history.simulateUserBack(), true);
  assert.equal(history.index, 0);
  assert.equal(controller.isExitArmed(), true);
  assert.deepEqual(promptStates, [true]);

  // Wait past timeout -> toast hides and guard re-arms with history.go(+1) without calling pushState
  await new Promise((resolve) => setTimeout(resolve, 70));
  assert.equal(controller.isExitArmed(), false);
  assert.deepEqual(promptStates, [true, false]);
  assert.equal(history.index, 1);
  assert.equal(history.pushCount, pushesBefore);
  assert.deepEqual(history.goCalls, [1]);

  // Subsequent back is captured again instead of quitting
  assert.equal(history.simulateUserBack(), true);
  assert.equal(controller.isExitArmed(), true);
  assert.deepEqual(promptStates, [true, false, true]);

  controller.destroy();
});

test('user interaction during exit prompt window dismisses toast and re-arms guard', () => {
  const history = new MockBrowserHistory();
  const promptStates: boolean[] = [];
  const controller = new BackNavigationController(history, {
    token: 'tok_interact',
    initialActivated: true,
    exitConfirmTimeoutMs: 500,
    onExitPromptChange: (visible) => promptStates.push(visible),
  });
  history.bindController(controller);

  assert.equal(history.simulateUserBack(), true);
  assert.equal(history.index, 0);
  assert.equal(controller.isExitArmed(), true);

  // User taps something in the app instead of pressing Back again
  controller.markActivated();
  assert.equal(controller.isExitArmed(), false);
  assert.equal(history.index, 1);
  assert.deepEqual(promptStates, [true, false]);

  // Next root back captures again
  assert.equal(history.simulateUserBack(), true);
  assert.equal(controller.isExitArmed(), true);

  controller.destroy();
});

test('closes stacked modals and sub-menus in priority order before root double-back exit', async () => {
  const history = new MockBrowserHistory();
  const promptStates: boolean[] = [];
  const controller = new BackNavigationController(history, {
    token: 'tok2',
    initialActivated: true,
    exitConfirmTimeoutMs: 200,
    onExitPromptChange: (visible) => promptStates.push(visible),
  });
  history.bindController(controller);

  const events: string[] = [];
  let aboutOpen = true;
  let subViewOpen = true;
  let inspectorOpen = true;

  controller.register('about', 50, () => {
    events.push('close:about');
    aboutOpen = false;
    controller.unregister('about');
  });
  controller.register('about_subview', 60, () => {
    events.push('close:subview');
    subViewOpen = false;
    controller.unregister('about_subview');
  });
  controller.register('inspector', 70, () => {
    events.push('close:inspector');
    inspectorOpen = false;
    controller.unregister('inspector');
  });

  await flushMicrotasks();
  // Entries: [0: base, 1: guard, 2: about, 3: subview, 4: inspector]
  assert.equal(history.entries.length, 5);
  assert.equal(history.index, 4);

  // Back #1 -> closes CardInspector (priority 70)
  assert.equal(history.simulateUserBack(), true);
  await flushMicrotasks();
  assert.deepEqual(events, ['close:inspector']);
  assert.equal(inspectorOpen, false);
  assert.equal(subViewOpen, true);
  assert.equal(aboutOpen, true);
  assert.equal(history.index, 3);
  assert.deepEqual(promptStates, []);

  // Back #2 -> closes About sub-view (priority 60)
  assert.equal(history.simulateUserBack(), true);
  await flushMicrotasks();
  assert.deepEqual(events, ['close:inspector', 'close:subview']);
  assert.equal(subViewOpen, false);
  assert.equal(aboutOpen, true);
  assert.equal(history.index, 2);
  assert.deepEqual(promptStates, []);

  // Back #3 -> closes About modal (priority 50), returning to Title/Game root
  assert.equal(history.simulateUserBack(), true);
  await flushMicrotasks();
  assert.deepEqual(events, ['close:inspector', 'close:subview', 'close:about']);
  assert.equal(aboutOpen, false);
  assert.equal(history.index, 1);
  assert.deepEqual(promptStates, []);

  // Back #4 -> at root, captures and shows exit prompt without quitting
  assert.equal(history.simulateUserBack(), true);
  assert.equal(history.index, 0);
  assert.deepEqual(promptStates, [true]);
  assert.deepEqual(events, ['close:inspector', 'close:subview', 'close:about']);

  // Back #5 -> quick second back at root exits
  assert.equal(history.simulateUserBack(), false);

  controller.destroy();
});

test('programmatic UI close trims history without firing onBack and handles rapid reopen', async () => {
  const history = new MockBrowserHistory();
  const controller = new BackNavigationController(history, {
    token: 'tok3',
    initialActivated: true,
  });
  history.bindController(controller);

  let rulesClosedByBack = 0;
  let settingsClosedByBack = 0;

  controller.register('rules', 50, () => {
    rulesClosedByBack += 1;
  });
  await flushMicrotasks();
  assert.equal(history.index, 2);

  // User clicks UI "Back" button on Rules, then immediately opens Settings before popstate settles
  controller.unregister('rules');
  await Promise.resolve(); // runs reconcile -> calls history.go(-1)
  controller.register('settings', 50, () => {
    settingsClosedByBack += 1;
  });

  await flushMicrotasks();
  assert.equal(rulesClosedByBack, 0);
  assert.equal(settingsClosedByBack, 0);
  assert.equal(history.index, 2);
  assert.equal(controller.getActiveCount(), 1);

  // Now user swipes Back on Android -> closes Settings
  assert.equal(history.simulateUserBack(), true);
  assert.equal(settingsClosedByBack, 1);

  controller.destroy();
});

test('multi-level backdrop close trims multiple history entries cleanly', async () => {
  const history = new MockBrowserHistory();
  const promptStates: boolean[] = [];
  const controller = new BackNavigationController(history, {
    token: 'tok4',
    initialActivated: true,
    exitConfirmTimeoutMs: 200,
    onExitPromptChange: (visible) => promptStates.push(visible),
  });
  history.bindController(controller);

  let closedByBack = 0;
  controller.register('about', 50, () => {
    closedByBack += 1;
  });
  controller.register('about_sub', 60, () => {
    closedByBack += 1;
  });
  await flushMicrotasks();
  assert.equal(history.index, 3);

  // User taps backdrop to close both About and its sub-view at once
  controller.unregister('about_sub');
  controller.unregister('about');
  await flushMicrotasks();

  assert.equal(closedByBack, 0);
  assert.equal(history.index, 1);

  // First root back is captured with exit prompt; second exits
  assert.equal(history.simulateUserBack(), true);
  assert.equal(history.index, 0);
  assert.deepEqual(promptStates, [true]);
  assert.equal(history.simulateUserBack(), false);

  controller.destroy();
});

test('no-op blocker prevents lower handlers from closing and re-arms history via forward go without pushState', async () => {
  const history = new MockBrowserHistory();
  const controller = new BackNavigationController(history, {
    token: 'tok5',
    initialActivated: true,
  });
  history.bindController(controller);

  let lowerClosed = false;
  controller.register('board_mode', 10, () => {
    lowerClosed = true;
  });
  controller.register('privacy_curtain', 45, () => {
    // intentionally no-op
  });
  await flushMicrotasks();
  assert.equal(history.index, 3);

  const pushesBefore = history.pushCount;
  assert.equal(history.simulateUserBack(), true);
  assert.equal(lowerClosed, false);

  // Wait past POP_FALLBACK_RECONCILE_MS (60ms) so blocker re-arms via history.go(+1)
  await new Promise((resolve) => setTimeout(resolve, 90));
  assert.equal(history.index, 3);
  assert.equal(lowerClosed, false);
  assert.equal(history.pushCount, pushesBefore);

  controller.destroy();
});

test('browser forward navigation does not invoke onBack', async () => {
  const history = new MockBrowserHistory();
  const controller = new BackNavigationController(history, {
    token: 'tok6',
    initialActivated: true,
  });
  history.bindController(controller);

  let closed = false;
  controller.register('rules', 50, () => {
    closed = true;
    controller.unregister('rules');
  });
  await flushMicrotasks();

  // Simulate user jumping back to depth 1, then pressing Forward while rules somehow remained
  controller.unregister('rules');
  await flushMicrotasks();
  assert.equal(history.index, 1);

  assert.equal(history.simulateUserForward(), true);
  await flushMicrotasks();
  assert.equal(closed, false);
  assert.equal(history.index, 1);

  controller.destroy();
});

test('recovers cleanly via history.go(+1) when browser skips guard entry while closing a modal', async () => {
  const history = new MockBrowserHistory();
  const promptStates: boolean[] = [];
  const controller = new BackNavigationController(history, {
    token: 'tok_skip',
    initialActivated: true,
    exitConfirmTimeoutMs: 200,
    onExitPromptChange: (visible) => promptStates.push(visible),
  });
  history.bindController(controller);

  let settingsOpen = true;
  controller.register('settings', 50, () => {
    settingsOpen = false;
    controller.unregister('settings');
  });
  await flushMicrotasks();
  assert.equal(history.index, 2);

  const pushesBefore = history.pushCount;
  // Simulate Chrome History Manipulation Intervention skipping entry 1 (jumping 2 -> 0)
  assert.equal(history.simulateUserBackSkipping(1), true);
  await flushMicrotasks();

  // Modal closed without showing exit prompt, and guard was restored to index 1 without pushState
  assert.equal(settingsOpen, false);
  assert.deepEqual(promptStates, []);
  assert.equal(controller.isExitArmed(), false);
  assert.equal(history.index, 1);
  assert.equal(history.pushCount, pushesBefore);

  // Subsequent root back still captures with exit prompt instead of quitting
  assert.equal(history.simulateUserBack(), true);
  assert.equal(history.index, 0);
  assert.deepEqual(promptStates, [true]);

  controller.destroy();
});

test('triggerTopBack invokes highest priority handler for iOS standalone swipe fallback', async () => {
  const history = new MockBrowserHistory();
  const controller = new BackNavigationController(history, {
    token: 'tok_ios',
    initialActivated: true,
  });
  history.bindController(controller);

  assert.equal(controller.triggerTopBack(), false);

  const closed: string[] = [];
  controller.register('settings', 50, () => {
    closed.push('settings');
    controller.unregister('settings');
  });
  controller.register('scheme', 60, () => {
    closed.push('scheme');
    controller.unregister('scheme');
  });
  await flushMicrotasks();
  assert.equal(history.index, 3);

  assert.equal(controller.triggerTopBack(), true);
  await flushMicrotasks();
  assert.deepEqual(closed, ['scheme']);
  assert.equal(history.index, 2);

  assert.equal(controller.triggerTopBack(), true);
  await flushMicrotasks();
  assert.deepEqual(closed, ['scheme', 'settings']);
  assert.equal(history.index, 1);
  assert.equal(controller.triggerTopBack(), false);

  controller.destroy();
});

test('handleVisibilityVisible clears stale exit prompt and restores guard after returning from background', async () => {
  const history = new MockBrowserHistory();
  const promptStates: boolean[] = [];
  const controller = new BackNavigationController(history, {
    token: 'tok_vis',
    initialActivated: true,
    exitConfirmTimeoutMs: 500,
    onExitPromptChange: (visible) => promptStates.push(visible),
  });
  history.bindController(controller);

  assert.equal(history.simulateUserBack(), true);
  assert.equal(history.index, 0);
  assert.equal(controller.isExitArmed(), true);

  // User exits/backgrounds app and later returns
  controller.handleVisibilityVisible();
  await flushMicrotasks();

  assert.equal(controller.isExitArmed(), false);
  assert.deepEqual(promptStates, [true, false]);
  assert.equal(history.index, 1);

  controller.destroy();
});
