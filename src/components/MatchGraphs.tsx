import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Eye, FileDown } from 'lucide-react';
import type { MatchEvalPoint } from '../engine/tdEval';
import type { GameVariant, MatchChronologyEvent, MatchTurnSnapshot } from '../engine/types';
import {
  buildScoreSeriesData,
  computePlotDimensions,
  drawEvalPlotCanvas,
  drawEvalYAxis,
  drawScorePlotCanvas,
  drawScoreYAxis,
  exportFullEvalGraphPng,
  exportFullScoreGraphPng,
  getGraphThemePalette,
  getPlayerChartColor,
  type GraphPlayerInfo,
} from '../utils/matchGraphRenderer';

export interface MatchEvalCacheState {
  matchKey: string;
  totalPoints: number;
  truePoints: MatchEvalPoint[];
  perspectivePoints: MatchEvalPoint[];
  trueStatus: 'idle' | 'running' | 'done' | 'error';
  perspectiveStatus: 'idle' | 'running' | 'done' | 'error';
  errorMessage?: string;
}

const RomanFourIcon: React.FC<{ crossed: boolean }> = ({ crossed }) => (
  <svg
    viewBox="0 0 24 24"
    className="w-4 h-4"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <text
      x="12"
      y="16"
      textAnchor="middle"
      fontSize="12"
      fontWeight="700"
      fontFamily="JetBrains Mono, monospace"
      fill="currentColor"
      stroke="none"
    >
      IV
    </text>
    {crossed && <line x1="3" y1="21" x2="21" y2="3" strokeWidth={2.1} />}
  </svg>
);

function useThemeVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(() => {
      setVersion((v) => v + 1);
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'class', 'style'],
    });
    return () => observer.disconnect();
  }, []);
  return version;
}

export const ScoreGraphView: React.FC<{
  variant: GameVariant;
  players: GraphPlayerInfo[];
  is2v2: boolean;
  turnSnapshots?: MatchTurnSnapshot[];
  chronology: MatchChronologyEvent[];
  totalTurns: number;
}> = ({ variant, players, is2v2, turnSnapshots, chronology, totalTurns }) => {
  const [showAnnotations, setShowAnnotations] = useState(true);
  const [saving, setSaving] = useState(false);
  const [containerW, setContainerW] = useState(520);
  const themeVersion = useThemeVersion();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const yAxisRef = useRef<HTMLCanvasElement | null>(null);
  const plotRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const sync = () => {
      if (el.clientWidth > 0) setContainerW(el.clientWidth);
    };
    sync();
    if (typeof ResizeObserver === 'undefined') return;
    const obs = new ResizeObserver(sync);
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  const series = useMemo(
    () => buildScoreSeriesData(players, turnSnapshots, chronology, totalTurns),
    [players, turnSnapshots, chronology, totalTurns]
  );

  useEffect(() => {
    const yCanvas = yAxisRef.current;
    const pCanvas = plotRef.current;
    if (!yCanvas || !pCanvas) return;
    const palette = getGraphThemePalette();
    const chartH = containerW < 460 ? 250 : 300;
    const { width: yW } = drawScoreYAxis(yCanvas, chartH, series.maxScore, palette);
    const dims = computePlotDimensions(series.maxTurn, Math.max(200, containerW - yW), chartH, 10);
    drawScorePlotCanvas(pCanvas, {
      dims,
      points: series.points,
      players,
      is2v2,
      maxScore: series.maxScore,
      chronology,
      showAnnotations,
      palette,
    });
  }, [containerW, series, players, is2v2, chronology, showAnnotations, themeVersion]);

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const stamp = new Date().toISOString().slice(0, 10);
      await exportFullScoreGraphPng({
        players,
        is2v2,
        turnSnapshots,
        chronology,
        totalTurns,
        showAnnotations,
        filename: `innovation-score-${variant}-turn-${totalTurns}-${stamp}.png`,
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col space-y-2">
      <div className="flex items-center justify-between gap-2 shrink-0">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
          {players.map((p, idx) => (
            <span key={p.id} className="inline-flex items-center gap-1.5 text-t-text">
              <span
                className="inline-block w-2.5 h-2.5 rounded-full shrink-0"
                style={{ backgroundColor: getPlayerChartColor(idx, is2v2) }}
              />
              <span className="font-semibold truncate max-w-[110px]">{p.name}</span>
              <span className="font-mono-num text-t-text-sub">({p.score})</span>
            </span>
          ))}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setShowAnnotations((v) => !v)}
            aria-pressed={showAnnotations}
            aria-label={
              showAnnotations ? 'Hide age and achievement annotations' : 'Show age and achievement annotations'
            }
            title={showAnnotations ? 'Annotations: ON' : 'Annotations: OFF'}
            className={`min-h-[32px] min-w-[32px] rounded-lg border flex items-center justify-center cursor-pointer transition-colors ${
              showAnnotations
                ? 'border-t-accent bg-t-accent-surface text-t-highlight'
                : 'border-t-border/25 bg-t-table text-t-text-muted hover:text-t-text'
            }`}
          >
            <RomanFourIcon crossed={!showAnnotations} />
          </button>
          <button
            type="button"
            onClick={() => {
              void handleSave();
            }}
            disabled={saving}
            aria-label="Save score graph"
            title="Save score graph as PNG"
            className="min-h-[32px] min-w-[32px] rounded-lg border border-t-border/25 bg-t-table text-t-text-muted hover:text-t-highlight hover:border-t-highlight flex items-center justify-center cursor-pointer disabled:opacity-50"
          >
            <FileDown className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div
        ref={containerRef}
        className="flex-1 min-h-[250px] rounded-lg border border-t-border/20 bg-t-table p-1.5 flex items-stretch overflow-hidden"
      >
        <canvas ref={yAxisRef} className="shrink-0 block" />
        <div className="flex-1 min-w-0 overflow-x-auto">
          <canvas ref={plotRef} className="block" />
        </div>
      </div>
    </div>
  );
};

