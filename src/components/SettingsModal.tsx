import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Download,
  FolderOpen,
  Maximize2,
  Minimize2,
  Search,
  X,
} from 'lucide-react';
import { ALL_AGES } from '../engine/constants';
import { listAllCardsWithLocations } from '../engine/debug';
import type {
  AppSettings,
  CardSizeMode,
  ChronicleDirection,
  IconNamesMode,
  LayoutMode,
  PlayerTurnPopupsMode,
  ShowOpponentMovesMode,
} from '../engine/settings';
import {
  AI_DIFFICULTY_PROFILES,
  hasTrainedTDWeights,
  normalizeAIBackend,
} from '../engine/tdWeights';
import { COLOR_SCHEME_OPTIONS, getColorSchemeOption } from '../engine/themes';
import type { AIAssistanceMode, AIBackend, Age, GameState, UndoMode } from '../engine/types';
import { useBackHandler } from '../contexts/BackNavigationContext';
import { usePwaInstall } from '../hooks/usePwaInstall';
import { ColorShapeMark } from './IconGlyph';
import { OfflineExportButton } from './OfflineExportButton';
import { PwaInstallHintText } from './PwaInstallHintText';

interface SettingsModalProps {
  open: boolean;
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onOpenSaves: () => void;
  onSaveAndExitToMenu?: () => void;
  currentState: GameState | null;
  viewerId: string | null;
  onDebugEndGame?: (outcome: 'win' | 'lose') => void;
  onDebugTakeCard?: (defId: string) => void;
  onDebugChangeUndoMode?: (mode: UndoMode) => void;
  onDebugChangeAiAssistance?: (mode: AIAssistanceMode) => void;
  onDebugTakeOverPlayer?: (playerId: string) => void;
  onDebugSwapPlayer?: (aiPlayerId: string) => void;
  onDebugUpdateMatchSeats?: (
    seats: Array<{ id: string; name: string; isAI: boolean; aiBackend?: AIBackend }>
  ) => void;
  onClose: () => void;
}

function isAppleIPhone(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const platform = navigator.platform || '';
  return /iPhone/i.test(ua) || /iPhone/i.test(platform);
}

function isFullscreenSupported(): boolean {
  if (typeof document === 'undefined' || isAppleIPhone()) return false;
  const root = document.documentElement as HTMLElement & {
    webkitRequestFullscreen?: () => Promise<void> | void;
  };
  return (
    typeof root?.requestFullscreen === 'function' ||
    typeof root?.webkitRequestFullscreen === 'function'
  );
}

const ToggleRow: React.FC<{
  label: string;
  description?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}> = ({ label, description, checked, disabled = false, onChange }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-disabled={disabled}
    disabled={disabled}
    onClick={() => {
      if (!disabled) onChange(!checked);
    }}
    className={`w-full min-h-[38px] flex items-center justify-between gap-2.5 px-2.5 py-1.5 text-left transition-colors ${
      disabled
        ? 'opacity-55 cursor-not-allowed'
        : 'hover:bg-t-text/5 cursor-pointer'
    }`}
  >
    <div className="min-w-0">
      <div className="text-[12.5px] sm:text-[13px] font-semibold text-t-text leading-tight">
        {label}
      </div>
      {description && (
        <div className="text-[10.5px] text-t-text-faint leading-tight mt-0.5">{description}</div>
      )}
    </div>
    <span
      className={`shrink-0 inline-flex items-center w-10 h-5 rounded-full p-0.5 transition-colors ${
        checked && !disabled ? 'bg-t-accent' : 'bg-t-elevated'
      }`}
    >
      <span
        className={`w-4 h-4 rounded-full bg-t-text shadow transition-transform ${
          checked && !disabled ? 'translate-x-5' : 'translate-x-0'
        }`}
      />
    </span>
  </button>
);

