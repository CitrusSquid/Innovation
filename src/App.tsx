import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { debugTakeAnyCard, debugTriggerEndGame } from './engine/debug';
import { applyAction, createGame, setManualEndTurn } from './engine/engine';
import { projectPlayerView } from './engine/playerView';
import { generateRandomSeed } from './engine/rng';
import { loadSettings, saveSettings, type AppSettings } from './engine/settings';
import { applyColorSchemeToDocument } from './engine/themes';
import { getHighestTopCardAge, getVisibleIconCounts } from './engine/splay';
import { clearAutoMatch, loadAutoMatch, saveAutoMatch } from './engine/storage';
import { chooseActionForBackend } from './engine/tdWeights';
import {
  collectSequentialPopupEvents,
  computeDogmaParticipantStatuses,
  createSequentialPopupBaseline,
  flushPendingDogmaNotice,
  formatMatchChronicleText,
  type PendingDogmaNoticeTracker,
  type SequentialPopupEvent,
} from './engine/uiHelpers';
import { IconNamingProvider } from './contexts/IconNamingContext';
import { downloadTextFile } from './utils/offlineExport';
import type {
  AIDecisionTrace,
  Age,
  GameConfig,
  GameState,
  RepeatDrawStepEvent,
  SelfExecuteEvent,
  TurnAction,
} from './engine/types';
import { useDragScroll } from './hooks/useDragScroll';
import { BenchmarkModal } from './components/BenchmarkModal';
import {
  AboutModal,
  AchievementPopupModal,
  AllAISetupModal,
  CardBrowserModal,
  OpponentMoveModal,
  RepeatDrawModal,
  RulesModal,
  SaveLoadModal,
  SelfExecuteModal,
  type AchievementPopupNotice,
  type OpponentMoveNotice,
} from './components/Modals';
import { PrivacyCurtain, VictoryModal } from './components/PrivacyCurtain';
import { SettingsModal } from './components/SettingsModal';
import { TabletopView } from './components/TabletopView';
import { TitleScreen } from './components/TitleScreen';
import { UIGuideModal } from './components/UIGuideModal';

type AppPopupItem =
  | { id: string; kind: 'opponent_move'; notice: OpponentMoveNotice }
  | { id: string; kind: 'self_execute'; event: SelfExecuteEvent }
  | { id: string; kind: 'repeat_draw'; event: RepeatDrawStepEvent }
  | { id: string; kind: 'achievement'; notice: AchievementPopupNotice };

function toAppPopupItems(events: SequentialPopupEvent[]): AppPopupItem[] {
  return events.map((item) => {
    if (item.kind === 'self_execute') {
      return { id: `se_${item.event.id}`, kind: 'self_execute', event: item.event };
    }
    if (item.kind === 'repeat_draw') {
      return { id: `rd_${item.event.id}`, kind: 'repeat_draw', event: item.event };
    }
    return { id: `ach_${item.notice.id}`, kind: 'achievement', notice: item.notice };
  });
}

function collectPopupItemsFromBaseline(
  baseline: ReturnType<typeof createSequentialPopupBaseline>,
  nextState: GameState,
  settings: Pick<AppSettings, 'showOpponentMoves' | 'achievementPopups'>,
  suppressPopups: boolean
): AppPopupItem[] {
  return toAppPopupItems(
    collectSequentialPopupEvents(baseline, nextState, {
      showOpponentMoves: settings.showOpponentMoves,
      achievementPopups: settings.achievementPopups,
      suppressPopups,
    })
  );
}

function isPopupForActor(item: AppPopupItem, actorId: string, actorName: string): boolean {
  if (item.kind === 'self_execute' || item.kind === 'repeat_draw') {
    return item.event.actorId === actorId;
  }
  if (item.kind === 'opponent_move') {
    return item.notice.actorName === actorName;
  }
  return item.notice.playerName === actorName;
}