export const EvalGraphView: React.FC<{
  variant: GameVariant;
  players: GraphPlayerInfo[];
  is2v2: boolean;
  chronology: MatchChronologyEvent[];
  totalTurns: number;
  hasMatchHistory: boolean;
  hasTDWeights: boolean;
  evalCache: MatchEvalCacheState;
  onRequestPerspectiveEval: () => void;
}> = ({
  variant,
  players,
  is2v2,
  chronology,
  totalTurns,
  hasMatchHistory,
  hasTDWeights,
  evalCache,
  onRequestPerspectiveEval,
}) => {
  const [showEye, setShowEye] = useState(false);
  const [showAnnotations, setShowAnnotations] = useState(true);
  const [saving, setSaving] = useState(false);
  const [containerW, setContainerW] = useState(520);
  const themeVersion = useThemeVersion();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const yAxisRef = useRef<HTMLCanvasElement | null>(null);
  const plotRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const sync = () => {
      if (el.clientWidth > 0) setContainerW(el.clientWidth);
    };
    sync();
    if (typeof ResizeObserver === 'undefined') return;
    const obs = new ResizeObserver(sync);
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  const maxTurn = useMemo(() => {
    const lastTrue = evalCache.truePoints[evalCache.truePoints.length - 1]?.turn ?? 1;
    return Math.max(1, totalTurns, lastTrue);
  }, [totalTurns, evalCache.truePoints]);

  useEffect(() => {
    const yCanvas = yAxisRef.current;
    const pCanvas = plotRef.current;
    if (!yCanvas || !pCanvas) return;
    let rafId: number | null = null;
    const draw = () => {
      rafId = null;
      const palette = getGraphThemePalette();
      const chartH = containerW < 460 ? 250 : 300;
      drawEvalYAxis(yCanvas, chartH, palette);
      const dims = computePlotDimensions(maxTurn, Math.max(200, containerW - 44), chartH, 10);
      drawEvalPlotCanvas(pCanvas, {
        dims,
        variant,
        players,
        truePoints: evalCache.truePoints,
        perspectivePoints: showEye ? evalCache.perspectivePoints : undefined,
        chronology,
        showEye,
        showAnnotations,
        palette,
      });
    };
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(draw);
    } else {
      draw();
    }
    return () => {
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
      }
    };
  }, [
    containerW,
    maxTurn,
    variant,
    players,
    evalCache.truePoints,
    evalCache.perspectivePoints,
    chronology,
    showEye,
    showAnnotations,
    themeVersion,
  ]);

  const handleToggleEye = () => {
    const next = !showEye;
    setShowEye(next);
    if (next && evalCache.perspectiveStatus === 'idle' && hasMatchHistory && hasTDWeights) {
      onRequestPerspectiveEval();
    }
  };

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const stamp = new Date().toISOString().slice(0, 10);
      await exportFullEvalGraphPng({
        variant,
        players,
        truePoints: evalCache.truePoints,
        perspectivePoints: showEye ? evalCache.perspectivePoints : undefined,
        chronology,
        totalTurns,
        showEye,
        showAnnotations,
        filename: `innovation-eval-${variant}-turn-${totalTurns}-${stamp}.png`,
      });
    } finally {
      setSaving(false);
    }
  };

  const activeRunning =
    evalCache.trueStatus === 'running' || (showEye && evalCache.perspectiveStatus === 'running');
  const activeCount =
    showEye && evalCache.perspectiveStatus === 'running'
      ? evalCache.perspectivePoints.length
      : evalCache.truePoints.length;

  return (
    <div className="flex-1 min-h-0 flex flex-col space-y-2">
      <div className="flex items-center justify-between gap-2 shrink-0">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] min-w-0">
          {variant !== '1v1v1' ? (
            <span className="inline-flex items-center gap-1.5 text-t-highlight font-semibold">
              <span className="inline-block w-3 h-0.5 bg-t-highlight" />
              <span>True</span>
            </span>
          ) : null}
          {(variant === '1v1v1' || showEye) &&
            players.map((p, idx) => (
              <span key={p.id} className="inline-flex items-center gap-1 text-t-text">
                <span
                  className="inline-block w-2.5 h-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: getPlayerChartColor(idx, is2v2) }}
                />
                <span className="truncate max-w-[110px]">
                  {p.name}
                  {p.isWinner ? ' ★' : ''}
                </span>
              </span>
            ))}
          {activeRunning && (
            <span className="font-mono-num text-[10.5px] text-t-text-sub animate-pulse">
              Eval {activeCount}/{evalCache.totalPoints || '…'}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={handleToggleEye}
            aria-pressed={showEye}
            aria-label={
              showEye ? 'Hide player perspective overlay' : 'Show player perspective overlay'
            }
            title={showEye ? 'Player Perspective: ON' : 'Player Perspective: OFF'}
            className={`min-h-[32px] min-w-[32px] rounded-lg border flex items-center justify-center cursor-pointer transition-colors ${
              showEye
                ? 'border-t-accent bg-t-accent-surface text-t-highlight'
                : 'border-t-border/25 bg-t-table text-t-text-muted hover:text-t-text'
            }`}
          >
            <Eye className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => setShowAnnotations((v) => !v)}
            aria-pressed={showAnnotations}
            aria-label={
              showAnnotations ? 'Hide age and achievement annotations' : 'Show age and achievement annotations'
            }
            title={showAnnotations ? 'Annotations: ON' : 'Annotations: OFF'}
            className={`min-h-[32px] min-w-[32px] rounded-lg border flex items-center justify-center cursor-pointer transition-colors ${
              showAnnotations
                ? 'border-t-accent bg-t-accent-surface text-t-highlight'
                : 'border-t-border/25 bg-t-table text-t-text-muted hover:text-t-text'
            }`}
          >
            <RomanFourIcon crossed={!showAnnotations} />
          </button>

          <button
            type="button"
            onClick={() => {
              void handleSave();
            }}
            disabled={saving || evalCache.truePoints.length === 0}
            aria-label="Save eval graph"
            title="Save eval graph as PNG"
            className="min-h-[32px] min-w-[32px] rounded-lg border border-t-border/25 bg-t-table text-t-text-muted hover:text-t-highlight hover:border-t-highlight flex items-center justify-center cursor-pointer disabled:opacity-45"
          >
            <FileDown className="w-4 h-4" />
          </button>
        </div>
      </div>

      {!hasMatchHistory || !hasTDWeights ? (
        <div className="flex-1 min-h-[250px] rounded-lg border border-t-border/20 bg-t-table flex items-center justify-center p-4 text-center text-xs text-t-text-sub">
          {!hasTDWeights
            ? 'TD weights are required to evaluate this variant.'
            : 'Eval history is unavailable for matches started before this update.'}
        </div>
      ) : evalCache.trueStatus === 'error' ? (
        <div className="flex-1 min-h-[250px] rounded-lg border border-t-border/20 bg-t-table flex items-center justify-center p-4 text-center text-xs text-[#E89B90]">
          {evalCache.errorMessage || 'Failed to compute match evaluation.'}
        </div>
      ) : (
        <div
          ref={containerRef}
          className="flex-1 min-h-[250px] rounded-lg border border-t-border/20 bg-t-table p-1.5 flex items-stretch overflow-hidden"
        >
          <canvas ref={yAxisRef} className="shrink-0 block" />
          <div className="flex-1 min-w-0 overflow-x-auto">
            <canvas ref={plotRef} className="block" />
          </div>
        </div>
      )}
    </div>
  );
};