const SegmentedRow = <T extends string>({
  label,
  description,
  value,
  options,
  wideButtons = false,
  onChange,
}: {
  label: string;
  description?: string;
  value: T;
  options: Array<{ value: T; label: string }>;
  wideButtons?: boolean;
  onChange: (next: T) => void;
}) => (
  <div className="min-h-[40px] px-2.5 py-1.5 flex flex-col justify-center sm:flex-row sm:items-center sm:justify-between gap-1.5 sm:gap-2.5">
    <div className="min-w-0">
      <div className="text-[12.5px] sm:text-[13px] font-semibold text-t-text leading-tight">
        {label}
      </div>
      {description && (
        <div className="text-[10.5px] text-t-text-faint leading-tight mt-0.5">{description}</div>
      )}
    </div>
    <div
      className={`grid gap-1 sm:shrink-0 ${wideButtons ? 'sm:w-[216px]' : 'sm:w-[192px]'}`}
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
    >
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          onClick={() => onChange(opt.value)}
          className={`min-h-[28px] ${
            wideButtons
              ? 'px-1 text-[10.5px] sm:text-[11px] whitespace-nowrap leading-tight text-center'
              : 'px-2 text-[11px] whitespace-nowrap'
          } rounded font-semibold border transition-colors cursor-pointer ${
            value === opt.value
              ? 'bg-t-accent text-t-on-accent border-t-accent'
              : 'bg-t-panel text-t-text-muted border-t-border/20 hover:text-t-text'
          }`}
        >
          {opt.label}
        </button>
      ))}
    </div>
  </div>
);

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  settings,
  onUpdateSettings,
  onOpenSaves,
  onSaveAndExitToMenu,
  currentState,
  viewerId,
  onDebugEndGame,
  onDebugTakeCard,
  onDebugChangeUndoMode,
  onDebugChangeAiAssistance,
  onDebugTakeOverPlayer,
  onDebugSwapPlayer,
  onDebugUpdateMatchSeats,
  onClose,
}) => {
  const [showColorSchemeMenu, setShowColorSchemeMenu] = useState(false);
  const [showTakeCardPicker, setShowTakeCardPicker] = useState(false);
  const [showTakeOverPicker, setShowTakeOverPicker] = useState(false);
  const [showSwapPlayerPicker, setShowSwapPlayerPicker] = useState(false);
  const [showMatchSetupModal, setShowMatchSetupModal] = useState(false);
  const [seatsDraft, setSeatsDraft] = useState<
    Array<{ id: string; name: string; isAI: boolean; aiBackend: AIBackend }>
  >([]);
  const [cardSearch, setCardSearch] = useState('');
  const [cardAgeFilter, setCardAgeFilter] = useState<'all' | Age>('all');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const { canInstall, installHint, triggerInstall } = usePwaInstall();

  const canUseFullscreen = useMemo(() => isFullscreenSupported(), []);
  const isMultiHumanGame = useMemo(
    () => Boolean(currentState && currentState.players.filter((p) => !p.isAI).length > 1),
    [currentState]
  );

  useEffect(() => {
    if (!open || typeof document === 'undefined') return;
    const syncFullscreen = () => {
      const doc = document as Document & { webkitFullscreenElement?: Element | null };
      setIsFullscreen(Boolean(doc.fullscreenElement ?? doc.webkitFullscreenElement));
    };
    syncFullscreen();
    document.addEventListener('fullscreenchange', syncFullscreen);
    document.addEventListener('webkitfullscreenchange', syncFullscreen as EventListener);
    return () => {
      document.removeEventListener('fullscreenchange', syncFullscreen);
      document.removeEventListener('webkitfullscreenchange', syncFullscreen as EventListener);
    };
  }, [open]);

  const handleToggleFullscreen = () => {
    if (!canUseFullscreen || typeof document === 'undefined') return;
    try {
      const doc = document as Document & {
        webkitFullscreenElement?: Element | null;
        webkitExitFullscreen?: () => Promise<void> | void;
      };
      const root = document.documentElement as HTMLElement & {
        webkitRequestFullscreen?: () => Promise<void> | void;
      };
      const active = Boolean(doc.fullscreenElement ?? doc.webkitFullscreenElement);
      if (active) {
        const res = doc.exitFullscreen ? doc.exitFullscreen() : doc.webkitExitFullscreen?.();
        if (res && typeof (res as Promise<void>).catch === 'function') {
          (res as Promise<void>).catch(() => {});
        }
      } else {
        const res = root.requestFullscreen
          ? root.requestFullscreen()
          : root.webkitRequestFullscreen?.();
        if (res && typeof (res as Promise<void>).catch === 'function') {
          (res as Promise<void>).catch(() => {});
        }
      }
    } catch {
      // Ignore fullscreen errors cleanly on unsupported contexts
    }
  };

  useEffect(() => {
    if (!open) {
      setShowColorSchemeMenu(false);
      setShowTakeCardPicker(false);
      setShowTakeOverPicker(false);
      setShowSwapPlayerPicker(false);
      setShowMatchSetupModal(false);
      setCardSearch('');
      setCardAgeFilter('all');
    }
  }, [open]);

  useEffect(() => {
    if (!settings.debugUnlocked) {
      if (showTakeCardPicker) setShowTakeCardPicker(false);
      if (showTakeOverPicker) setShowTakeOverPicker(false);
      if (showSwapPlayerPicker) setShowSwapPlayerPicker(false);
      if (showMatchSetupModal) setShowMatchSetupModal(false);
    }
  }, [
    settings.debugUnlocked,
    showTakeCardPicker,
    showTakeOverPicker,
    showSwapPlayerPicker,
    showMatchSetupModal,
  ]);

  const cardLocations = useMemo(() => {
    if (!showTakeCardPicker || !currentState || !viewerId) return [];
    return listAllCardsWithLocations(currentState, viewerId);
  }, [showTakeCardPicker, currentState, viewerId]);

  const filteredDebugCards = useMemo(() => {
    const q = cardSearch.trim().toLowerCase();
    return cardLocations.filter(({ def, locationLabel }) => {
      if (cardAgeFilter !== 'all' && def.age !== cardAgeFilter) return false;
      if (!q) return true;
      return (
        def.name.toLowerCase().includes(q) ||
        def.id.toLowerCase().includes(q) ||
        locationLabel.toLowerCase().includes(q)
      );
    });
  }, [cardLocations, cardAgeFilter, cardSearch]);

  const inActiveMatch = Boolean(currentState && currentState.phase !== 'gameover' && viewerId);
  const isAllAIGame = Boolean(currentState && currentState.players.every((p) => p.isAI));
  const aiSeatsInGame = useMemo(
    () => (currentState ? currentState.players.filter((p) => p.isAI) : []),
    [currentState]
  );
  const isAiVsPlayerGame = Boolean(
    currentState && !isAllAIGame && aiSeatsInGame.length > 0 && currentState.players.some((p) => !p.isAI)
  );
  const activeScheme = getColorSchemeOption(settings.colorScheme);

  useBackHandler(open, onClose, 50);
  useBackHandler(open && showColorSchemeMenu, () => setShowColorSchemeMenu(false), 60);
  useBackHandler(
    open && settings.debugUnlocked && showTakeCardPicker && inActiveMatch && Boolean(onDebugTakeCard),
    () => setShowTakeCardPicker(false),
    60
  );
  useBackHandler(
    open && settings.debugUnlocked && showTakeOverPicker && inActiveMatch,
    () => setShowTakeOverPicker(false),
    60
  );
  useBackHandler(
    open && settings.debugUnlocked && showSwapPlayerPicker && inActiveMatch,
    () => setShowSwapPlayerPicker(false),
    60
  );
  useBackHandler(
    open && settings.debugUnlocked && showMatchSetupModal && inActiveMatch,
    () => setShowMatchSetupModal(false),
    60
  );

  const openDebugMatchSetup = () => {
    if (!currentState) return;
    setSeatsDraft(
      currentState.players.map((p) => ({
        id: p.id,
        name: p.name,
        isAI: p.isAI,
        aiBackend: normalizeAIBackend(p.aiBackend),
      }))
    );
    setShowMatchSetupModal(true);
  };

  if (!open) return null;

  return (
    <>
      <div
        className="fixed inset-0 z-50 flex items-stretch sm:items-center justify-center bg-black/75 p-0 sm:p-4"
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div className="w-full sm:max-w-lg h-[100dvh] max-h-[100dvh] sm:h-auto sm:max-h-[88vh] flex flex-col rounded-none sm:rounded-xl bg-t-panel border border-t-border/25 text-t-text shadow-2xl overflow-hidden">
          <div className="flex items-center justify-between gap-2 px-safe pt-safe pb-2 sm:px-4 sm:py-2.5 border-b border-t-border/15 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={onClose}
                aria-label="Back from Settings"
                className="inline-flex items-center gap-1 min-h-[30px] px-2 rounded-md border border-t-border/20 text-xs font-medium text-t-text-muted hover:text-t-text hover:bg-t-text/10 cursor-pointer shrink-0"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back</span>
              </button>
              <span className="h-4 w-px bg-t-accent/40 shrink-0" aria-hidden="true" />
              <h2 className="font-display text-base sm:text-lg font-bold truncate">Settings</h2>
            </div>
            {canUseFullscreen && (
              <button
                type="button"
                onClick={handleToggleFullscreen}
                aria-pressed={isFullscreen}
                aria-label={isFullscreen ? 'Exit Full Screen' : 'Enter Full Screen'}
                title={isFullscreen ? 'Exit Full Screen' : 'Full Screen'}
                className="inline-flex items-center justify-center gap-1 min-h-[30px] w-[62px] px-2 rounded-md border border-t-border/20 text-xs font-medium text-t-text-muted hover:text-t-text hover:bg-t-text/10 cursor-pointer shrink-0 transition-colors"
              >
                {isFullscreen ? (
                  <Minimize2 className="w-3.5 h-3.5" />
                ) : (
                  <Maximize2 className="w-3.5 h-3.5" />
                )}
                <span>{isFullscreen ? 'Exit' : 'Full'}</span>
              </button>
            )}
          </div>

          <div className="flex-1 overflow-y-auto p-2.5 sm:p-3 space-y-2.5">
            {currentState && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onSaveAndExitToMenu?.();
                }}
                className="w-full min-h-[36px] rounded-lg border border-t-border/20 bg-t-table/75 px-3 py-1.5 text-xs sm:text-sm font-medium text-t-text-muted hover:text-t-text hover:bg-t-text/10 inline-flex items-center justify-center cursor-pointer transition-colors"
              >
                <span>Exit to Menu and Save Game</span>
              </button>
            )}

            {/* Gameplay Settings */}
            <section className="space-y-1">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-t-highlight px-0.5">
                Gameplay
              </h3>
              <div className="rounded-lg border border-t-border/18 bg-t-table divide-y divide-t-border/12 overflow-hidden">
                <ToggleRow
                  label="Automatically End Turn in AI games"
                  description={
                    isMultiHumanGame
                      ? 'Off in multi-human games (saved for solo AI games).'
                      : undefined
                  }
                  checked={isMultiHumanGame ? false : settings.autoEndTurn}
                  disabled={isMultiHumanGame}
                  onChange={(next) => onUpdateSettings({ autoEndTurn: next })}
                />

                <SegmentedRow<ShowOpponentMovesMode>
                  label="Opponent Move Popups"
                  description="Popups shown after AI opponent actions."
                  value={settings.showOpponentMoves}
                  options={[
                    { value: 'off', label: 'Off' },
                    { value: 'dogma', label: 'Dogma' },
                    { value: 'full', label: 'Full' },
                  ]}
                  onChange={(next) => onUpdateSettings({ showOpponentMoves: next })}
                />

                <SegmentedRow<ShowOpponentMovesMode>
                  label="Human Opponent Recap Pop-ups"
                  description="Recap pop-ups after human opponents act."
                  value={settings.showHumanOpponentMoves}
                  options={[
                    { value: 'off', label: 'Off' },
                    { value: 'dogma', label: 'Dogma' },
                    { value: 'full', label: 'Full' },
                  ]}
                  onChange={(next) => onUpdateSettings({ showHumanOpponentMoves: next })}
                />

                <SegmentedRow<PlayerTurnPopupsMode>
                  label="Player turn popups"
                  description="Card action notices during your turn."
                  value={settings.playerTurnPopups}
                  options={[
                    { value: 'off', label: 'Off' },
                    { value: 'vertical', label: 'Vertical' },
                    { value: 'on', label: 'On' },
                  ]}
                  onChange={(next) => onUpdateSettings({ playerTurnPopups: next })}
                />

                <ToggleRow
                  label="Achievement Popups"
                  description="Show popups when achievements are claimed"
                  checked={settings.achievementPopups}
                  onChange={(next) => onUpdateSettings({ achievementPopups: next })}
                />

                <ToggleRow
                  label="Highlight Opponent's Last Turn"
                  checked={settings.highlightOpponentLastTurn}
                  onChange={(next) => onUpdateSettings({ highlightOpponentLastTurn: next })}
                />
              </div>
            </section>

            {/* Display & Accessibility */}
            <section className="space-y-1">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-t-highlight px-0.5">
                Display &amp; Layout
              </h3>
              <div className="rounded-lg border border-t-border/18 bg-t-table divide-y divide-t-border/12 overflow-hidden">
                <button
                  type="button"
                  onClick={() => setShowColorSchemeMenu(true)}
                  className="w-full min-h-[38px] flex items-center justify-between gap-2.5 px-2.5 py-1.5 text-left hover:bg-t-text/5 cursor-pointer transition-colors"
                >
                  <span className="text-[12.5px] sm:text-[13px] font-semibold text-t-text leading-tight">
                    Colour Scheme
                  </span>
                  <span className="w-[120px] h-[28px] px-2.5 rounded border border-t-border/20 bg-t-panel text-[11px] font-semibold text-t-text-muted inline-flex items-center justify-center whitespace-nowrap shrink-0">
                    {activeScheme.label}
                  </span>
                </button>

                <SegmentedRow<CardSizeMode>
                  label="Text Size"
                  value={settings.textSize}
                  options={[
                    { value: 'small', label: 'Small' },
                    { value: 'medium', label: 'Medium' },
                    { value: 'large', label: 'Large' },
                  ]}
                  onChange={(next) => onUpdateSettings({ textSize: next })}
                />

                <SegmentedRow<CardSizeMode>
                  label="Hand Card Size"
                  value={settings.cardSize}
                  options={[
                    { value: 'small', label: 'Small' },
                    { value: 'medium', label: 'Medium' },
                    { value: 'large', label: 'Large' },
                  ]}
                  onChange={(next) => onUpdateSettings({ cardSize: next })}
                />

                <SegmentedRow<LayoutMode>
                  label="Layout View"
                  value={settings.layoutMode}
                  options={[
                    { value: 'auto', label: 'Auto' },
                    { value: 'landscape', label: 'Horizontal' },
                    { value: 'portrait', label: 'Vertical' },
                  ]}
                  onChange={(next) => onUpdateSettings({ layoutMode: next })}
                />

                {currentState && (
                  <ToggleRow
                    label="Mobile Navigation Bar"
                    checked={settings.mobileNavBar}
                    onChange={(next) => onUpdateSettings({ mobileNavBar: next })}
                  />
                )}

                <ToggleRow
                  label="Show Expanded Hand (2 Rows)"
                  checked={settings.expandedHand}
                  onChange={(next) => onUpdateSettings({ expandedHand: next })}
                />

                <ToggleRow
                  label="Color Blind Mode"
                  description="Shows color shape emblems and text labels on cards."
                  checked={settings.colorBlindMode}
                  onChange={(next) => onUpdateSettings({ colorBlindMode: next })}
                />

                <SegmentedRow<IconNamesMode>
                  label="Icon names on cards"
                  description="Icons, Descriptors, or Official icon names."
                  value={settings.iconNamesMode}
                  options={[
                    { value: 'icons', label: 'Icons' },
                    { value: 'descriptors', label: 'Descriptors' },
                    { value: 'official', label: 'Official' },
                  ]}
                  onChange={(next) => onUpdateSettings({ iconNamesMode: next })}
                />

                <SegmentedRow<ChronicleDirection>
                  label="Chronicle Direction"
                  value={settings.chronicleDirection}
                  wideButtons
                  options={[
                    { value: 'chronological', label: 'Down' },
                    { value: 'reverse', label: 'Up' },
                    { value: 'turns_up_actions_down', label: 'Inverse' },
                  ]}
                  onChange={(next) => onUpdateSettings({ chronicleDirection: next })}
                />
              </div>
            </section>

            {/* Main Menu Settings: Saves & Offline HTML (second from bottom, ahead of Debug Tools) */}
            {!currentState && (
              <section className="space-y-1 pt-1 border-t border-t-border/15">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-t-highlight px-0.5">
                  Saves &amp; Offline HTML
                </h3>
                <div className={`grid grid-cols-1 ${canInstall ? 'sm:grid-cols-3' : 'sm:grid-cols-2'} gap-1.5`}>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenSaves();
                    }}
                    className="min-h-[36px] rounded-lg border border-t-border/25 bg-t-table px-3 py-1.5 text-xs sm:text-sm font-semibold text-t-text hover:border-t-highlight inline-flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <FolderOpen className="w-4 h-4 text-t-highlight" />
                    <span>Saves &amp; Resume</span>
                  </button>
                  {canInstall && (
                    <button
                      type="button"
                      onClick={() => {
                        void triggerInstall();
                      }}
                      className="min-h-[36px] rounded-lg border border-t-border/25 bg-t-table px-3 py-1.5 text-xs sm:text-sm font-semibold text-t-text hover:border-t-highlight inline-flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <Download className="w-4 h-4 text-t-highlight" />
                      <span>Install App</span>
                    </button>
                  )}
                  <div className="flex items-stretch">
                    <OfflineExportButton className="w-full justify-center" />
                  </div>
                </div>
                {canInstall && installHint && (
                  <p className="text-[11px] text-t-text-soft bg-t-table border border-t-border/20 rounded-lg px-2.5 py-1.5">
                    <PwaInstallHintText hint={installHint} />
                  </p>
                )}
              </section>
            )}

            {/* Debug Tools (unlocked via 5-second hold on Settings button) */}
            {settings.debugUnlocked && (
              <section className="space-y-1 pt-1 border-t border-t-border/15">
                <h3 className="text-[11px] font-semibold uppercase tracking-wider text-t-text-sub px-0.5">
                  Debug Tools
                </h3>

                <div className="rounded-lg border border-t-border/18 bg-t-table divide-y divide-t-border/12 overflow-hidden">
                  <ToggleRow
                    label="Reveal Hidden Information"
                    description="Show Hidden Hands and Score Piles"
                    checked={settings.debugRevealHidden}
                    onChange={(next) => onUpdateSettings({ debugRevealHidden: next })}
                  />

                  <ToggleRow
                    label="Show full Chronicle"
                    description="Include hidden information"
                    checked={settings.debugShowFullChronicle}
                    onChange={(next) => onUpdateSettings({ debugShowFullChronicle: next })}
                  />

                  <ToggleRow
                    label="Show AI Decision Making"
                    description="Shows AI tab for heuristic AIs, calculated win % for TD AIs."
                    checked={settings.debugShowAiDecisions}
                    onChange={(next) => onUpdateSettings({ debugShowAiDecisions: next })}
                  />

                  {inActiveMatch && currentState && onDebugChangeUndoMode && (
                    <SegmentedRow<UndoMode>
                      label="Undo (Current Match)"
                      value={currentState.undoMode ?? 'off'}
                      options={[
                        { value: 'off', label: 'Off' },
                        { value: 'fair', label: 'Fair' },
                        { value: 'full', label: 'Full' },
                      ]}
                      onChange={(next) => onDebugChangeUndoMode(next)}
                    />
                  )}

                  {inActiveMatch && currentState && onDebugChangeAiAssistance && (
                    <SegmentedRow<AIAssistanceMode>
                      label="AI Engine Assistance (Current Match)"
                      description="Off, On (player perspective + AI), or Full (+ true win %)."
                      value={currentState.aiAssistanceMode ?? 'off'}
                      options={[
                        { value: 'off', label: 'Off' },
                        { value: 'on', label: 'On' },
                        { value: 'full', label: 'Full' },
                      ]}
                      onChange={(next) => onDebugChangeAiAssistance(next)}
                    />
                  )}

                  {inActiveMatch && onDebugEndGame && onDebugTakeCard && (
                    <div className="px-2.5 py-2 flex flex-col justify-center gap-1.5">
                      <div className="text-[12.5px] sm:text-[13px] font-semibold text-t-text">
                        Match Overrides
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            onDebugEndGame('win');
                            onClose();
                          }}
                          className="min-h-[32px] px-2 rounded-md bg-[#235B34] hover:bg-[#2c6f41] text-[#F5EFE2] text-xs font-semibold inline-flex items-center justify-center cursor-pointer whitespace-nowrap"
                        >
                          <span>Debug Win</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onDebugEndGame('lose');
                            onClose();
                          }}
                          className="min-h-[32px] px-2 rounded-md bg-[#8E2920] hover:bg-[#a63329] text-[#F5EFE2] text-xs font-semibold inline-flex items-center justify-center cursor-pointer whitespace-nowrap"
                        >
                          <span>Debug Lose</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowTakeCardPicker(true)}
                          className="min-h-[32px] px-2 rounded-md border border-t-border/20 bg-t-panel hover:bg-t-elevated text-t-text text-xs font-semibold inline-flex items-center justify-center cursor-pointer whitespace-nowrap transition-colors"
                        >
                          <span>Take Any Card</span>
                        </button>
                        {onDebugUpdateMatchSeats && (
                          <button
                            type="button"
                            onClick={openDebugMatchSetup}
                            className="min-h-[32px] px-2 rounded-md border border-t-border/20 bg-t-panel hover:bg-t-elevated text-t-text text-xs font-semibold inline-flex items-center justify-center cursor-pointer whitespace-nowrap transition-colors"
                          >
                            <span>Match Setup</span>
                          </button>
                        )}
                        {isAllAIGame && onDebugTakeOverPlayer && (
                          <button
                            type="button"
                            onClick={() => setShowTakeOverPicker(true)}
                            className="min-h-[32px] px-2 rounded-md border border-t-accent/50 bg-t-accent-surface hover:border-t-highlight text-t-highlight text-xs font-semibold inline-flex items-center justify-center cursor-pointer whitespace-nowrap transition-colors"
                          >
                            <span>Take Over Play</span>
                          </button>
                        )}
                        {isAiVsPlayerGame && onDebugSwapPlayer && (
                          <button
                            type="button"
                            onClick={() => {
                              if (aiSeatsInGame.length === 1) {
                                onDebugSwapPlayer(aiSeatsInGame[0].id);
                                onClose();
                              } else {
                                setShowSwapPlayerPicker(true);
                              }
                            }}
                            className="min-h-[32px] px-2 rounded-md border border-t-accent/50 bg-t-accent-surface hover:border-t-highlight text-t-highlight text-xs font-semibold inline-flex items-center justify-center cursor-pointer whitespace-nowrap transition-colors"
                          >
                            <span>Swap Player</span>
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </section>
            )}
          </div>
        </div>
      </div>

      {/* Colour Scheme Sub-Menu */}
      {showColorSchemeMenu && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/75 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Colour Scheme"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowColorSchemeMenu(false);
          }}
        >
          <div className="w-full max-w-sm flex flex-col rounded-xl bg-t-panel border border-t-border/25 text-t-text shadow-2xl overflow-hidden">
            <div className="flex items-center gap-2.5 px-4 py-3 border-b border-t-border/15 shrink-0">
              <button
                type="button"
                onClick={() => setShowColorSchemeMenu(false)}
                aria-label="Back from Colour Scheme"
                className="min-h-[34px] px-3 rounded-lg border border-t-border/20 text-xs font-medium text-t-text-muted hover:text-t-text hover:bg-t-text/10 cursor-pointer shrink-0"
              >
                Back
              </button>
              <span className="h-4 w-px bg-t-accent/40 shrink-0" aria-hidden="true" />
              <h2 className="font-display text-base sm:text-lg font-bold truncate">
                Colour Scheme
              </h2>
            </div>

            <fieldset className="p-3 sm:p-4 space-y-1.5 border-0 m-0">
              <legend className="sr-only">Colour Scheme</legend>
              {COLOR_SCHEME_OPTIONS.map((scheme) => {
                const active = settings.colorScheme === scheme.id;
                return (
                  <label
                    key={scheme.id}
                    className={`flex items-center gap-3 rounded-lg border px-3 py-2.5 cursor-pointer transition-colors ${
                      active
                        ? 'border-t-accent/70 bg-t-elevated text-t-text'
                        : 'border-t-border/18 bg-t-table text-t-text-muted hover:text-t-text hover:border-t-border/45'
                    }`}
                  >
                    <input
                      type="radio"
                      name="colour-scheme"
                      value={scheme.id}
                      checked={active}
                      onChange={() => onUpdateSettings({ colorScheme: scheme.id })}
                      className="peer sr-only"
                    />
                    <span
                      aria-hidden="true"
                      className={`w-4 h-4 rounded-full border-2 flex items-center justify-center shrink-0 transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-t-highlight ${
                        active ? 'border-t-accent' : 'border-t-text-faint'
                      }`}
                    >
                      {active && <span className="w-2 h-2 rounded-full bg-t-accent" />}
                    </span>
                    <span className="text-sm font-semibold">{scheme.label}</span>
                  </label>
                );
              })}
            </fieldset>
          </div>
        </div>
      )}

      {/* Debug Take Any Card Picker Modal */}
      {settings.debugUnlocked && showTakeCardPicker && inActiveMatch && onDebugTakeCard && (
        <div
          className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-black/80 p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Debug Take Any Card"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowTakeCardPicker(false);
          }}
        >
          <div className="w-full sm:max-w-2xl h-[82vh] flex flex-col rounded-t-2xl sm:rounded-xl bg-t-panel border border-t-accent text-t-text shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-t-border/15 shrink-0">
              <div>
                <h2 className="font-display text-lg font-bold text-t-highlight">
                  Debug: Take Any Card
                </h2>
                <p className="text-xs text-t-text-sub">
                  Moves any card into your hand (or spawns a copy if already in your hand).
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowTakeCardPicker(false)}
                aria-label="Close Take Any Card"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg hover:bg-t-text/10 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="px-5 py-3 border-b border-t-border/15 space-y-2 bg-t-table/65 shrink-0">
              <div className="relative">
                <Search className="w-4 h-4 text-t-text-faint absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={cardSearch}
                  onChange={(e) => setCardSearch(e.target.value)}
                  placeholder="Search card name, ID (e.g. B016), or location..."
                  className="w-full min-h-[38px] rounded-lg bg-t-table border border-t-border/25 pl-9 pr-3 text-xs sm:text-sm text-t-text placeholder:text-t-text-disabled"
                />
              </div>

              <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
                <button
                  type="button"
                  onClick={() => setCardAgeFilter('all')}
                  className={`min-h-[30px] px-2.5 rounded text-xs font-semibold border cursor-pointer shrink-0 ${
                    cardAgeFilter === 'all'
                      ? 'bg-t-accent text-t-on-accent border-t-accent'
                      : 'bg-t-table text-t-text-muted border-t-border/20'
                  }`}
                >
                  All
                </button>
                {ALL_AGES.map((age) => (
                  <button
                    key={age}
                    type="button"
                    onClick={() => setCardAgeFilter(age)}
                    className={`min-h-[30px] min-w-[30px] px-2 rounded text-xs font-mono-num font-semibold border cursor-pointer shrink-0 ${
                      cardAgeFilter === age
                        ? 'bg-t-accent text-t-on-accent border-t-accent'
                        : 'bg-t-table text-t-text-muted border-t-border/20'
                    }`}
                  >
                    {age}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-1.5">
              {filteredDebugCards.map(({ def, locationLabel }) => (
                <div
                  key={def.id}
                  className="flex items-center justify-between gap-3 rounded-lg border border-t-border/15 bg-t-table px-3 py-2"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-mono-num text-[11px] font-bold px-1.5 py-0.5 rounded bg-t-panel border border-t-border/20 text-t-highlight shrink-0">
                      [{def.age}]
                    </span>
                    <ColorShapeMark color={def.color} size={12} />
                    <div className="min-w-0">
                      <div className="text-xs sm:text-sm font-semibold text-t-text truncate">
                        {def.name}{' '}
                        <span className="font-mono-num text-[10px] text-t-text-faint">
                          {def.id}
                        </span>
                      </div>
                      <div className="text-[11px] text-t-text-faint truncate">{locationLabel}</div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onDebugTakeCard(def.id);
                      setShowTakeCardPicker(false);
                    }}
                    className="min-h-[34px] px-3 rounded-md bg-t-accent text-t-on-accent text-xs font-bold hover:bg-t-accent-hover cursor-pointer shrink-0"
                  >
                    Take
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Debug Take Over Play Seat Picker (AI vs AI) */}
      {settings.debugUnlocked &&
        showTakeOverPicker &&
        inActiveMatch &&
        currentState &&
        onDebugTakeOverPlayer && (
          <div
            className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 p-4"
            role="dialog"
            aria-modal="true"
            aria-label="Take Over Play"
            onClick={(e) => {
              if (e.target === e.currentTarget) setShowTakeOverPicker(false);
            }}
          >
            <div className="w-full max-w-sm rounded-xl bg-t-panel border border-t-accent text-t-text shadow-2xl overflow-hidden">
              <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-t-border/15">
                <div>
                  <h2 className="font-display text-base font-bold text-t-highlight">
                    Take Over Play
                  </h2>
                  <p className="text-xs text-t-text-sub">
                    Choose an AI seat to control as a human player.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowTakeOverPicker(false)}
                  aria-label="Close Take Over Play"
                  className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg hover:bg-t-text/10 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="p-3 space-y-2">
                {currentState.players.map((p, idx) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      setShowTakeOverPicker(false);
                      onDebugTakeOverPlayer(p.id);
                      onClose();
                    }}
                    className="w-full flex items-center justify-between gap-2 rounded-lg border border-t-border/20 bg-t-table px-3 py-2.5 text-left hover:border-t-highlight transition-colors cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-t-text truncate">
                        {p.name}
                      </div>
                      <div className="text-[11px] font-mono-num text-t-text-sub">
                        Seat {idx + 1}
                        {currentState.variant === '2v2' ? ` · Team ${p.teamId}` : ''} ·{' '}
                        {p.achievements.length} Ach
                      </div>
                    </div>
                    <span className="px-2.5 py-1 rounded bg-t-accent text-t-on-accent text-xs font-bold shrink-0">
                      Take Over
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

      {/* Debug Swap Player Picker (Multi-AI vs Human) */}
      {settings.debugUnlocked &&
        showSwapPlayerPicker &&
        inActiveMatch &&
        currentState &&
        onDebugSwapPlayer && (
          <div
            className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 p-4"
            role="dialog"
            aria-modal="true"
            aria-label="Swap Player"
            onClick={(e) => {
              if (e.target === e.currentTarget) setShowSwapPlayerPicker(false);
            }}
          >
            <div className="w-full max-w-sm rounded-xl bg-t-panel border border-t-accent text-t-text shadow-2xl overflow-hidden">
              <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-t-border/15">
                <div>
                  <h2 className="font-display text-base font-bold text-t-highlight">
                    Swap Player
                  </h2>
                  <p className="text-xs text-t-text-sub">
                    Swap your seat and name with an AI seat.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowSwapPlayerPicker(false)}
                  aria-label="Close Swap Player"
                  className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg hover:bg-t-text/10 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="p-3 space-y-2">
                {aiSeatsInGame.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      setShowSwapPlayerPicker(false);
                      onDebugSwapPlayer(p.id);
                      onClose();
                    }}
                    className="w-full flex items-center justify-between gap-2 rounded-lg border border-t-border/20 bg-t-table px-3 py-2.5 text-left hover:border-t-highlight transition-colors cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-t-text truncate">
                        {p.name}
                      </div>
                      <div className="text-[11px] font-mono-num text-t-text-sub">
                        {currentState.variant === '2v2' ? `Team ${p.teamId} · ` : ''}
                        {p.achievements.length} Ach
                      </div>
                    </div>
                    <span className="px-2.5 py-1 rounded bg-t-accent text-t-on-accent text-xs font-bold shrink-0">
                      Swap
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

      {/* Debug Mid-Game Match Setup Seat Editor */}
      {settings.debugUnlocked &&
        showMatchSetupModal &&
        inActiveMatch &&
        currentState &&
        onDebugUpdateMatchSeats && (
          <div
            className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 p-3 sm:p-4"
            role="dialog"
            aria-modal="true"
            aria-label="Debug Match Setup"
            onClick={(e) => {
              if (e.target === e.currentTarget) setShowMatchSetupModal(false);
            }}
          >
            <div className="w-full max-w-md max-h-[88vh] flex flex-col rounded-xl bg-t-panel border border-t-accent text-t-text shadow-2xl overflow-hidden">
              <div className="flex items-center justify-between gap-2 px-4 py-2.5 border-b border-t-border/15 shrink-0">
                <div>
                  <h2 className="font-display text-base font-bold text-t-highlight">
                    Match Setup
                  </h2>
                  <p className="text-[11px] text-t-text-sub">
                    Edit player names, controllers, and AI difficulties.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowMatchSetupModal(false)}
                  aria-label="Close Match Setup"
                  className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg hover:bg-t-text/10 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="flex-1 overflow-y-auto p-3 space-y-2">
                {seatsDraft.map((seat, idx) => {
                  const tdAvail = hasTrainedTDWeights(currentState.variant);
                  const teamTag =
                    currentState.variant === '2v2'
                      ? ` · Team ${currentState.players[idx]?.teamId ?? ''}`
                      : '';
                  return (
                    <div
                      key={seat.id}
                      className="rounded-lg border border-t-border/20 bg-t-table p-2 space-y-1.5"
                    >
                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] font-medium text-t-text-sub w-16 shrink-0 truncate">
                          Seat {idx + 1}
                          {teamTag}
                        </span>
                        <input
                          type="text"
                          maxLength={15}
                          value={seat.name}
                          onChange={(e) => {
                            const val = e.target.value;
                            setSeatsDraft((prev) =>
                              prev.map((s, i) => (i === idx ? { ...s, name: val } : s))
                            );
                          }}
                          className="flex-1 min-w-0 min-h-[30px] rounded-md bg-t-panel border border-t-border/25 px-2.5 text-xs text-t-text"
                        />
                        <div className="grid grid-cols-2 rounded-md bg-t-panel border border-t-border/20 p-0.5 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              setSeatsDraft((prev) =>
                                prev.map((s, i) => (i === idx ? { ...s, isAI: false } : s))
                              )
                            }
                            className={`min-h-[26px] px-2 rounded text-[11px] font-semibold cursor-pointer ${
                              !seat.isAI
                                ? 'bg-t-accent text-t-on-accent'
                                : 'text-t-text-sub hover:text-t-text'
                            }`}
                          >
                            Human
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setSeatsDraft((prev) =>
                                prev.map((s, i) => (i === idx ? { ...s, isAI: true } : s))
                              )
                            }
                            className={`min-h-[26px] px-2 rounded text-[11px] font-semibold cursor-pointer ${
                              seat.isAI
                                ? 'bg-t-accent text-t-on-accent'
                                : 'text-t-text-sub hover:text-t-text'
                            }`}
                          >
                            AI
                          </button>
                        </div>
                      </div>
                      <div className="grid grid-cols-3 gap-1 pt-1 border-t border-t-border/10">
                        {AI_DIFFICULTY_PROFILES.map((prof) => {
                          const disabled = !seat.isAI || (prof.isTD && !tdAvail);
                          const active = seat.isAI && seat.aiBackend === prof.id && !disabled;
                          return (
                            <button
                              key={prof.id}
                              type="button"
                              disabled={disabled}
                              onClick={() => {
                                if (!disabled) {
                                  setSeatsDraft((prev) =>
                                    prev.map((s, i) =>
                                      i === idx ? { ...s, aiBackend: prof.id } : s
                                    )
                                  );
                                }
                              }}
                              className={`min-h-[26px] px-1.5 rounded text-[11px] font-semibold border transition-colors whitespace-nowrap truncate ${
                                disabled
                                  ? 'bg-t-panel/40 border-t-border/10 text-t-text-disabled opacity-35 cursor-not-allowed'
                                  : active
                                  ? 'bg-t-text text-t-on-text-btn border-t-text cursor-pointer'
                                  : 'bg-t-panel text-t-text-muted border-t-border/20 hover:border-t-highlight/60 cursor-pointer'
                              }`}
                            >
                              {prof.shortLabel}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="px-4 py-2.5 border-t border-t-border/15 bg-t-table/70 flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowMatchSetupModal(false)}
                  className="flex-1 min-h-[36px] rounded-lg border border-t-border/25 text-xs font-semibold text-t-text-muted hover:bg-t-text/10 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onDebugUpdateMatchSeats(
                      seatsDraft.map((s, i) => ({
                        id: s.id,
                        name: s.name.trim() || currentState.players[i]?.name || `Player ${i + 1}`,
                        isAI: s.isAI,
                        aiBackend: s.aiBackend,
                      }))
                    );
                    setShowMatchSetupModal(false);
                    onClose();
                  }}
                  className="flex-1 min-h-[36px] rounded-lg bg-t-accent text-t-on-accent text-xs font-bold hover:bg-t-accent-hover cursor-pointer"
                >
                  Apply Setup
                </button>
              </div>
            </div>
          </div>
        )}
    </>
  );
};