function buildDogmaNoticeTracker(
  prevState: GameState,
  nextState: GameState,
  actorId: string,
  color: Extract<TurnAction, { type: 'dogma' }>['color']
): PendingDogmaNoticeTracker | null {
  const actorBefore = prevState.players.find((p) => p.id === actorId);
  if (!actorBefore || !actorBefore.isAI) return null;

  const stack = actorBefore.board[color];
  const topCard = stack.cards[stack.cards.length - 1];
  if (!topCard) return null;

  const featuredIcon = topCard.featuredIcon;
  const dogmaParticipants = computeDogmaParticipantStatuses(
    prevState.players.map((p) => ({
      id: p.id,
      name: p.name,
      teamId: p.teamId,
      eliminated: p.eliminated,
      visibleIcons: getVisibleIconCounts(p.board),
    })),
    actorBefore.id,
    topCard,
    prevState.variant
  );

  const parentLogId =
    nextState.activeDogma?.parentLogId ?? nextState.log[prevState.log.length]?.id ?? '';

  return {
    parentLogId,
    actorId: actorBefore.id,
    actorName: actorBefore.name,
    title: `Dogma - ${topCard.name}`,
    card: topCard,
    featuredIcon,
    dogmaParticipants,
    shownLogIds: new Set<string>(),
  };
}

function trackerToNotice(
  tracker: PendingDogmaNoticeTracker,
  details: string[],
  nextState: GameState
): OpponentMoveNotice {
  return {
    id: `opp_move_${nextState.turnNumber}_${nextState.log.length}_${tracker.shownLogIds.size}`,
    actorName: tracker.actorName,
    kind: 'dogma',
    title: tracker.title,
    card: tracker.card,
    featuredIcon: tracker.featuredIcon,
    dogmaParticipants: tracker.dogmaParticipants,
    details,
  };
}

function buildOpponentMoveNotice(
  prevState: GameState,
  nextState: GameState,
  actorId: string,
  action: TurnAction,
  mode: AppSettings['showOpponentMoves'],
  suppressPopups: boolean
): OpponentMoveNotice | null {
  const actorBefore = prevState.players.find((p) => p.id === actorId);
  const actorAfter = nextState.players.find((p) => p.id === actorId);
  if (mode !== 'full' || suppressPopups || !actorBefore || !actorAfter || !actorBefore.isAI) {
    return null;
  }

  const newLogs = nextState.log.slice(prevState.log.length).map((e) => e.message);

  if (action.type === 'meld') {
    const card = actorBefore.hand.find((c) => c.instanceId === action.cardInstanceId);
    if (!card) return null;
    return {
      id: `opp_move_${nextState.turnNumber}_${nextState.log.length}`,
      actorName: actorBefore.name,
      kind: 'meld',
      title: `Meld - ${card.name}`,
      card,
      details: newLogs,
    };
  }

  if (action.type === 'draw') {
    const beforeIds = new Set(actorBefore.hand.map((c) => c.instanceId));
    const drawnAges: Age[] = actorAfter.hand
      .filter((c) => !beforeIds.has(c.instanceId))
      .map((c) => c.age);
    return {
      id: `opp_move_${nextState.turnNumber}_${nextState.log.length}`,
      actorName: actorBefore.name,
      kind: 'draw',
      title: `${actorBefore.name} Drew Card`,
      drawnAges: drawnAges.length > 0 ? drawnAges : undefined,
      details: newLogs,
    };
  }

  if (action.type === 'achieve') {
    return {
      id: `opp_move_${nextState.turnNumber}_${nextState.log.length}`,
      actorName: actorBefore.name,
      kind: 'achieve',
      title: `${actorBefore.name} Achieved`,
      achievedAge: action.age,
      details: newLogs,
    };
  }

  return null;
}

