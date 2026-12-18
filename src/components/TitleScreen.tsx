import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  HelpCircle,
  Play,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { LATEST_VERSION } from '../data/changelog';
import { pickInitialBotNamesForSeats, pickRandomBotName } from '../engine/botNames';
import {
  AI_DIFFICULTY_PROFILES,
  getAIDifficultyProfile,
  hasTrainedTDWeights,
  type CanonicalAIBackend,
} from '../engine/tdWeights';
import { hasHumanOpponents, resolveUndoMode } from '../engine/undo';
import { loadLastMatchSetup, saveLastMatchSetup } from '../engine/storage';
import type {
  AIAssistanceMode,
  GameConfig,
  GameState,
  GameVariant,
  UndoMode,
} from '../engine/types';
import { useBackHandler } from '../contexts/BackNavigationContext';
import { useLongPress } from '../hooks/useLongPress';
import { usePwaInstall } from '../hooks/usePwaInstall';
import { PwaInstallHintText } from './PwaInstallHintText';

interface TitleScreenProps {
  autoSavedGame: GameState | null;
  weightsVersion?: number;
  onStartGame: (config: GameConfig) => void;
  onResumeAutoSave: () => void;
  onDeleteAutoSave: () => void;
  onOpenSettings: () => void;
  onToggleDebugUnlock: () => void;
  onOpenRules: () => void;
  onOpenUIGuide: () => void;
  onOpenCardBrowser: () => void;
  onOpenAbout: () => void;
}

const DEFAULT_HUMAN_NAMES = ['Player 1', 'Player 2', 'Player 3', 'Player 4'] as const;
const DEFAULT_AI_IS_AI: [boolean, boolean, boolean, boolean] = [false, true, true, true];
const DEFAULT_AI_BACKENDS: [
  CanonicalAIBackend,
  CanonicalAIBackend,
  CanonicalAIBackend,
  CanonicalAIBackend,
] = ['td_hard', 'td_hard', 'td_hard', 'td_hard'];

