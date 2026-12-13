import React, { createContext, useContext, useEffect, useId, useRef, useState } from 'react';
import {
  BackNavigationController,
  createBrowserHistoryAdapter,
} from '../utils/backNavigation';

const BackNavigationContext = createContext<BackNavigationController | null>(null);

function hasUserActivation(): boolean {
  if (typeof navigator === 'undefined') return true;
  if (!('userActivation' in navigator)) return true;
  return Boolean(navigator.userActivation?.hasBeenActive);
}

function isIosStandalone(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  const standalone =
    Boolean(nav.standalone) ||
    window.matchMedia?.('(display-mode: standalone)').matches === true;
  if (!standalone) return false;
  const ua = navigator.userAgent || '';
  return (
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

const IOS_EDGE_SWIPE_MAX_START_X = 24;
const IOS_EDGE_SWIPE_MIN_DISTANCE_PX = 60;
const IOS_EDGE_SWIPE_MAX_DURATION_MS = 600;
const IOS_EDGE_SWIPE_POPSTATE_GRACE_MS = 60;

export const BackNavigationProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [showExitToast, setShowExitToast] = useState(false);
  const controllerRef = useRef<BackNavigationController | null>(null);
  if (controllerRef.current === null && typeof window !== 'undefined') {
    const adapter = createBrowserHistoryAdapter();
    if (adapter) {
      controllerRef.current = new BackNavigationController(adapter, {
        initialActivated: hasUserActivation(),
        deferAttach: true,
        onExitPromptChange: setShowExitToast,
      });
    }
  }

  useEffect(() => {
    const controller = controllerRef.current;
    if (!controller || typeof window === 'undefined') return;

    controller.attach();

    const onPopState = (event: PopStateEvent) => {
      controller.handlePopState(event.state);
    };

    const onUserInteraction = () => {
      if (hasUserActivation()) {
        controller.markActivated();
      }
    };

    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        controller.syncFromHistoryState();
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        controller.handleVisibilityVisible();
      }
    };

    window.addEventListener('popstate', onPopState);
    window.addEventListener('pageshow', onPageShow);
    document.addEventListener('visibilitychange', onVisibilityChange);

    // Exclude pointerdown so starting an iOS Safari edge-swipe never cancels an armed exit prompt.
    const activationEvents = ['pointerup', 'touchend', 'keydown', 'click'] as const;
    for (const evt of activationEvents) {
      window.addEventListener(evt, onUserInteraction, { capture: true, passive: true });
    }

    // iOS standalone home-screen PWAs often disable WebKit's native swipe-back gesture;
    // recognize left-edge swipe when a modal/menu is open without double-firing if popstate fires.
    let edgeSwipe: {
      startX: number;
      startY: number;
      startTime: number;
      popSeq: number;
    } | null = null;
    let edgeSwipeTimer: ReturnType<typeof setTimeout> | null = null;

    const clearEdgeSwipeTimer = () => {
      if (edgeSwipeTimer !== null) {
        clearTimeout(edgeSwipeTimer);
        edgeSwipeTimer = null;
      }
    };

    const onTouchStart = (e: TouchEvent) => {
      if (!isIosStandalone()) return;
      if (e.touches.length !== 1 || controller.getActiveCount() === 0) {
        edgeSwipe = null;
        return;
      }
      const touch = e.touches[0];
      if (touch.clientX > IOS_EDGE_SWIPE_MAX_START_X) {
        edgeSwipe = null;
        return;
      }
      edgeSwipe = {
        startX: touch.clientX,
        startY: touch.clientY,
        startTime: Date.now(),
        popSeq: controller.getPopStateSeq(),
      };
    };

    const onTouchEnd = (e: TouchEvent) => {
      const candidate = edgeSwipe;
      edgeSwipe = null;
      if (!candidate || e.changedTouches.length !== 1) return;
      const touch = e.changedTouches[0];
      const dx = touch.clientX - candidate.startX;
      const dy = touch.clientY - candidate.startY;
      const dt = Date.now() - candidate.startTime;
      if (
        dx < IOS_EDGE_SWIPE_MIN_DISTANCE_PX ||
        dt > IOS_EDGE_SWIPE_MAX_DURATION_MS ||
        Math.abs(dx) <= Math.abs(dy) * 1.5
      ) {
        return;
      }
      clearEdgeSwipeTimer();
      const seqBefore = candidate.popSeq;
      edgeSwipeTimer = setTimeout(() => {
        edgeSwipeTimer = null;
        if (controller.getPopStateSeq() === seqBefore) {
          controller.triggerTopBack();
        }
      }, IOS_EDGE_SWIPE_POPSTATE_GRACE_MS);
    };

    const onTouchCancel = () => {
      edgeSwipe = null;
    };

    window.addEventListener('touchstart', onTouchStart, { capture: true, passive: true });
    window.addEventListener('touchend', onTouchEnd, { capture: true, passive: true });
    window.addEventListener('touchcancel', onTouchCancel, { capture: true, passive: true });

    return () => {
      clearEdgeSwipeTimer();
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('pageshow', onPageShow);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      for (const evt of activationEvents) {
        window.removeEventListener(evt, onUserInteraction, { capture: true });
      }
      window.removeEventListener('touchstart', onTouchStart, { capture: true });
      window.removeEventListener('touchend', onTouchEnd, { capture: true });
      window.removeEventListener('touchcancel', onTouchCancel, { capture: true });
      controller.detach();
    };
  }, []);

  return (
    <BackNavigationContext.Provider value={controllerRef.current}>
      {children}
      {showExitToast && (
        <div
          role="status"
          aria-live="polite"
          data-testid="back-exit-toast"
          className="fixed bottom-[max(1.25rem,env(safe-area-inset-bottom))] left-1/2 -translate-x-1/2 z-[80] pointer-events-none px-4 py-2 rounded-full border border-t-accent/60 bg-t-table/95 text-xs sm:text-sm font-medium text-t-text shadow-2xl whitespace-nowrap"
        >
          Back again exits
        </div>
      )}
    </BackNavigationContext.Provider>
  );
};

/**
 * Registers a dismissible UI layer (modal, sub-menu, or transient action mode)
 * with the mobile/browser back-navigation stack while `active` is true.
 * Higher `priority` layers are closed before lower ones.
 */
export function useBackHandler(active: boolean, onBack: () => void, priority = 0): void {
  const controller = useContext(BackNavigationContext);
  const id = useId();
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;

  useEffect(() => {
    if (!controller || !active) return;
    controller.register(id, priority, () => onBackRef.current());
    return () => {
      controller.unregister(id);
    };
  }, [controller, id, active, priority]);
}