export function App() {
  useDragScroll();

  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());

  const [gameState, setGameState] = useState<GameState | null>(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      if (params.get('autostart') === '1') {
        const s = loadSettings();
        return createGame({
          variant: '1v1',
          controlMode: 'vs_ai',
          playerNames: ['Player 1', 'AI Archivist'],
          manualEndTurn: !s.autoEndTurn,
        });
      }
    }
    return null;
  });

  const [autoSavedGame, setAutoSavedGame] = useState<GameState | null>(() => loadAutoMatch());
  const [lastConfig, setLastConfig] = useState<GameConfig>({
    variant: '1v1',
    controlMode: 'vs_ai',
    playerNames: ['Player 1', 'AI Archivist'],
  });

  // Modals & Popups
  const [handoffRevealedForKey, setHandoffRevealedForKey] = useState<string>('');
  const [lastHumanViewerId, setLastHumanViewerId] = useState<string | null>(null);
  const [showRulesModal, setShowRulesModal] = useState(false);
  const [showUIGuideModal, setShowUIGuideModal] = useState(false);
  const [showSaveModal, setShowSaveModal] = useState(false);
  const [showCardBrowser, setShowCardBrowser] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [showAboutModal, setShowAboutModal] = useState(false);
  const [aboutInitialSubView, setAboutInitialSubView] = useState<'main' | 'changelog' | 'ai'>('main');
  const [showBenchmarkModal, setShowBenchmarkModal] = useState(false);
  const [weightsVersion, setWeightsVersion] = useState(0);
  const [pendingAllAIConfig, setPendingAllAIConfig] = useState<GameConfig | null>(null);
  const [aiAutoMode, setAiAutoMode] = useState<boolean>(true);
  const [aiPaused, setAiPaused] = useState<boolean>(false);
  const [victoryHiddenForInspect, setVictoryHiddenForInspect] = useState<boolean>(false);
  const [popupQueue, setPopupQueue] = useState<AppPopupItem[]>([]);
  const [aiTraces, setAiTraces] = useState<AIDecisionTrace[]>([]);
  const [debugToast, setDebugToast] = useState<string | null>(null);
  const debugToastTimerRef = useRef<number | null>(null);
  const activeAIDogmaTrackerRef = useRef<PendingDogmaNoticeTracker | null>(null);
  const gameStateRef = useRef<GameState | null>(gameState);
  gameStateRef.current = gameState;

  useEffect(() => {
    applyColorSchemeToDocument(settings.colorScheme);
  }, [settings.colorScheme]);

  useEffect(() => {
    return () => {
      if (debugToastTimerRef.current !== null) {
        window.clearTimeout(debugToastTimerRef.current);
      }
    };
  }, []);

  const enqueuePopups = useCallback((items: AppPopupItem[]) => {
    if (items.length === 0) return;
    setPopupQueue((prev) => {
      const seen = new Set(prev.map((item) => item.id));
      const fresh = items.filter((item) => !seen.has(item.id));
      return fresh.length > 0 ? [...prev, ...fresh] : prev;
    });
  }, []);

  const dismissActivePopup = useCallback(() => {
    setPopupQueue((prev) => prev.slice(1));
  }, []);

  const handleUpdateSettings = useCallback(
    (patch: Partial<AppSettings>) => {
      setSettings((prev) => {
        const next = { ...prev, ...patch };
        saveSettings(next);
        return next;
      });
      if (patch.autoEndTurn !== undefined) {
        const manual = !patch.autoEndTurn;
        setGameState((prev) => {
          if (!prev) return prev;
          const next = setManualEndTurn(prev, manual, !aiAutoMode && manual);
          saveAutoMatch(next);
          return next;
        });
      }
    },
    [aiAutoMode]
  );

  const handleToggleDebugUnlock = useCallback(() => {
    const nextUnlocked = !settings.debugUnlocked;
    handleUpdateSettings(
      nextUnlocked
        ? { debugUnlocked: true }
        : {
            debugUnlocked: false,
            debugRevealHidden: false,
            debugShowAiDecisions: false,
          }
    );
    setDebugToast(nextUnlocked ? 'Debug options unlocked' : 'Debug options hidden');
    if (debugToastTimerRef.current !== null) {
      window.clearTimeout(debugToastTimerRef.current);
    }
    debugToastTimerRef.current = window.setTimeout(() => {
      debugToastTimerRef.current = null;
      setDebugToast(null);
    }, 3200);
  }, [settings.debugUnlocked, handleUpdateSettings]);

  // Sync document.body.dataset.state for shell parity & verification
  useEffect(() => {
    if (!gameState) {
      document.body.dataset.state = 'title';
    } else if (gameState.phase === 'gameover') {
      document.body.dataset.state = 'gameover';
    } else {
      document.body.dataset.state = 'playing';
    }
  }, [gameState]);

  // Auto-save whenever gameState updates
  useEffect(() => {
    if (gameState) {
      saveAutoMatch(gameState);
      setAutoSavedGame(gameState);
    }
  }, [gameState]);

  // Determine whose turn / prompt needs resolution
  const activeActorId = useMemo(() => {
    if (!gameState || gameState.phase === 'gameover') return null;
    if (gameState.pendingPrompts.length > 0) {
      return gameState.pendingPrompts[0].playerId;
    }
    return gameState.players[gameState.currentPlayerIndex]?.id ?? null;
  }, [gameState]);

  const activeActor = useMemo(
    () => gameState?.players.find((p) => p.id === activeActorId) ?? null,
    [gameState, activeActorId]
  );

  const humanPlayers = useMemo(
    () => (gameState ? gameState.players.filter((p) => !p.isAI) : []),
    [gameState]
  );
  const isAllAI = gameState !== null && humanPlayers.length === 0;
  const isMultiHuman = humanPlayers.length > 1;

  // Fair AI turn loop (strictly reads ONLY sanitized PlayerView, pauses while popups or Pause active)
  useEffect(() => {
    if (
      !gameState ||
      !activeActor ||
      !activeActor.isAI ||
      gameState.phase === 'gameover' ||
      (isAllAI && aiAutoMode && aiPaused) ||
      (gameState.phase === 'playing' &&
        gameState.actionsRemaining <= 0 &&
        gameState.pendingPrompts.length === 0) ||
      popupQueue.length > 0 ||
      showSettingsModal ||
      showSaveModal
    ) {
      return;
    }

    const timer = window.setTimeout(() => {
      const promptPlayerId = gameState.pendingPrompts[0]?.playerId;
      const actorId = promptPlayerId ?? gameState.players[gameState.currentPlayerIndex]?.id;
      const actor = gameState.players.find((p) => p.id === actorId);
      if (!actor || !actor.isAI) return;

      const safeView = projectPlayerView(gameState, actor.id);
      const trace: AIDecisionTrace | undefined =
        settings.debugUnlocked && settings.debugShowAiDecisions
          ? {
              id: '',
              turn: gameState.turnNumber,
              actorId: actor.id,
              actorName: actor.name,
              actionLabel: '',
              situationSummary: '',
              chosenLabel: '',
              candidates: [],
            }
          : undefined;

      const aiAction = chooseActionForBackend(safeView, actor.aiBackend, trace);
      const nextState = applyAction(gameState, aiAction);

      if (trace) {
        setAiTraces((prev) => [...prev.slice(-49), trace]);
      }

      const suppressPopups = isAllAI && aiAutoMode;
      const batch: AppPopupItem[] = [];

      if (!suppressPopups) {
        const defaultBaseline = createSequentialPopupBaseline(gameState);
        const tracker =
          aiAction.type === 'dogma' && settings.showOpponentMoves !== 'off'
            ? buildDogmaNoticeTracker(gameState, nextState, actor.id, aiAction.color)
            : aiAction.type === 'answer_prompt' && settings.showOpponentMoves !== 'off'
            ? activeAIDogmaTrackerRef.current
            : null;

        if (tracker && !tracker.popupBaseline) {
          tracker.popupBaseline = defaultBaseline;
        }

        if (tracker) {
          const flushed = flushPendingDogmaNotice(tracker, nextState, {
            excludeSelfExecuteSubEntries: true,
          });
          if (flushed.details !== null) {
            const notice = trackerToNotice(tracker, flushed.details, nextState);
            batch.push({ id: `opp_${notice.id}`, kind: 'opponent_move', notice });
            batch.push(
              ...collectPopupItemsFromBaseline(
                tracker.popupBaseline ?? defaultBaseline,
                nextState,
                settings,
                suppressPopups
              )
            );
            tracker.popupBaseline = createSequentialPopupBaseline(nextState);
          }
          activeAIDogmaTrackerRef.current = flushed.done ? null : tracker;
        } else {
          if (aiAction.type === 'dogma' || settings.showOpponentMoves === 'off') {
            activeAIDogmaTrackerRef.current = null;
          }
          const seqItems = collectPopupItemsFromBaseline(
            defaultBaseline,
            nextState,
            settings,
            suppressPopups
          );
          const rawNotice = buildOpponentMoveNotice(
            gameState,
            nextState,
            actor.id,
            aiAction,
            settings.showOpponentMoves,
            suppressPopups
          );
          const hasAch = seqItems.some((item) => item.kind === 'achievement');
          const notice =
            rawNotice && rawNotice.kind === 'achieve' && hasAch ? null : rawNotice;
          if (notice) {
            batch.push({ id: `opp_${notice.id}`, kind: 'opponent_move', notice });
          }
          batch.push(...seqItems);
        }
      } else {
        activeAIDogmaTrackerRef.current = null;
      }

      saveAutoMatch(nextState);
      setAutoSavedGame(nextState);
      setGameState(nextState);
      if (batch.length > 0) {
        enqueuePopups(batch);
      }
    }, 420);

    return () => window.clearTimeout(timer);
  }, [
    gameState,
    activeActor,
    isAllAI,
    aiAutoMode,
    aiPaused,
    popupQueue.length,
    enqueuePopups,
    showSettingsModal,
    showSaveModal,
    settings.debugUnlocked,
    settings.debugShowAiDecisions,
    settings.showOpponentMoves,
    settings.achievementPopups,
  ]);

  const launchGame = useCallback(
    (config: GameConfig, useAutoMode: boolean) => {
      setLastConfig(config);
      const allAI = Boolean(config.playerIsAI?.length && config.playerIsAI.every(Boolean));
      const manual = !settings.autoEndTurn;
      const fresh = createGame({
        ...config,
        manualEndTurn: manual,
        manualEndTurnForAI: allAI && !useAutoMode && manual,
      });
      setHandoffRevealedForKey('');
      setPopupQueue([]);
      activeAIDogmaTrackerRef.current = null;
      setAiTraces([]);
      setAiPaused(false);
      setVictoryHiddenForInspect(false);
      saveAutoMatch(fresh);
      setAutoSavedGame(fresh);
      setGameState(fresh);
    },
    [settings.autoEndTurn]
  );

  const handleStartGame = useCallback(
    (config: GameConfig) => {
      const allAI = Boolean(config.playerIsAI?.length && config.playerIsAI.every(Boolean));
      if (allAI) {
        setLastConfig(config);
        setPendingAllAIConfig(config);
        return;
      }
      launchGame(config, aiAutoMode);
    },
    [aiAutoMode, launchGame]
  );

  const handleConfirmAllAIStart = useCallback(() => {
    if (!pendingAllAIConfig) return;
    const cfg = pendingAllAIConfig;
    setPendingAllAIConfig(null);
    launchGame(cfg, aiAutoMode);
  }, [pendingAllAIConfig, aiAutoMode, launchGame]);

  const handleResumeAutoSave = useCallback(() => {
    const saved = loadAutoMatch();
    if (saved) {
      setLastConfig({
        variant: saved.variant,
        controlMode: saved.controlMode,
        playerNames: saved.players.map((p) => p.name),
        playerIsAI: saved.players.map((p) => p.isAI),
        playerAIBackends: saved.players.map((p) => p.aiBackend ?? 'heuristic'),
      });
      setHandoffRevealedForKey('');
      setPopupQueue([]);
      activeAIDogmaTrackerRef.current = null;
      setVictoryHiddenForInspect(false);
      setAiPaused(false);
      const manual = !settings.autoEndTurn;
      const savedAllAI = saved.players.every((p) => p.isAI);
      const next = setManualEndTurn(saved, manual, savedAllAI && !aiAutoMode && manual);
      saveAutoMatch(next);
      setAutoSavedGame(next);
      setGameState(next);
    }
  }, [settings.autoEndTurn, aiAutoMode]);

  const handleAction = useCallback(
    (action: TurnAction) => {
      const prev = gameStateRef.current;
      if (!prev) return;
      try {
        const next = applyAction(prev, action);
        saveAutoMatch(next);
        setAutoSavedGame(next);
        setGameState(next);
        const suppressPopups = next.players.every((p) => p.isAI) && aiAutoMode;
        const seqItems = collectPopupItemsFromBaseline(
          createSequentialPopupBaseline(prev),
          next,
          {
            showOpponentMoves: settings.showOpponentMoves,
            achievementPopups: settings.achievementPopups,
          },
          suppressPopups
        );
        const batch: AppPopupItem[] = [...seqItems];

        if (action.type === 'answer_prompt' && activeAIDogmaTrackerRef.current && !suppressPopups) {
          const tracker = activeAIDogmaTrackerRef.current;
          if (settings.showOpponentMoves !== 'off') {
            const flushed = flushPendingDogmaNotice(tracker, next, {
              excludeSelfExecuteSubEntries: true,
              skipEmitIfOnlyActorId: action.playerId,
            });
            if (flushed.details !== null && flushed.details.length > 0) {
              const notice = trackerToNotice(tracker, flushed.details, next);
              const oppPopup: AppPopupItem = {
                id: `opp_${notice.id}`,
                kind: 'opponent_move',
                notice,
              };
              const oppStartIdx = batch.findIndex((item) =>
                isPopupForActor(item, tracker.actorId, tracker.actorName)
              );
              if (oppStartIdx === -1) {
                batch.push(oppPopup);
              } else {
                batch.splice(oppStartIdx, 0, oppPopup);
              }
            }
            tracker.popupBaseline = createSequentialPopupBaseline(next);
            if (flushed.done) {
              activeAIDogmaTrackerRef.current = null;
            }
          } else {
            activeAIDogmaTrackerRef.current = null;
          }
        }

        if (batch.length > 0) {
          enqueuePopups(batch);
        }
      } catch (err) {
        console.error('Action rejected:', err);
      }
    },
    [aiAutoMode, settings.achievementPopups, settings.showOpponentMoves, enqueuePopups]
  );

  // Track active human viewer across pass-and-play turns

  useEffect(() => {
    if (activeActor && !activeActor.isAI) {
      setLastHumanViewerId(activeActor.id);
    }
  }, [activeActor]);

  // Determine which player's PlayerView to render
  const viewerId = useMemo(() => {
    if (!gameState) return null;
    if (isAllAI) return gameState.players[0].id;
    if (isMultiHuman) {
      if (activeActor && !activeActor.isAI) return activeActor.id;
      if (lastHumanViewerId && humanPlayers.some((p) => p.id === lastHumanViewerId)) {
        return lastHumanViewerId;
      }
      return humanPlayers[0].id;
    }
    return humanPlayers[0]?.id ?? gameState.players[0].id;
  }, [gameState, isAllAI, isMultiHuman, activeActor, lastHumanViewerId, humanPlayers]);

  const handoffKey = useMemo(() => {
    if (!gameState || !isMultiHuman || !activeActorId) return '';
    return `${gameState.phase}_${gameState.turnNumber}_${activeActorId}`;
  }, [gameState, isMultiHuman, activeActorId]);

  const needsPrivacyCurtain =
    gameState !== null &&
    isMultiHuman &&
    gameState.phase !== 'gameover' &&
    activeActor !== null &&
    !activeActor.isAI &&
    handoffRevealedForKey !== handoffKey;

  const playerView = useMemo(() => {
    if (!gameState || !viewerId) return null;
    return projectPlayerView(gameState, viewerId, {
      revealHidden:
        isAllAI ||
        gameState.phase === 'gameover' ||
        (settings.debugUnlocked && settings.debugRevealHidden),
    });
  }, [gameState, viewerId, isAllAI, settings.debugUnlocked, settings.debugRevealHidden]);

  const handleDebugEndGame = useCallback(
    (outcome: 'win' | 'lose') => {
      if (!viewerId) return;
      setGameState((prev) => {
        if (!prev) return prev;
        const next = debugTriggerEndGame(prev, viewerId, outcome);
        saveAutoMatch(next);
        return next;
      });
    },
    [viewerId]
  );

  const handleDebugTakeCard = useCallback(
    (defId: string) => {
      if (!viewerId) return;
      setGameState((prev) => {
        if (!prev) return prev;
        const next = debugTakeAnyCard(prev, viewerId, defId).nextState;
        saveAutoMatch(next);
        return next;
      });
    },
    [viewerId]
  );

  const activePopup = popupQueue[0] ?? null;

  return (
    <IconNamingProvider useOfficialIconNames={settings.useOfficialIconNames}>
      {!gameState || !playerView ? (
        <TitleScreen
          autoSavedGame={autoSavedGame}
          weightsVersion={weightsVersion}
          onStartGame={handleStartGame}
          onResumeAutoSave={handleResumeAutoSave}
          onDeleteAutoSave={() => {
            clearAutoMatch();
            setAutoSavedGame(null);
          }}
          onOpenSettings={() => setShowSettingsModal(true)}
          onToggleDebugUnlock={handleToggleDebugUnlock}
          onOpenRules={() => setShowRulesModal(true)}
          onOpenUIGuide={() => setShowUIGuideModal(true)}
          onOpenCardBrowser={() => setShowCardBrowser(true)}
          onOpenAbout={() => {
            setAboutInitialSubView('main');
            setShowAboutModal(true);
          }}
        />
      ) : (
        <>
          <TabletopView
            view={playerView}
            settings={settings}
            aiTraces={aiTraces}
            aiAutoMode={aiAutoMode}
            isAiPaused={aiPaused}
            suppressPrompts={activePopup !== null}
            onToggleAiPause={() => setAiPaused((p) => !p)}
            onReopenVictory={() => setVictoryHiddenForInspect(false)}
            onAction={handleAction}
            onUpdateSettings={handleUpdateSettings}
            onOpenSettings={() => setShowSettingsModal(true)}
            onToggleDebugUnlock={handleToggleDebugUnlock}
          />

          {needsPrivacyCurtain && activeActor && (
            <PrivacyCurtain
              playerName={activeActor.name}
              phaseLabel={
                gameState.phase === 'setup' ? 'Starting Card Selection' : `Turn ${gameState.turnNumber}`
              }
              onReveal={() => setHandoffRevealedForKey(handoffKey)}
            />
          )}

          {gameState.phase === 'gameover' &&
            gameState.victory &&
            !victoryHiddenForInspect &&
            activePopup === null && (
            <VictoryModal
              summary={gameState.victory.summary}
              reason={gameState.victory.reason}
              totalTurns={gameState.turnNumber}
              is2v2={gameState.variant === '2v2'}
              players={gameState.players.map((p) => ({
                id: p.id,
                name: p.name,
                teamId: p.teamId,
                score: gameState.victory!.finalScores[p.id] ?? 0,
                achievements: gameState.victory!.finalAchievements[p.id] ?? 0,
                highestTopAge: Math.max(
                  gameState.highestAgeReachedByPlayer?.[p.id] ?? 1,
                  getHighestTopCardAge(p.board)
                ),
                isWinner: gameState.victory!.winnerPlayerIds.includes(p.id),
              }))}
              chronology={gameState.chronologyEvents ?? []}
              onInspectBoard={() => setVictoryHiddenForInspect(true)}
              onExportChronicle={() => {
                const playersSummary = gameState.players.map((p) => ({
                  id: p.id,
                  name: p.name,
                  teamId: p.teamId,
                  score: gameState.victory!.finalScores[p.id] ?? 0,
                  achievements: gameState.victory!.finalAchievements[p.id] ?? 0,
                  highestTopAge: Math.max(
                    gameState.highestAgeReachedByPlayer?.[p.id] ?? 1,
                    getHighestTopCardAge(p.board)
                  ),
                  isWinner: gameState.victory!.winnerPlayerIds.includes(p.id),
                }));
                const text = formatMatchChronicleText({
                  summary: gameState.victory!.summary,
                  reason: gameState.victory!.reason,
                  totalTurns: gameState.turnNumber,
                  variant: gameState.variant,
                  seed: gameState.seed,
                  players: playersSummary,
                  chronology: gameState.chronologyEvents ?? [],
                  log: gameState.log,
                  useOfficialIconNames: settings.useOfficialIconNames,
                });
                const stamp = new Date().toISOString().slice(0, 10);
                downloadTextFile(
                  `innovation-chronicle-${gameState.variant}-turn-${gameState.turnNumber}-${stamp}.txt`,
                  text,
                  'text/plain;charset=utf-8'
                );
              }}
              onPlayAgain={() => {
                clearAutoMatch();
                handleStartGame({ ...lastConfig, seed: generateRandomSeed() });
              }}
              onReturnTitle={() => {
                clearAutoMatch();
                setAutoSavedGame(null);
                setPopupQueue([]);
                activeAIDogmaTrackerRef.current = null;
                setVictoryHiddenForInspect(false);
                setGameState(null);
              }}
            />
          )}
        </>
      )}

      {showRulesModal && <RulesModal onClose={() => setShowRulesModal(false)} />}

      {showUIGuideModal && (
        <UIGuideModal
          layoutMode={settings.layoutMode}
          onClose={() => setShowUIGuideModal(false)}
        />
      )}

      {showCardBrowser && <CardBrowserModal onClose={() => setShowCardBrowser(false)} />}

      {showAboutModal && (
        <AboutModal
          initialSubView={aboutInitialSubView}
          onClose={() => setShowAboutModal(false)}
          onOpenBenchmark={() => {
            setShowAboutModal(false);
            setShowBenchmarkModal(true);
          }}
          onWeightsChanged={() => setWeightsVersion((v) => v + 1)}
        />
      )}

      <BenchmarkModal
        open={showBenchmarkModal}
        weightsVersion={weightsVersion}
        onClose={() => {
          setShowBenchmarkModal(false);
          setAboutInitialSubView('ai');
          setShowAboutModal(true);
        }}
      />

      <AllAISetupModal
        open={pendingAllAIConfig !== null}
        autoMode={aiAutoMode}
        onChangeAutoMode={setAiAutoMode}
        settings={settings}
        onUpdateSettings={handleUpdateSettings}
        onConfirmStart={handleConfirmAllAIStart}
        onCancel={() => setPendingAllAIConfig(null)}
      />

      <SettingsModal
        open={showSettingsModal}
        settings={settings}
        onUpdateSettings={handleUpdateSettings}
        onOpenSaves={() => setShowSaveModal(true)}
        onSaveAndExitToMenu={() => {
          if (gameState) {
            saveAutoMatch(gameState);
            setAutoSavedGame(gameState);
          }
          setPopupQueue([]);
          activeAIDogmaTrackerRef.current = null;
          setVictoryHiddenForInspect(false);
          setAiPaused(false);
          setGameState(null);
        }}
        currentState={gameState}
        viewerId={viewerId}
        onDebugEndGame={handleDebugEndGame}
        onDebugTakeCard={handleDebugTakeCard}
        onClose={() => setShowSettingsModal(false)}
      />

      <OpponentMoveModal
        notice={activePopup?.kind === 'opponent_move' ? activePopup.notice : null}
        onDismiss={dismissActivePopup}
      />

      <SelfExecuteModal
        event={activePopup?.kind === 'self_execute' ? activePopup.event : null}
        onDismiss={dismissActivePopup}
      />

      <RepeatDrawModal
        event={activePopup?.kind === 'repeat_draw' ? activePopup.event : null}
        remainingCount={
          activePopup?.kind === 'repeat_draw'
            ? popupQueue.slice(1).filter((item) => item.kind === 'repeat_draw').length
            : 0
        }
        onDismiss={dismissActivePopup}
      />

      <AchievementPopupModal
        notice={activePopup?.kind === 'achievement' ? activePopup.notice : null}
        onDismiss={dismissActivePopup}
      />

      {showSaveModal && (
        <SaveLoadModal
          currentState={gameState}
          onLoadState={(loaded) => {
            setLastConfig({
              variant: loaded.variant,
              controlMode: loaded.controlMode,
              playerNames: loaded.players.map((p) => p.name),
              playerIsAI: loaded.players.map((p) => p.isAI),
              playerAIBackends: loaded.players.map((p) => p.aiBackend ?? 'heuristic'),
            });
            setHandoffRevealedForKey('');
            setPopupQueue([]);
            activeAIDogmaTrackerRef.current = null;
            setAiTraces([]);
            setVictoryHiddenForInspect(false);
            setAiPaused(false);
            const manual = !settings.autoEndTurn;
            const loadedAllAI = loaded.players.every((p) => p.isAI);
            const next = setManualEndTurn(loaded, manual, loadedAllAI && !aiAutoMode && manual);
            saveAutoMatch(next);
            setAutoSavedGame(next);
            setGameState(next);
          }}
          onClose={() => setShowSaveModal(false)}
        />
      )}

      {debugToast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-5 left-1/2 -translate-x-1/2 z-[80] pointer-events-none px-4 py-2 rounded-full border border-t-accent/60 bg-t-table/95 text-xs sm:text-sm font-medium text-t-text shadow-2xl"
        >
          {debugToast}
        </div>
      )}
    </IconNamingProvider>
  );
}

export default App;
