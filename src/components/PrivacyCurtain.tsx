import React, { useEffect, useState } from 'react';
import { Award, Eye, Search, TrendingUp } from 'lucide-react';
import type { GameVariant, MatchChronologyEvent, MatchTurnSnapshot } from '../engine/types';
import { useBackHandler } from '../contexts/BackNavigationContext';
import { FormattedIconText } from '../contexts/IconNamingContext';
import { EvalGraphView, ScoreGraphView, type MatchEvalCacheState } from './MatchGraphs';

export const PrivacyCurtain: React.FC<{
  playerName: string;
  phaseLabel: string;
  teamLabel?: string;
  detailLabel?: string;
  onReveal: () => void;
}> = ({ playerName, phaseLabel, teamLabel, detailLabel, onReveal }) => {
  // Block lower board layers from reacting to Back while hiding another player's hand.
  useBackHandler(true, () => {}, 45);

  return (
  <div
    className="fixed inset-0 z-[70] bg-t-table flex flex-col items-center justify-center p-6 text-center"
    role="dialog"
    aria-modal="true"
    aria-label={`Pass device to ${playerName}`}
  >
    <div className="max-w-sm w-full rounded-2xl bg-t-panel border border-t-border/25 p-6 shadow-2xl space-y-5">
      <div className="space-y-1.5">
        <div className="text-xs uppercase tracking-wider text-t-text-sub">{phaseLabel}</div>
        {teamLabel && (
          <div className="inline-flex items-center rounded-md border border-t-accent/40 bg-t-accent-surface px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-t-highlight">
            {teamLabel}
          </div>
        )}
      </div>
      <div className="space-y-2">
        <h2 className="font-display text-2xl font-bold text-t-text">
          Pass Device to {playerName}
        </h2>
        {detailLabel && (
          <p className="text-xs text-t-text-muted leading-relaxed">{detailLabel}</p>
        )}
      </div>
      <button
        type="button"
        onClick={onReveal}
        className="w-full min-h-[48px] rounded-xl bg-t-accent text-t-on-accent font-bold text-sm inline-flex items-center justify-center gap-2 hover:bg-t-accent-hover transition-colors cursor-pointer"
      >
        <Eye className="w-4 h-4" />
        <span>Reveal Hand &amp; Continue</span>
      </button>
    </div>
  </div>
  );
};

export type VictorySubView = 'summary' | 'recap' | 'score' | 'eval';

