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
import { COLOR_SCHEME_OPTIONS, getColorSchemeOption } from '../engine/themes';
import type { Age, GameState } from '../engine/types';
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
    className={`w-full min-h-[72px] flex items-center justify-between gap-3 rounded-lg border border-t-border/18 bg-t-table px-3 py-2.5 text-left transition-colors ${
      disabled
        ? 'opacity-55 cursor-not-allowed'
        : 'hover:border-t-highlight/60 cursor-pointer'
    }`}
  >
    <div className="min-w-0">
      <div className="text-[13px] sm:text-sm font-semibold text-t-text leading-snug">{label}</div>
      {description && (
        <div className="text-[11px] text-t-text-faint leading-tight">{description}</div>
      )}
    </div>
    <span
      className={`shrink-0 inline-flex items-center w-11 h-6 rounded-full p-0.5 transition-colors ${
        checked && !disabled ? 'bg-t-accent' : 'bg-t-elevated'
      }`}
    >
      <span
        className={`w-5 h-5 rounded-full bg-t-text shadow transition-transform ${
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
  <div className="min-h-[112px] sm:min-h-[72px] rounded-lg border border-t-border/18 bg-t-table px-3 py-3 sm:py-2.5 flex flex-col justify-center sm:flex-row sm:items-center sm:justify-between gap-2.5 sm:gap-4">
    <div className="min-w-0">
      <div className="text-[13px] sm:text-sm font-semibold text-t-text leading-snug">{label}</div>
      {description && (
        <div className="text-[11px] text-t-text-faint leading-tight">{description}</div>
      )}
    </div>
    <div
      className={`grid gap-1.5 sm:shrink-0 ${wideButtons ? 'sm:w-[348px]' : 'sm:w-[276px]'}`}
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
    >
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          onClick={() => onChange(opt.value)}
          className={`min-h-[38px] sm:min-h-[36px] ${
            wideButtons
              ? 'px-1.5 text-[11px] sm:text-xs whitespace-normal sm:whitespace-nowrap leading-tight text-center'
              : 'px-2.5 text-xs whitespace-nowrap'
          } rounded-md font-semibold border transition-colors cursor-pointer ${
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
  onClose,
}) => {
  const [showColorSchemeMenu, setShowColorSchemeMenu] = useState(false);
  const [showTakeCardPicker, setShowTakeCardPicker] = useState(false);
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
    }
  }, [open]);

  useEffect(() => {
    if (!settings.debugUnlocked && showTakeCardPicker) {
      setShowTakeCardPicker(false);
    }
  }, [settings.debugUnlocked, showTakeCardPicker]);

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
  const activeScheme = getColorSchemeOption(settings.colorScheme);

  useBackHandler(open, onClose, 50);
  useBackHandler(open && showColorSchemeMenu, () => setShowColorSchemeMenu(false), 60);
  useBackHandler(
    open && settings.debugUnlocked && showTakeCardPicker && inActiveMatch && Boolean(onDebugTakeCard),
    () => setShowTakeCardPicker(false),
    60
  );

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
        <div className="w-full sm:max-w-4xl h-[100dvh] max-h-[100dvh] sm:h-auto sm:max-h-[88vh] flex flex-col rounded-none sm:rounded-xl bg-t-panel border border-t-border/25 text-t-text shadow-2xl overflow-hidden">
          <div className="flex items-center justify-between gap-2 px-safe pt-safe pb-2.5 sm:px-5 sm:py-3 border-b border-t-border/15 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={onClose}
                aria-label="Back from Settings"
                className="inline-flex items-center gap-1.5 min-h-[34px] px-2.5 rounded-lg border border-t-border/20 text-xs font-medium text-t-text-muted hover:text-t-text hover:bg-t-text/10 cursor-pointer shrink-0"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back</span>
              </button>
              <span className="h-4 w-px bg-t-accent/40 shrink-0" aria-hidden="true" />
              <h2 className="font-display text-base sm:text-xl font-bold truncate">Settings</h2>
            </div>
            {canUseFullscreen && (
              <button
                type="button"
                onClick={handleToggleFullscreen}
                aria-pressed={isFullscreen}
                aria-label={isFullscreen ? 'Exit Full Screen' : 'Enter Full Screen'}
                title={isFullscreen ? 'Exit Full Screen' : 'Full Screen'}
                className="inline-flex items-center justify-center gap-1 min-h-[34px] w-[68px] px-2.5 rounded-lg border border-t-border/20 text-xs font-medium text-t-text-muted hover:text-t-text hover:bg-t-text/10 cursor-pointer shrink-0 transition-colors"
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

          <div className="flex-1 overflow-y-auto p-3 sm:p-4 space-y-2.5">
            {currentState && (
              /* Mid-game Settings: Save & Exit to Menu */
              <section className="space-y-1.5">
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onSaveAndExitToMenu?.();
                  }}
                  className="w-full min-h-[40px] rounded-lg border border-t-border/20 px-3.5 py-1.5 text-sm font-medium text-t-text-muted hover:text-t-text hover:bg-t-text/10 inline-flex items-center justify-center cursor-pointer transition-colors"
                >
                  <span>Exit to Menu and Save Game</span>
                </button>
              </section>
            )}

            {/* Gameplay Settings */}
            <section className="space-y-1.5">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-t-highlight">
                Gameplay
              </h3>

              <ToggleRow
                label="Automatically End Turn in AI games"
                description={
                  isMultiHumanGame
                    ? 'Off in multi-human games (your preference is saved for solo AI games).'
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
                description="Recap pop-ups shown after human opponents act in face-to-face games."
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
                description="Informational-only popups during your turn (card action notices). Vertical shows them only in vertical layout."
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
            </section>

            {/* Display & Accessibility */}
            <section className="space-y-1.5">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-t-highlight">
                Display &amp; Layout
              </h3>

              <button
                type="button"
                onClick={() => setShowColorSchemeMenu(true)}
                className="w-full min-h-[72px] flex items-center justify-between gap-3 rounded-lg border border-t-border/18 bg-t-table px-3 py-2.5 text-left hover:border-t-highlight/60 cursor-pointer transition-colors"
              >
                <span className="text-[13px] sm:text-sm font-semibold text-t-text leading-snug">
                  Colour Scheme
                </span>
                <span className="w-[120px] sm:w-[140px] h-[34px] px-3 rounded-md border border-t-border/20 bg-t-panel text-xs sm:text-[13px] font-semibold text-t-text-muted inline-flex items-center justify-center whitespace-nowrap shrink-0">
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
                description="Shows color shape emblems and text labels on board stacks and hand cards."
                checked={settings.colorBlindMode}
                onChange={(next) => onUpdateSettings({ colorBlindMode: next })}
              />

              <SegmentedRow<IconNamesMode>
                label="Icon names on cards"
                description="Show in-game Icons, Descriptors (Crown, Leaf, Lightbulb, Tower, Factory, Clock, Persona), or Official names (Prosperity, Health, Concept, Authority, Industry, Efficiency, Persona)."
                value={settings.iconNamesMode}
                options={[
                  { value: 'icons', label: 'Icons' },
                  { value: 'descriptors', label: 'Descriptors' },
                  { value: 'official', label: 'Official' },
                ]}
                onChange={(next) => onUpdateSettings({ iconNamesMode: next })}
              />

              <SegmentedRow<ChronicleDirection>
                label="Chronical Direction"
                value={settings.chronicleDirection}
                wideButtons
                options={[
                  { value: 'chronological', label: 'Down' },
                  { value: 'reverse', label: 'Up' },
                  { value: 'turns_up_actions_down', label: 'Inverse' },
                ]}
                onChange={(next) => onUpdateSettings({ chronicleDirection: next })}
              />
            </section>

            {/* Main Menu Settings: Saves & Offline HTML (second from bottom, ahead of Debug Tools) */}
            {!currentState && (
              <section className="space-y-1.5 pt-1.5 border-t border-t-border/15">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-t-highlight">
                  Saves &amp; Offline HTML
                </h3>
                <div className={`grid grid-cols-1 ${canInstall ? 'sm:grid-cols-3' : 'sm:grid-cols-2'} gap-2`}>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenSaves();
                    }}
                    className="min-h-[40px] rounded-lg border border-t-border/25 bg-t-table px-3 py-1.5 text-sm font-semibold text-t-text hover:border-t-highlight inline-flex items-center justify-center gap-2 cursor-pointer"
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
                      className="min-h-[40px] rounded-lg border border-t-border/25 bg-t-table px-3 py-1.5 text-sm font-semibold text-t-text hover:border-t-highlight inline-flex items-center justify-center gap-2 cursor-pointer"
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
                  <p className="text-[11px] text-t-text-soft bg-t-table border border-t-border/20 rounded-lg px-3 py-2">
                    <PwaInstallHintText hint={installHint} />
                  </p>
                )}
              </section>
            )}

            {/* Debug Tools (unlocked via 5-second hold on Settings button) */}
            {settings.debugUnlocked && (
              <section className="space-y-1.5 pt-1.5 border-t border-t-border/15">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-t-text-sub">
                  Debug Tools
                </h3>

                <ToggleRow
                  label="Reveal Hidden Information"
                  description="Show Hidden Hands and Score Piles"
                  checked={settings.debugRevealHidden}
                  onChange={(next) => onUpdateSettings({ debugRevealHidden: next })}
                />

                <ToggleRow
                  label="Show full Chronicle"
                  description="Show full chronicle including hidden information"
                  checked={settings.debugShowFullChronicle}
                  onChange={(next) => onUpdateSettings({ debugShowFullChronicle: next })}
                />

                <ToggleRow
                  label="Show AI Decision Making"
                  description="Show AI tab on chronicle showing heuristic candidate move scores"
                  checked={settings.debugShowAiDecisions}
                  onChange={(next) => onUpdateSettings({ debugShowAiDecisions: next })}
                />

                {inActiveMatch && onDebugEndGame && onDebugTakeCard && (
                  <div className="min-h-[112px] sm:min-h-[72px] rounded-lg border border-t-border/18 bg-t-table px-3 py-3 sm:py-2.5 flex flex-col justify-center sm:flex-row sm:items-center sm:justify-between gap-2.5 sm:gap-4">
                    <div className="text-[13px] sm:text-sm font-semibold text-t-text">
                      Match Overrides
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 sm:shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          onDebugEndGame('win');
                          onClose();
                        }}
                        className="min-h-[38px] sm:min-h-[36px] px-3 rounded-md bg-[#235B34] hover:bg-[#2c6f41] text-[#F5EFE2] text-xs font-semibold inline-flex items-center justify-center cursor-pointer whitespace-nowrap"
                      >
                        <span>Debug Win</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onDebugEndGame('lose');
                          onClose();
                        }}
                        className="min-h-[38px] sm:min-h-[36px] px-3 rounded-md bg-[#8E2920] hover:bg-[#a63329] text-[#F5EFE2] text-xs font-semibold inline-flex items-center justify-center cursor-pointer whitespace-nowrap"
                      >
                        <span>Debug Lose</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowTakeCardPicker(true)}
                        className="min-h-[38px] sm:min-h-[36px] px-3 rounded-md border border-t-border/20 bg-t-panel hover:bg-t-elevated text-t-text text-xs font-semibold inline-flex items-center justify-center cursor-pointer whitespace-nowrap transition-colors"
                      >
                        <span>Take Any Card</span>
                      </button>
                    </div>
                  </div>
                )}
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
    </>
  );
};
