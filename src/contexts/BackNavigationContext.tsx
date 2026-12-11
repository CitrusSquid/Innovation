import React, { createContext, useContext, useEffect, useId, useRef } from 'react';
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

export const BackNavigationProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const controllerRef = useRef<BackNavigationController | null>(null);
  if (controllerRef.current === null && typeof window !== 'undefined') {
    const adapter = createBrowserHistoryAdapter();
    if (adapter) {
      controllerRef.current = new BackNavigationController(adapter, {
        initialActivated: hasUserActivation(),
        deferAttach: true,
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

    window.addEventListener('popstate', onPopState);
    const activationEvents = ['pointerdown', 'pointerup', 'touchend', 'keydown', 'click'] as const;
    for (const evt of activationEvents) {
      window.addEventListener(evt, onUserInteraction, { capture: true, passive: true });
    }

    return () => {
      window.removeEventListener('popstate', onPopState);
      for (const evt of activationEvents) {
        window.removeEventListener(evt, onUserInteraction, { capture: true });
      }
      controller.detach();
    };
  }, []);

  return (
    <BackNavigationContext.Provider value={controllerRef.current}>
      {children}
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