export const TitleScreen: React.FC<TitleScreenProps> = ({
  autoSavedGame,
  weightsVersion = 0,
  onStartGame,
  onResumeAutoSave,
  onDeleteAutoSave,
  onOpenSettings,
  onToggleDebugUnlock,
  onOpenRules,
  onOpenUIGuide,
  onOpenCardBrowser,
  onOpenAbout,
}) => {
  const settingsLongPressHandlers = useLongPress({
    durationMs: 5000,
    onLongPress: onToggleDebugUnlock,
    onClick: onOpenSettings,
  });
  const { isStandalone, installHint, triggerInstall, dismissHint } = usePwaInstall();
  const [showPlaySetup, setShowPlaySetup] = useState(false);
  const [showDifficultyInfo, setShowDifficultyInfo] = useState(false);

  useBackHandler(showPlaySetup, () => setShowPlaySetup(false), 10);
  const [variant, setVariant] = useState<GameVariant>('1v1');
  const [initialSetup] = useState(() => loadLastMatchSetup());
  const [undoMode, setUndoMode] = useState<UndoMode>(() => initialSetup?.undoMode ?? 'off');
  const [aiAssistanceEnabled, setAiAssistanceEnabled] = useState<boolean>(() =>
    Boolean(initialSetup?.aiAssistanceEnabled)
  );
  const [playerIsAI, setPlayerIsAI] = useState<[boolean, boolean, boolean, boolean]>(DEFAULT_AI_IS_AI);
  const [playerAIBackends, setPlayerAIBackends] = useState<
    [CanonicalAIBackend, CanonicalAIBackend, CanonicalAIBackend, CanonicalAIBackend]
  >(() => initialSetup?.playerAIBackends ?? DEFAULT_AI_BACKENDS);
  const [playerNames, setPlayerNames] = useState<[string, string, string, string]>(() => {
    const hasWeights = hasTrainedTDWeights('1v1');
    const baseBackends = initialSetup?.playerAIBackends ?? DEFAULT_AI_BACKENDS;
    const effective = baseBackends.map((b) =>
      !hasWeights && getAIDifficultyProfile(b).isTD ? 'heuristic' : b
    );
    return pickInitialBotNamesForSeats(effective, DEFAULT_AI_IS_AI, DEFAULT_HUMAN_NAMES);
  });
  const [manualNameSeats, setManualNameSeats] = useState<[boolean, boolean, boolean, boolean]>([
    false,
    false,
    false,
    false,
  ]);

  const tdWeightsAvailable = useMemo(
    () => hasTrainedTDWeights(variant),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [variant, weightsVersion]
  );

  const activeSeatCount = variant === '1v1' ? 2 : variant === '1v1v1' ? 3 : 4;

  const getEffectiveBackend = (b: CanonicalAIBackend): CanonicalAIBackend =>
    !tdWeightsAvailable && getAIDifficultyProfile(b).isTD ? 'heuristic' : b;

  const setSeatName = (idx: number, val: string) => {
    setPlayerNames((prev) => {
      const next: [string, string, string, string] = [...prev];
      next[idx] = val;
      return next;
    });
    setManualNameSeats((prev) => {
      const next: [boolean, boolean, boolean, boolean] = [...prev];
      next[idx] = val.trim().length > 0;
      return next;
    });
  };

  const setSeatIsAI = (idx: number, isAI: boolean) => {
    setPlayerIsAI((prev) => {
      const next: [boolean, boolean, boolean, boolean] = [...prev];
      next[idx] = isAI;
      return next;
    });
    if (!manualNameSeats[idx] || playerNames[idx].trim() === '') {
      const effectiveBackend = getEffectiveBackend(playerAIBackends[idx]);
      setPlayerNames((prev) => {
        const next: [string, string, string, string] = [...prev];
        const otherNames = prev.filter((_, i) => i !== idx);
        next[idx] = isAI
          ? pickRandomBotName(effectiveBackend, otherNames)
          : DEFAULT_HUMAN_NAMES[idx];
        return next;
      });
    }
  };

  const setSeatAIBackend = (idx: number, backend: CanonicalAIBackend) => {
    setPlayerAIBackends((prev) => {
      const next: [
        CanonicalAIBackend,
        CanonicalAIBackend,
        CanonicalAIBackend,
        CanonicalAIBackend,
      ] = [...prev];
      next[idx] = backend;
      return next;
    });
    if (playerIsAI[idx] && (!manualNameSeats[idx] || playerNames[idx].trim() === '')) {
      const effectiveBackend = getEffectiveBackend(backend);
      setPlayerNames((prev) => {
        const next: [string, string, string, string] = [...prev];
        const otherNames = prev.filter((_, i) => i !== idx);
        next[idx] = pickRandomBotName(effectiveBackend, otherNames);
        return next;
      });
    }
  };

  const launch = () => {
    const aiFlags = playerIsAI.slice(0, activeSeatCount);
    const backends = playerAIBackends
      .slice(0, activeSeatCount)
      .map((b) => getEffectiveBackend(b));
    const usedNames: string[] = [];
    const names = playerNames.slice(0, activeSeatCount).map((raw, idx) => {
      const trimmed = raw.trim().slice(0, 15);
      if (!aiFlags[idx]) {
        const resolved = trimmed || DEFAULT_HUMAN_NAMES[idx];
        usedNames.push(resolved);
        return resolved;
      }
      const isDuplicateAuto =
        !manualNameSeats[idx] &&
        usedNames.some((u) => u.toLowerCase() === trimmed.toLowerCase());
      const resolved =
        trimmed && !isDuplicateAuto
          ? trimmed
          : pickRandomBotName(backends[idx], usedNames);
      usedNames.push(resolved);
      return resolved;
    });
    const humanCount = aiFlags.filter((x) => !x).length;
    const allAI = humanCount === 0;
    const resolvedUndo = resolveUndoMode(undoMode, variant, aiFlags);
    const resolvedAiAssistance: AIAssistanceMode =
      !aiAssistanceEnabled || !tdWeightsAvailable ? 'off' : allAI ? 'full' : 'on';
    saveLastMatchSetup({
      undoMode: resolvedUndo,
      aiAssistanceEnabled,
      playerAIBackends,
    });
    onStartGame({
      variant,
      controlMode: humanCount > 1 ? 'pass_and_play' : 'vs_ai',
      undoMode: resolvedUndo,
      aiAssistanceMode: resolvedAiAssistance,
      playerNames: names,
      playerIsAI: aiFlags,
      playerAIBackends: backends,
    });
  };

  const activeSeatAiFlags = playerIsAI.slice(0, activeSeatCount);
  const allActiveSeatsAI = activeSeatAiFlags.every(Boolean);
  const humanOpponentsPresent = hasHumanOpponents(variant, activeSeatAiFlags);
  const effectiveUndoMode = resolveUndoMode(undoMode, variant, activeSeatAiFlags);

  useEffect(() => {
    if (humanOpponentsPresent && undoMode === 'full') {
      setUndoMode('fair');
    }
  }, [humanOpponentsPresent, undoMode]);

  const getSeatLabel = (idx: number) => {
    if (variant !== '2v2') {
      return `Seat ${idx + 1}`;
    }
    if (idx === 0) return 'Seat 1 · Team A';
    if (idx === 1) return 'Seat 2 · Team B';
    if (idx === 2) return 'Seat 3 · Team A';
    return 'Seat 4 · Team B';
  };

  return (
    <main
      className={`min-h-screen bg-archival-table flex flex-col items-center ${
        showPlaySetup
          ? 'justify-start p-0 sm:px-4 sm:pt-4 sm:pb-8'
          : 'justify-center px-4 py-8 sm:px-8'
      }`}
    >
      <div className={`w-full ${showPlaySetup ? 'sm:max-w-md' : 'max-w-md space-y-6'}`}>
        {!showPlaySetup && (
          <div className="text-center">
            <h1 className="font-display text-4xl sm:text-5xl font-bold tracking-tight text-t-text">
              Innovation
              <br />
              4th Edition
            </h1>
            <p className="mt-1.5 text-sm sm:text-base text-t-text-sub">
              A fan-made digital adaptation
            </p>
          </div>
        )}

        {!showPlaySetup ? (
          <>
          <section className="relative rounded-2xl bg-t-panel border border-t-border/20 p-6 shadow-2xl">
            <div className="space-y-3">
              <button
              type="button"
              onClick={() => setShowPlaySetup(true)}
              className="w-full min-h-[52px] rounded-xl bg-t-accent text-t-on-accent font-bold text-base flex items-center justify-center hover:bg-t-accent-hover transition-colors shadow-lg cursor-pointer"
            >
              <span>Play</span>
            </button>

            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <button
                type="button"
                onClick={onOpenRules}
                className="min-h-[46px] rounded-xl border border-t-border/25 bg-t-table px-3 text-sm font-semibold text-t-text hover:border-t-highlight inline-flex items-center justify-center cursor-pointer"
              >
                <span>Rules</span>
              </button>

              <button
                type="button"
                onClick={onOpenUIGuide}
                className="min-h-[46px] rounded-xl border border-t-border/25 bg-t-table px-3 text-sm font-semibold text-t-text hover:border-t-highlight inline-flex items-center justify-center cursor-pointer"
              >
                <span>UI Guide</span>
              </button>

              <button
                type="button"
                onClick={onOpenCardBrowser}
                className="min-h-[46px] rounded-xl border border-t-border/25 bg-t-table px-3 text-sm font-semibold text-t-text hover:border-t-highlight inline-flex items-center justify-center cursor-pointer"
              >
                <span>Cards</span>
              </button>

              <button
                type="button"
                {...settingsLongPressHandlers}
                className="min-h-[46px] rounded-xl border border-t-border/25 bg-t-table px-3 text-sm font-semibold text-t-text hover:border-t-highlight inline-flex items-center justify-center cursor-pointer select-none"
              >
                <span>Settings</span>
              </button>

              <button
                type="button"
                onClick={onOpenAbout}
                className="min-h-[46px] rounded-xl border border-t-border/25 bg-t-table px-3 text-sm font-semibold text-t-text hover:border-t-highlight inline-flex items-center justify-center cursor-pointer"
              >
                <span>About</span>
              </button>

              <button
                type="button"
                disabled={isStandalone}
                onClick={() => {
                  void triggerInstall();
                }}
                className={`min-h-[46px] rounded-xl border px-3 text-sm font-semibold inline-flex items-center justify-center ${
                  isStandalone
                    ? 'border-t-border/15 bg-t-table/60 text-t-text-faint cursor-default'
                    : 'border-t-border/25 bg-t-table text-t-text hover:border-t-highlight cursor-pointer'
                }`}
              >
                <span>{isStandalone ? 'Installed' : 'Install App'}</span>
              </button>
            </div>
            </div>
            <span className="pointer-events-none select-none absolute bottom-1.5 right-4 text-xs leading-none text-t-text-faint font-mono-num">
              {LATEST_VERSION}
            </span>
          </section>
          <footer className="relative text-center text-xs text-t-text-faint">
            <span className={installHint ? 'invisible' : undefined} aria-hidden={Boolean(installHint)}>
              Innovation is a trademark of Asmadi Games.
            </span>
            {installHint && (
              <div className="absolute inset-x-0 top-0 flex justify-center">
                <div className="w-full rounded-xl border border-t-border/20 bg-t-panel px-3 py-2 text-xs text-t-text-soft flex items-start justify-between gap-2 text-left shadow-lg">
                  <span className="leading-snug">
                    <PwaInstallHintText hint={installHint} />
                  </span>
                  <button
                    type="button"
                    onClick={dismissHint}
                    className="text-[11px] text-t-highlight underline shrink-0 cursor-pointer"
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            )}
          </footer>
          </>
        ) : (
          <section className="min-h-screen sm:min-h-0 rounded-none sm:rounded-xl bg-t-panel border border-t-border/20 px-safe pt-safe pb-3 sm:p-3.5 shadow-2xl space-y-2.5">
            <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-t-border/15">
              <div className="flex items-center gap-2.5 min-w-0">
                <button
                  type="button"
                  onClick={() => setShowPlaySetup(false)}
                  className="inline-flex items-center gap-1.5 min-h-[36px] px-2.5 rounded-lg border border-t-border/20 text-xs font-medium text-t-text-muted hover:text-t-text hover:bg-t-text/10 cursor-pointer shrink-0"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back</span>
                </button>
                <span className="h-4 w-px bg-t-accent/40 shrink-0" aria-hidden="true" />
                <h2 className="font-display text-base sm:text-lg font-bold text-t-text truncate">
                  Match Setup
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setShowDifficultyInfo((v) => !v)}
                aria-label="AI Difficulty Guide"
                aria-expanded={showDifficultyInfo}
                title="AI Difficulty Details"
                className={`min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg border transition-colors cursor-pointer shrink-0 ${
                  showDifficultyInfo
                    ? 'border-t-highlight bg-t-accent-surface text-t-highlight'
                    : 'border-t-border/20 text-t-text-muted hover:text-t-text hover:bg-t-text/10'
                }`}
              >
                <HelpCircle className="w-4 h-4" />
              </button>
            </div>

            {showDifficultyInfo && (
              <div className="rounded-lg border border-t-accent/45 bg-t-table p-3 text-xs space-y-1.5">
                <div className="font-semibold text-t-highlight">AI Difficulty Details</div>
                <p className="leading-snug text-t-text-sub">
                  All AIs play with zero hidden information. TD tiers share the same v5 TD(λ)
                  neural network and scale in search depth and non-achievement determinism (1v1 Elo
                  anchored at Old Hard TD = 1,500; see About → AI for 3p FFA &amp; 2v2):
                </p>
                {AI_DIFFICULTY_PROFILES.map((prof) => (
                  <div key={prof.id} className="leading-snug text-t-text-muted">
                    <strong className="text-t-text">{prof.label}:</strong> {prof.description}
                  </div>
                ))}
              </div>
            )}

            {autoSavedGame && autoSavedGame.phase !== 'gameover' && (
              <div className="rounded-lg bg-t-table border border-t-accent/50 p-2.5 space-y-1.5">
                <div className="text-xs text-t-text-soft">
                  {autoSavedGame.variant} · Turn {autoSavedGame.turnNumber} ·{' '}
                  {autoSavedGame.players.map((p) => p.name).join(' vs ')}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={onResumeAutoSave}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 min-h-[36px] px-3 py-1.5 rounded-lg bg-t-text text-t-on-text-btn text-sm font-semibold hover:bg-t-text-soft cursor-pointer whitespace-nowrap"
                  >
                    <RotateCcw className="w-4 h-4" />
                    <span>Resume Match</span>
                  </button>
                  <button
                    type="button"
                    onClick={onDeleteAutoSave}
                    aria-label="Delete saved match"
                    className="inline-flex items-center justify-center min-h-[36px] px-2.5 py-1.5 rounded-lg border border-t-border/25 text-xs font-medium text-t-text-soft hover:bg-[#8E2920]/40 hover:border-[#E26D5C] cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )}

            <div className="space-y-1">
              <div className="grid grid-cols-3 gap-1.5">
                <button
                  type="button"
                  onClick={() => setVariant('1v1')}
                  aria-pressed={variant === '1v1'}
                  className={`min-h-[36px] rounded-lg border text-sm font-semibold transition-colors cursor-pointer ${
                    variant === '1v1'
                      ? 'bg-t-text text-t-on-text-btn border-t-text'
                      : 'bg-t-table text-t-text-muted border-t-border/20 hover:border-t-border/50'
                  }`}
                >
                  1 v 1
                </button>
                <button
                  type="button"
                  onClick={() => setVariant('1v1v1')}
                  aria-pressed={variant === '1v1v1'}
                  className={`min-h-[36px] rounded-lg border text-sm font-semibold transition-colors cursor-pointer ${
                    variant === '1v1v1'
                      ? 'bg-t-text text-t-on-text-btn border-t-text'
                      : 'bg-t-table text-t-text-muted border-t-border/20 hover:border-t-border/50'
                  }`}
                >
                  3p FFA
                </button>
                <button
                  type="button"
                  onClick={() => setVariant('2v2')}
                  aria-pressed={variant === '2v2'}
                  className={`min-h-[36px] rounded-lg border text-sm font-semibold transition-colors cursor-pointer ${
                    variant === '2v2'
                      ? 'bg-t-text text-t-on-text-btn border-t-text'
                      : 'bg-t-table text-t-text-muted border-t-border/20 hover:border-t-border/50'
                  }`}
                >
                  2 v 2
                </button>
              </div>
              <div className="flex items-center justify-center text-[11px] font-mono-num text-t-highlight">
                {variant === '1v1'
                  ? '6 achievements required to win'
                  : variant === '1v1v1'
                  ? '5 achievements required to win'
                  : '6 combined team achievements required to win'}
              </div>
              {!tdWeightsAvailable && (
                <div className="text-[11px] text-center text-t-text-faint">
                  TD weights not detected for {variant === '1v1v1' ? '3p FFA' : variant} — TD AI
                  tiers are greyed out.
                </div>
              )}
            </div>

            <button
              type="button"
              data-start="true"
              onClick={launch}
              className="w-full min-h-[40px] rounded-lg bg-t-accent text-t-on-accent font-bold text-sm flex items-center justify-center gap-2 hover:bg-t-accent-hover transition-colors shadow-lg cursor-pointer"
            >
              <Play className="w-4 h-4 fill-current" />
              <span>Start Match</span>
            </button>

            <div className="rounded-lg border border-t-border/15 bg-t-table/70 divide-y divide-t-border/12">
              <div className="px-2.5 py-1.5 flex items-center justify-between gap-2">
                <div className="text-xs font-semibold text-t-text">Undo</div>
                <div
                  className="inline-grid grid-cols-3 rounded-md bg-t-table border border-t-border/20 p-0.5 shrink-0"
                  role="group"
                  aria-label="Undo mode"
                >
                  {(
                    [
                      { id: 'off', label: 'Off' },
                      { id: 'fair', label: 'Fair' },
                      { id: 'full', label: 'Full' },
                    ] as const
                  ).map((opt) => {
                    const disabled = opt.id === 'full' && humanOpponentsPresent;
                    const active = effectiveUndoMode === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={disabled}
                        onClick={() => setUndoMode(opt.id)}
                        aria-pressed={active}
                        title={
                          disabled
                            ? 'Full undo is unavailable in matches with human opponents'
                            : undefined
                        }
                        className={`min-h-[26px] px-2.5 rounded text-xs font-semibold transition-colors ${
                          disabled
                            ? 'opacity-35 cursor-not-allowed text-t-text-faint'
                            : active
                            ? 'bg-t-accent text-t-on-accent cursor-pointer'
                            : 'text-t-text-sub hover:text-t-text cursor-pointer'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="px-2.5 py-1.5 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-t-text">AI Engine Assistance</div>
                  {!tdWeightsAvailable ? (
                    <div className="text-[10.5px] text-t-text-faint leading-tight">
                      Requires TD weights for this mode
                    </div>
                  ) : allActiveSeatsAI && aiAssistanceEnabled ? (
                    <div className="text-[10.5px] text-t-highlight leading-tight">
                      Defaults to Full (Main AI + True win %)
                    </div>
                  ) : null}
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={aiAssistanceEnabled && tdWeightsAvailable}
                  aria-label="AI Engine Assistance"
                  disabled={!tdWeightsAvailable}
                  onClick={() => setAiAssistanceEnabled((v) => !v)}
                  className={`shrink-0 inline-flex items-center w-10 h-5 rounded-full p-0.5 transition-colors ${
                    !tdWeightsAvailable
                      ? 'opacity-40 cursor-not-allowed bg-t-elevated'
                      : aiAssistanceEnabled
                      ? 'bg-t-accent cursor-pointer'
                      : 'bg-t-elevated cursor-pointer'
                  }`}
                >
                  <span
                    className={`w-4 h-4 rounded-full bg-t-text shadow transition-transform ${
                      aiAssistanceEnabled && tdWeightsAvailable ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              {Array.from({ length: activeSeatCount }, (_, idx) => {
                const isAI = playerIsAI[idx];
                const isTeamA = variant === '2v2' && idx % 2 === 0;
                const isTeamB = variant === '2v2' && idx % 2 === 1;
                const effectiveBackend = getEffectiveBackend(playerAIBackends[idx]);
                return (
                  <div
                    key={idx}
                    className={`rounded-lg border p-2 space-y-1.5 ${
                      isTeamA
                        ? 'bg-t-team-a-bg/90 border-t-team-a-border/45'
                        : isTeamB
                        ? 'bg-t-team-b-bg/90 border-t-team-b-border/45'
                        : 'bg-t-table/65 border-t-border/15'
                    }`}
                  >
                    <div className="flex items-center gap-1.5">
                      <label
                        htmlFor={`p${idx + 1}-name`}
                        className="text-[11px] font-medium text-t-text-sub w-16 shrink-0 truncate"
                      >
                        {getSeatLabel(idx)}
                      </label>
                      <input
                        id={`p${idx + 1}-name`}
                        type="text"
                        maxLength={15}
                        value={playerNames[idx]}
                        onChange={(e) => setSeatName(idx, e.target.value)}
                        className="flex-1 min-w-0 min-h-[30px] rounded-md bg-t-table border border-t-border/25 px-2.5 text-xs sm:text-sm text-t-text"
                      />
                      <div
                        className="grid grid-cols-2 rounded-md bg-t-table border border-t-border/20 p-0.5 shrink-0"
                        role="group"
                        aria-label={`${getSeatLabel(idx)} controller`}
                      >
                        <button
                          type="button"
                          onClick={() => setSeatIsAI(idx, false)}
                          aria-pressed={!isAI}
                          className={`min-h-[26px] px-2 rounded text-[11px] font-semibold transition-colors cursor-pointer ${
                            !isAI
                              ? 'bg-t-accent text-t-on-accent'
                              : 'text-t-text-sub hover:text-t-text'
                          }`}
                        >
                          Human
                        </button>
                        <button
                          type="button"
                          onClick={() => setSeatIsAI(idx, true)}
                          aria-pressed={isAI}
                          className={`min-h-[26px] px-2 rounded text-[11px] font-semibold transition-colors cursor-pointer ${
                            isAI
                              ? 'bg-t-accent text-t-on-accent'
                              : 'text-t-text-sub hover:text-t-text'
                          }`}
                        >
                          AI
                        </button>
                      </div>
                    </div>

                    {/* All 6 AI options permanently shown below; greyed out if Human or missing TD weights */}
                    <div
                      className="grid grid-cols-3 gap-1 pt-1 border-t border-t-border/10"
                      role="group"
                      aria-label={`${getSeatLabel(idx)} AI Difficulty`}
                    >
                      {AI_DIFFICULTY_PROFILES.map((prof) => {
                        const disabled = !isAI || (prof.isTD && !tdWeightsAvailable);
                        const active = isAI && effectiveBackend === prof.id && !disabled;
                        return (
                          <button
                            key={prof.id}
                            type="button"
                            disabled={disabled}
                            onClick={() => {
                              if (!disabled) setSeatAIBackend(idx, prof.id);
                            }}
                            aria-pressed={active}
                            className={`min-h-[28px] px-1.5 rounded text-[11px] font-semibold border transition-colors whitespace-nowrap truncate ${
                              disabled
                                ? 'bg-t-table/50 border-t-border/10 text-t-text-disabled opacity-35 cursor-not-allowed'
                                : active
                                ? 'bg-t-text text-t-on-text-btn border-t-text cursor-pointer'
                                : 'bg-t-table text-t-text-muted border-t-border/20 hover:border-t-highlight/60 cursor-pointer'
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
          </section>
        )}
      </div>
    </main>
  );
};