export const VictoryModal: React.FC<{
  summary: string;
  reason: string;
  totalTurns: number;
  variant: GameVariant;
  players: Array<{
    id: string;
    name: string;
    teamId?: string;
    score: number;
    achievements: number;
    highestTopAge: number;
    isWinner: boolean;
  }>;
  is2v2?: boolean;
  chronology: MatchChronologyEvent[];
  turnSnapshots?: MatchTurnSnapshot[];
  hasMatchHistory: boolean;
  hasTDWeights: boolean;
  evalCache: MatchEvalCacheState;
  onStartTrueEval: () => void;
  onRequestPerspectiveEval: () => void;
  onInspectBoard?: () => void;
  onExportChronicle?: () => void;
  onPlayAgain: () => void;
  onReturnTitle: () => void;
}> = ({
  summary,
  reason,
  totalTurns,
  variant,
  players,
  is2v2 = false,
  chronology,
  turnSnapshots,
  hasMatchHistory,
  hasTDWeights,
  evalCache,
  onStartTrueEval,
  onRequestPerspectiveEval,
  onInspectBoard,
  onExportChronicle,
  onPlayAgain,
  onReturnTitle,
}) => {
  const [activeView, setActiveView] = useState<VictorySubView>('summary');
  const isGraphView = activeView === 'score' || activeView === 'eval';

  useEffect(() => {
    if (activeView === 'eval' && evalCache.trueStatus === 'idle' && hasMatchHistory && hasTDWeights) {
      onStartTrueEval();
    }
  }, [activeView, evalCache.trueStatus, hasMatchHistory, hasTDWeights, onStartTrueEval]);

  useBackHandler(Boolean(onInspectBoard), () => onInspectBoard?.(), 20);
  useBackHandler(activeView === 'recap', () => setActiveView('summary'), 25);
  useBackHandler(isGraphView, () => setActiveView('recap'), 26);

  return (
    <div
      className={`fixed inset-0 z-50 flex items-center justify-center bg-black/75 ${
        isGraphView ? 'p-2 sm:p-4' : 'p-4'
      }`}
      role="dialog"
      aria-modal="true"
      aria-label="Match Results"
    >
      <div
        className={`${
          isGraphView ? 'max-w-4xl' : 'max-w-lg'
        } w-full max-h-[92vh] flex flex-col rounded-2xl bg-t-panel border border-t-accent/50 ${
          isGraphView ? 'p-3.5 sm:p-5 space-y-2.5' : 'p-4 sm:p-6 space-y-4'
        } text-t-text shadow-2xl overflow-hidden`}
      >
        <div className="shrink-0 flex items-start justify-between gap-3">
          <div className="flex-1 min-w-0">
            <div className="space-y-0.5 text-xs font-semibold uppercase tracking-wider">
              <div className="text-t-highlight">
                {activeView === 'score'
                  ? `Score Graph · ${totalTurns} Turns`
                  : activeView === 'eval'
                  ? `Win Evaluation · ${totalTurns} Turns`
                  : `Victory · ${reason.replace('_', ' ')}`}
              </div>
              {!isGraphView && (
                <div className="font-mono-num text-t-text-sub">{totalTurns} Turns</div>
              )}
            </div>
            {!isGraphView && (
              <h2 className="font-display text-2xl font-bold mt-1 text-balance">
                <FormattedIconText text={summary} />
              </h2>
            )}
          </div>
          {onInspectBoard && (
            <button
              type="button"
              onClick={onInspectBoard}
              aria-label="Inspect board state"
              title="Inspect board state"
              className="min-h-[34px] min-w-[34px] shrink-0 rounded-lg border border-t-border/25 bg-t-table text-t-text-muted hover:text-t-highlight hover:border-t-highlight flex items-center justify-center cursor-pointer"
            >
              <Search className="w-4 h-4" />
            </button>
          )}
        </div>

        {activeView === 'summary' ? (
          <div className="space-y-2.5 overflow-y-auto pr-0.5">
            {players.map((p) => (
              <div
                key={p.id}
                className={`rounded-lg px-3.5 py-2.5 border space-y-1 ${
                  p.isWinner
                    ? 'bg-t-accent-surface border-t-accent'
                    : 'bg-t-table border-t-border/15'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-sm">
                    {is2v2 && p.teamId ? `[Team ${p.teamId}] ` : ''}
                    {p.name} {p.isWinner && '· Winner'}
                  </span>
                  <span className="font-mono-num text-xs text-t-highlight font-semibold">
                    {p.achievements} Ach · {p.score} Pts
                  </span>
                </div>
                <div className="text-[11px] font-mono-num text-t-text-sub">
                  Highest Top Card Reached: Age {p.highestTopAge}
                </div>
              </div>
            ))}
          </div>
        ) : activeView === 'recap' ? (
          <div className="flex-1 min-h-0 overflow-y-auto space-y-2 pr-1">
            {chronology.length === 0 ? (
              <p className="text-xs text-t-text-faint py-6 text-center">
                No milestones or achievements were recorded in this match.
              </p>
            ) : (
              chronology.map((ev) => (
                <div
                  key={ev.id}
                  className="rounded-lg border border-t-border/15 bg-t-table px-3 py-2 space-y-1 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-t-highlight">
                      {ev.kind === 'achievement' ? (
                        <Award className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <TrendingUp className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span>
                        <FormattedIconText
                          text={
                            ev.label.startsWith(ev.playerName)
                              ? ev.label
                              : `${ev.playerName} · ${ev.label}`
                          }
                        />
                      </span>
                    </span>
                    <span className="font-mono-num text-[11px] text-t-text-sub shrink-0">
                      Turn {ev.turn}
                    </span>
                  </div>
                  {ev.kind === 'achievement' && (
                    <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] font-mono-num text-t-text-muted">
                      {players.map((p) => (
                        <span key={p.id}>
                          {p.name}: {ev.scoresByPlayer[p.id] ?? 0} pts ({ev.achievementsByPlayer[p.id] ?? 0} ach)
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        ) : activeView === 'score' ? (
          <ScoreGraphView
            variant={variant}
            players={players}
            is2v2={is2v2}
            turnSnapshots={turnSnapshots}
            chronology={chronology}
            totalTurns={totalTurns}
          />
        ) : (
          <EvalGraphView
            variant={variant}
            players={players}
            is2v2={is2v2}
            chronology={chronology}
            totalTurns={totalTurns}
            hasMatchHistory={hasMatchHistory}
            hasTDWeights={hasTDWeights}
            evalCache={evalCache}
            onRequestPerspectiveEval={onRequestPerspectiveEval}
          />
        )}

        {activeView === 'summary' ? (
          <div className="grid grid-cols-2 gap-2 pt-1 shrink-0">
            <button
              type="button"
              onClick={() => setActiveView('recap')}
              className="min-h-[42px] rounded-lg border border-t-border/25 bg-t-table text-xs sm:text-sm font-semibold text-t-text hover:border-t-highlight cursor-pointer"
            >
              Stats
            </button>
            <button
              type="button"
              onClick={onReturnTitle}
              className="min-h-[42px] rounded-lg border border-t-border/25 bg-t-table text-xs sm:text-sm font-semibold text-t-text hover:border-t-highlight cursor-pointer"
            >
              Title Screen
            </button>
            <button
              type="button"
              onClick={onExportChronicle}
              disabled={!onExportChronicle}
              className="min-h-[42px] rounded-lg border border-t-border/25 bg-t-table text-xs sm:text-sm font-semibold text-t-text hover:border-t-highlight cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              Export Chronicle
            </button>
            <button
              type="button"
              data-start="true"
              onClick={onPlayAgain}
              className="min-h-[42px] rounded-lg border border-t-border/25 bg-t-table text-xs sm:text-sm font-semibold text-t-text hover:border-t-highlight cursor-pointer"
            >
              Play Again
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2 pt-1 shrink-0">
            <button
              type="button"
              onClick={() => setActiveView('summary')}
              className="min-h-[40px] rounded-lg border border-t-border/25 bg-t-table text-xs sm:text-sm font-semibold text-t-text hover:border-t-highlight cursor-pointer"
            >
              Summary
            </button>
            <button
              type="button"
              onClick={onExportChronicle}
              disabled={!onExportChronicle}
              className="min-h-[40px] rounded-lg border border-t-border/25 bg-t-table text-xs sm:text-sm font-semibold text-t-text hover:border-t-highlight cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              Export Chronicle
            </button>
            <button
              type="button"
              onClick={() => setActiveView(activeView === 'score' ? 'recap' : 'score')}
              className="min-h-[40px] rounded-lg border border-t-border/25 bg-t-table text-xs sm:text-sm font-semibold text-t-text hover:border-t-highlight cursor-pointer"
            >
              {activeView === 'score' ? 'Stats' : 'Score'}
            </button>
            <button
              type="button"
              onClick={() => setActiveView(activeView === 'eval' ? 'recap' : 'eval')}
              className="min-h-[40px] rounded-lg border border-t-border/25 bg-t-table text-xs sm:text-sm font-semibold text-t-text hover:border-t-highlight cursor-pointer"
            >
              {activeView === 'eval' ? 'Stats' : 'Eval'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
