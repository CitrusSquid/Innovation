import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BackNavigationController,
  type HistoryAdapter,
} from './backNavigation';

class MockBrowserHistory implements HistoryAdapter {
  entries: unknown[] = [{ initial: true }];
  index = 0;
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
    this.entries = this.entries.slice(0, this.index + 1);
    this.entries.push(data);
    this.index = this.entries.length - 1;
  }

  go(delta: number): void {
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

test('delays guard push until user activation, then keeps root back inside app', () => {
  const history = new MockBrowserHistory();
  const controller = new BackNavigationController(history, {
    token: 'tok1',
    initialActivated: false,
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

  // Swiping back at root hits base (index 0) and immediately re-arms guard (index 1), never quitting
  assert.equal(history.simulateUserBack(), true);
  assert.equal(history.index, 1);
  assert.equal(history.entries.length, 2);

  // A second consecutive back swipe also stays in the app
  assert.equal(history.simulateUserBack(), true);
  assert.equal(history.index, 1);

  controller.destroy();
});

test('closes stacked modals and sub-menus in priority order before stopping at root', async () => {
  const history = new MockBrowserHistory();
  const controller = new BackNavigationController(history, {
    token: 'tok2',
    initialActivated: true,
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

  // Back #2 -> closes About sub-view (priority 60)
  assert.equal(history.simulateUserBack(), true);
  await flushMicrotasks();
  assert.deepEqual(events, ['close:inspector', 'close:subview']);
  assert.equal(subViewOpen, false);
  assert.equal(aboutOpen, true);
  assert.equal(history.index, 2);

  // Back #3 -> closes About modal (priority 50), returning to Title/Game root
  assert.equal(history.simulateUserBack(), true);
  await flushMicrotasks();
  assert.deepEqual(events, ['close:inspector', 'close:subview', 'close:about']);
  assert.equal(aboutOpen, false);
  assert.equal(history.index, 1);

  // Back #4 -> at root, does NOT exit and re-arms guard
  assert.equal(history.simulateUserBack(), true);
  assert.equal(history.index, 1);
  assert.deepEqual(events, ['close:inspector', 'close:subview', 'close:about']);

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
  const controller = new BackNavigationController(history, {
    token: 'tok4',
    initialActivated: true,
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

  // Guard still prevents quitting at root
  assert.equal(history.simulateUserBack(), true);
  assert.equal(history.index, 1);

  controller.destroy();
});

test('no-op blocker prevents lower handlers from closing and re-arms history', async () => {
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

  assert.equal(history.simulateUserBack(), true);
  assert.equal(lowerClosed, false);

  // Wait past POP_FALLBACK_RECONCILE_MS (60ms) so blocker re-arms
  await new Promise((resolve) => setTimeout(resolve, 90));
  assert.equal(history.index, 3);
  assert.equal(lowerClosed, false);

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
