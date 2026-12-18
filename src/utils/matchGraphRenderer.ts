import type { MatchEvalPoint } from '../engine/tdEval';
import type { GameVariant, MatchChronologyEvent, MatchTurnSnapshot } from '../engine/types';

export interface GraphPlayerInfo {
  id: string;
  name: string;
  teamId?: string;
  score: number;
  achievements: number;
  isWinner: boolean;
}

export interface GraphThemePalette {
  bg: string;
  panel: string;
  grid: string;
  axis: string;
  text: string;
  textSub: string;
  textFaint: string;
  accent: string;
  highlight: string;
}

export interface PlotDimensions {
  width: number;
  height: number;
  padLeft: number;
  padRight: number;
  padTop: number;
  padBottom: number;
  plotW: number;
  plotH: number;
  maxTurn: number;
  pxPerTurn: number;
}

export interface GraphAnnotationItem {
  kind: 'achievement' | 'age';
  turn: number;
  playerId: string;
  label: string;
}

function drawRoundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const maybeRoundRect = (ctx as CanvasRenderingContext2D & { roundRect?: unknown }).roundRect;
  if (typeof maybeRoundRect === 'function') {
    ctx.roundRect(x, y, w, h, r);
    return;
  }
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.arcTo(x + w, y, x + w, y + radius, radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.arcTo(x + w, y + h, x + w - radius, y + h, radius);
  ctx.lineTo(x + radius, y + h);
  ctx.arcTo(x, y + h, x, y + h - radius, radius);
  ctx.lineTo(x, y + radius);
  ctx.arcTo(x, y, x + radius, y, radius);
  ctx.closePath();
}

const ROMAN_AGES = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI'];
const PLOT_PAD_TOP = 44;
const PLOT_PAD_BOTTOM = 38;

export function toRomanAge(age: number): string {
  return ROMAN_AGES[age] ?? String(age);
}

export function getPlayerChartColor(index: number, is2v2: boolean): string {
  if (is2v2) {
    const palette2v2 = ['#F6C945', '#5CC8FF', '#6ED69A', '#F27D72'];
    return palette2v2[index % palette2v2.length];
  }
  const palette = ['#F6C945', '#5CC8FF', '#F27D72', '#6ED69A'];
  return palette[index % palette.length];
}

export function getGraphThemePalette(): GraphThemePalette {
  if (typeof document === 'undefined') {
    return {
      bg: '#1c1714',
      panel: '#27201b',
      grid: 'rgba(217, 199, 163, 0.14)',
      axis: 'rgba(217, 199, 163, 0.35)',
      text: '#f5efe2',
      textSub: '#c8b9a6',
      textFaint: '#9e8f7e',
      accent: '#c88a1e',
      highlight: '#f6c945',
    };
  }
  const cs = window.getComputedStyle(document.documentElement);
  const read = (v: string, fallback: string) => cs.getPropertyValue(v).trim() || fallback;
  return {
    bg: read('--t-table', '#1c1714'),
    panel: read('--t-panel', '#27201b'),
    grid: 'rgba(217, 199, 163, 0.15)',
    axis: 'rgba(217, 199, 163, 0.4)',
    text: read('--t-text', '#f5efe2'),
    textSub: read('--t-text-sub', '#c8b9a6'),
    textFaint: read('--t-text-faint', '#9e8f7e'),
    accent: read('--t-accent', '#c88a1e'),
    highlight: read('--t-highlight', '#f6c945'),
  };
}

function parseChronologyAchievementToken(
  ev: MatchChronologyEvent
): { kind: 'num'; age: number } | { kind: 'special'; name: string } {
  const lbl = ev.label;
  const stdMatch = /^Standard Achievement \[(\d+)\]/i.exec(lbl);
  if (stdMatch) {
    return { kind: 'num', age: Number(stdMatch[1]) };
  }
  const chainMatch = /^Chain Achievement \[(\d+)\]/i.exec(lbl);
  if (chainMatch) {
    return { kind: 'num', age: Number(chainMatch[1]) };
  }
  if (lbl.startsWith('Special Achievement:')) {
    return { kind: 'special', name: lbl.replace(/^Special Achievement:\s*/i, '').trim() };
  }
  return { kind: 'special', name: lbl };
}

export function buildGraphAnnotations(
  chronology: ReadonlyArray<MatchChronologyEvent>,
  players: ReadonlyArray<GraphPlayerInfo>,
  maxTurn: number
): GraphAnnotationItem[] {
  const items: GraphAnnotationItem[] = [];
  if (maxTurn >= 1 && players.length > 0) {
    items.push({
      kind: 'age',
      turn: 1,
      playerId: players[0].id,
      label: 'I',
    });
  }

  const groupedAch = new Map<
    string,
    { turn: number; playerId: string; ages: number[]; specials: string[] }
  >();
  const seenPlayerAges = new Set<string>();

  for (const ev of chronology) {
    if (ev.kind === 'achievement') {
      const key = `${ev.playerId}_${ev.turn}`;
      let group = groupedAch.get(key);
      if (!group) {
        group = { turn: ev.turn, playerId: ev.playerId, ages: [], specials: [] };
        groupedAch.set(key, group);
      }
      const parsed = parseChronologyAchievementToken(ev);
      if (parsed.kind === 'num') {
        group.ages.push(parsed.age);
      } else if (!group.specials.includes(parsed.name)) {
        group.specials.push(parsed.name);
      }
    } else if (ev.kind === 'age_milestone' && ev.age && ev.age >= 2) {
      const key = `${ev.playerId}_${ev.age}`;
      if (seenPlayerAges.has(key)) continue;
      seenPlayerAges.add(key);
      items.push({
        kind: 'age',
        turn: ev.turn,
        playerId: ev.playerId,
        label: toRomanAge(ev.age),
      });
    }
  }

  for (const group of groupedAch.values()) {
    const parts: string[] = [];
    if (group.ages.length > 0) {
      parts.push(`Ach ${group.ages.join(',')}`);
    }
    for (const sp of group.specials) {
      parts.push(sp);
    }
    items.push({
      kind: 'achievement',
      turn: group.turn,
      playerId: group.playerId,
      label: parts.join(', '),
    });
  }

  return items;
}

export function computePlotDimensions(
  maxTurn: number,
  containerWidth: number,
  height = 300,
  padLeft = 10
): PlotDimensions {
  const safeMaxTurn = Math.max(1, maxTurn);
  const padRight = 36;
  const padTop = PLOT_PAD_TOP;
  const padBottom = PLOT_PAD_BOTTOM;
  const minUsable = Math.max(220, containerWidth - padLeft - padRight);
  const desiredPxPerTurn = safeMaxTurn <= 35 ? Math.max(14, minUsable / safeMaxTurn) : 12;
  const rawWidth = padLeft + padRight + safeMaxTurn * desiredPxPerTurn;
  const cappedWidth = Math.min(4096, Math.max(containerWidth, Math.ceil(rawWidth)));
  const plotW = Math.max(120, cappedWidth - padLeft - padRight);
  const pxPerTurn = plotW / safeMaxTurn;
  const plotH = Math.max(100, height - padTop - padBottom);
  return {
    width: cappedWidth,
    height,
    padLeft,
    padRight,
    padTop,
    padBottom,
    plotW,
    plotH,
    maxTurn: safeMaxTurn,
    pxPerTurn,
  };
}

function computeXTickStep(pxPerTurn: number): number {
  const candidates = [1, 2, 5, 10, 20, 25, 50, 100];
  for (const step of candidates) {
    if (step * pxPerTurn >= 42) return step;
  }
  return Math.max(100, Math.ceil(42 / Math.max(0.1, pxPerTurn)));
}

function computeNiceScoreScale(maxScore: number): { yMax: number; step: number } {
  const safeMax = Math.max(10, maxScore);
  const rawStep = safeMax / 5;
  const niceSteps = [2, 5, 10, 15, 20, 25, 50, 100];
  const step = niceSteps.find((s) => s >= rawStep) ?? Math.ceil(rawStep / 50) * 50;
  const yMax = Math.ceil(safeMax / step) * step;
  return { yMax: Math.max(step * 2, yMax), step };
}

export function buildScoreSeriesData(
  players: ReadonlyArray<GraphPlayerInfo>,
  turnSnapshots: ReadonlyArray<MatchTurnSnapshot> | undefined,
  chronology: ReadonlyArray<MatchChronologyEvent>,
  totalTurns: number
): { points: MatchTurnSnapshot[]; maxTurn: number; maxScore: number } {
  let points: MatchTurnSnapshot[];
  if (turnSnapshots && turnSnapshots.length > 0) {
    points = turnSnapshots.slice().sort((a, b) => a.turn - b.turn);
  } else {
    const zeroScores = Object.fromEntries(players.map((p) => [p.id, 0]));
    const zeroAch = Object.fromEntries(players.map((p) => [p.id, 0]));
    const map = new Map<number, MatchTurnSnapshot>();
    map.set(0, {
      turn: 0,
      activePlayerId: players[0]?.id ?? '',
      scoresByPlayer: zeroScores,
      achievementsByPlayer: zeroAch,
    });
    for (const ev of chronology) {
      map.set(ev.turn, {
        turn: ev.turn,
        activePlayerId: ev.playerId,
        scoresByPlayer: { ...ev.scoresByPlayer },
        achievementsByPlayer: { ...ev.achievementsByPlayer },
      });
    }
    const finalScores = Object.fromEntries(players.map((p) => [p.id, p.score]));
    const finalAch = Object.fromEntries(players.map((p) => [p.id, p.achievements]));
    map.set(Math.max(1, totalTurns), {
      turn: Math.max(1, totalTurns),
      activePlayerId: players[0]?.id ?? '',
      scoresByPlayer: finalScores,
      achievementsByPlayer: finalAch,
    });
    points = Array.from(map.values()).sort((a, b) => a.turn - b.turn);
  }

  let maxTurn = Math.max(1, totalTurns);
  let maxScore = 10;
  for (const pt of points) {
    if (pt.turn > maxTurn) maxTurn = pt.turn;
    for (const p of players) {
      const s = pt.scoresByPlayer[p.id] ?? 0;
      if (s > maxScore) maxScore = s;
    }
  }
  return { points, maxTurn, maxScore };
}

interface PlacedBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

function overlapsAny(box: PlacedBox, placed: PlacedBox[]): boolean {
  for (const p of placed) {
    if (!(box.x2 < p.x1 || box.x1 > p.x2 || box.y2 < p.y1 || box.y1 > p.y2)) {
      return true;
    }
  }
  return false;
}

function findNonOverlappingLabelPos(
  cx: number,
  preferredY: number,
  w: number,
  h: number,
  minY: number,
  maxY: number,
  placed: PlacedBox[],
  preferUpOnly = false
): { x: number; y: number } {
  const safeMinY = minY + h / 2;
  const safeMaxY = Math.max(safeMinY, maxY - h / 2);
  const offsets = preferUpOnly
    ? [0, -16, -32, -48, -64, 16]
    : [0, -16, 16, -32, 32, -48, 48, -64, 64];
  for (const dy of offsets) {
    const cy = Math.max(safeMinY, Math.min(safeMaxY, preferredY + dy));
    const box: PlacedBox = {
      x1: cx - w / 2 - 2,
      y1: cy - h / 2 - 1,
      x2: cx + w / 2 + 2,
      y2: cy + h / 2 + 1,
    };
    if (!overlapsAny(box, placed)) {
      placed.push(box);
      return { x: cx, y: cy };
    }
  }
  const fallbackY = Math.max(safeMinY, Math.min(safeMaxY, preferredY));
  placed.push({
    x1: cx - w / 2 - 2,
    y1: fallbackY - h / 2 - 1,
    x2: cx + w / 2 + 2,
    y2: fallbackY + h / 2 + 1,
  });
  return { x: cx, y: fallbackY };
}

function drawRoundedPill(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  text: string,
  fill: string,
  stroke: string,
  textColor: string,
  font = 'bold 10px "JetBrains Mono", monospace'
): { w: number; h: number } {
  ctx.font = font;
  const metrics = ctx.measureText(text);
  const w = Math.ceil(metrics.width) + 8;
  const h = 14;
  const x = cx - w / 2;
  const y = cy - h / 2;
  ctx.beginPath();
  drawRoundRectPath(ctx, x, y, w, h, 4);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = stroke;
  ctx.stroke();
  ctx.fillStyle = textColor;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, cx, cy + 0.5);
  return { w, h };
}

function drawXAxisTurns(
  ctx: CanvasRenderingContext2D,
  dims: PlotDimensions,
  palette: GraphThemePalette
): void {
  const baseY = dims.padTop + dims.plotH;
  ctx.strokeStyle = palette.axis;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(dims.padLeft, baseY);
  ctx.lineTo(dims.padLeft + dims.plotW, baseY);
  ctx.stroke();

  const step = computeXTickStep(dims.pxPerTurn);
  ctx.font = '10px "JetBrains Mono", monospace';
  ctx.fillStyle = palette.textSub;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';

  for (let t = 0; t <= dims.maxTurn; t += step) {
    const x = dims.padLeft + (t / dims.maxTurn) * dims.plotW;
    ctx.strokeStyle = palette.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, dims.padTop);
    ctx.lineTo(x, baseY);
    ctx.stroke();

    ctx.strokeStyle = palette.axis;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(x, baseY);
    ctx.lineTo(x, baseY + 5);
    ctx.stroke();
    ctx.fillText(String(t), x, baseY + 7);
  }
  if (dims.maxTurn % step !== 0) {
    const x = dims.padLeft + dims.plotW;
    ctx.strokeStyle = palette.axis;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(x, baseY);
    ctx.lineTo(x, baseY + 5);
    ctx.stroke();
    if ((dims.maxTurn % step) * dims.pxPerTurn >= 20) {
      ctx.fillText(String(dims.maxTurn), x, baseY + 7);
    }
  }

  ctx.font = 'bold 10px "Plus Jakarta Sans", sans-serif';
  ctx.fillStyle = palette.textFaint;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.fillText('Turn', dims.padLeft + dims.plotW / 2, dims.height - 2);
}

function drawBottomAgeMilestones(
  ctx: CanvasRenderingContext2D,
  dims: PlotDimensions,
  palette: GraphThemePalette,
  players: ReadonlyArray<GraphPlayerInfo>,
  is2v2: boolean,
  annotations: ReadonlyArray<GraphAnnotationItem>,
  placed: PlacedBox[]
): void {
  const baseY = dims.padTop + dims.plotH;
  const toX = (turn: number) =>
    dims.padLeft + (Math.max(0, Math.min(dims.maxTurn, turn)) / dims.maxTurn) * dims.plotW;

  for (const ann of annotations) {
    if (ann.kind !== 'age') continue;
    const pIdx = players.findIndex((p) => p.id === ann.playerId);
    const color =
      ann.label === 'I' ? palette.highlight : getPlayerChartColor(Math.max(0, pIdx), is2v2);
    ctx.font = 'bold 10px "JetBrains Mono", monospace';
    const w = Math.ceil(ctx.measureText(ann.label).width) + 8;
    const pillX = Math.max(
      dims.padLeft + w / 2 + 2,
      Math.min(dims.width - w / 2 - 4, toX(ann.turn))
    );
    const pos = findNonOverlappingLabelPos(
      pillX,
      baseY - 10,
      w,
      14,
      dims.padTop + 6,
      baseY - 3,
      placed,
      true
    );
    drawRoundedPill(ctx, pos.x, pos.y, ann.label, palette.panel, color, color);
  }
}

function drawAchievementArrowAnnotation(
  ctx: CanvasRenderingContext2D,
  dims: PlotDimensions,
  palette: GraphThemePalette,
  label: string,
  color: string,
  arrowX: number,
  targetY: number,
  placed: PlacedBox[],
  preferredCenterY?: number
): void {
  ctx.font = 'bold 9.5px "Plus Jakarta Sans", sans-serif';
  const w = Math.ceil(ctx.measureText(label).width) + 8;
  const pillX = Math.max(
    dims.padLeft + w / 2 + 2,
    Math.min(dims.width - w / 2 - 4, arrowX)
  );
  const tipY = Math.max(20, targetY - 3);
  const maxLabelBottom = Math.max(16, tipY - 8);
  const prefY = preferredCenterY ?? Math.max(10, tipY - 20);
  const labelPos = findNonOverlappingLabelPos(
    pillX,
    prefY,
    w,
    14,
    2,
    maxLabelBottom,
    placed,
    true
  );

  ctx.strokeStyle = color;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(arrowX, labelPos.y + 7);
  ctx.lineTo(arrowX, tipY);
  ctx.stroke();

  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(arrowX, tipY + 2);
  ctx.lineTo(arrowX - 3.5, tipY - 4);
  ctx.lineTo(arrowX + 3.5, tipY - 4);
  ctx.closePath();
  ctx.fill();

  drawRoundedPill(
    ctx,
    labelPos.x,
    labelPos.y,
    label,
    palette.panel,
    color,
    palette.text,
    'bold 9.5px "Plus Jakarta Sans", sans-serif'
  );
}

export function drawScoreYAxis(
  canvas: HTMLCanvasElement,
  height: number,
  maxScore: number,
  palette: GraphThemePalette
): { width: number; yMax: number; step: number } {
  const width = 46;
  const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1;
  canvas.width = width * dpr;
  canvas.height = height * dpr;
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  const { yMax, step } = computeNiceScoreScale(maxScore);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return { width, yMax, step };
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const padTop = PLOT_PAD_TOP;
  const padBottom = PLOT_PAD_BOTTOM;
  const plotH = Math.max(100, height - padTop - padBottom);

  ctx.strokeStyle = palette.axis;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(width - 1, padTop);
  ctx.lineTo(width - 1, padTop + plotH);
  ctx.stroke();

  ctx.font = '10px "JetBrains Mono", monospace';
  ctx.fillStyle = palette.textSub;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';

  for (let val = 0; val <= yMax; val += step) {
    const y = padTop + plotH - (val / yMax) * plotH;
    ctx.fillText(String(val), width - 7, y);
  }

  ctx.save();
  ctx.translate(11, padTop + plotH / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.font = 'bold 10px "Plus Jakarta Sans", sans-serif';
  ctx.fillStyle = palette.textFaint;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('Score', 0, 0);
  ctx.restore();

  return { width, yMax, step };
}

export function drawScorePlotCanvas(
  canvas: HTMLCanvasElement,
  params: {
    dims: PlotDimensions;
    points: ReadonlyArray<MatchTurnSnapshot>;
    players: ReadonlyArray<GraphPlayerInfo>;
    is2v2: boolean;
    maxScore: number;
    chronology: ReadonlyArray<MatchChronologyEvent>;
    showAnnotations: boolean;
    palette: GraphThemePalette;
  }
): void {
  const { dims, points, players, is2v2, maxScore, chronology, showAnnotations, palette } = params;
  const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1;
  canvas.width = dims.width * dpr;
  canvas.height = dims.height * dpr;
  canvas.style.width = `${dims.width}px`;
  canvas.style.height = `${dims.height}px`;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, dims.width, dims.height);

  drawScorePlotInternal(ctx, dims, {
    points,
    players,
    is2v2,
    maxScore,
    chronology,
    showAnnotations,
    palette,
  });
}

function drawScorePlotInternal(
  ctx: CanvasRenderingContext2D,
  dims: PlotDimensions,
  params: {
    points: ReadonlyArray<MatchTurnSnapshot>;
    players: ReadonlyArray<GraphPlayerInfo>;
    is2v2: boolean;
    maxScore: number;
    chronology: ReadonlyArray<MatchChronologyEvent>;
    showAnnotations: boolean;
    palette: GraphThemePalette;
  }
): void {
  const { points, players, is2v2, maxScore, chronology, showAnnotations, palette } = params;
  const { yMax, step } = computeNiceScoreScale(maxScore);
  const toX = (turn: number) =>
    dims.padLeft + (Math.max(0, Math.min(dims.maxTurn, turn)) / dims.maxTurn) * dims.plotW;
  const toY = (score: number) =>
    dims.padTop + dims.plotH - (Math.max(0, Math.min(yMax, score)) / yMax) * dims.plotH;

  ctx.strokeStyle = palette.grid;
  ctx.lineWidth = 1;
  for (let val = step; val <= yMax; val += step) {
    const y = toY(val);
    ctx.beginPath();
    ctx.moveTo(dims.padLeft, y);
    ctx.lineTo(dims.padLeft + dims.plotW, y);
    ctx.stroke();
  }

  drawXAxisTurns(ctx, dims, palette);

  players.forEach((p, idx) => {
    const color = getPlayerChartColor(idx, is2v2);
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.4;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    points.forEach((pt, i) => {
      const x = toX(pt.turn);
      const y = toY(pt.scoresByPlayer[p.id] ?? 0);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  });

  if (showAnnotations) {
    const getScoreAtTurn = (playerId: string, turn: number) => {
      let best = points[0]?.scoresByPlayer[playerId] ?? 0;
      for (const pt of points) {
        if (pt.turn <= turn) best = pt.scoresByPlayer[playerId] ?? best;
        else break;
      }
      return best;
    };
    const annotations = buildGraphAnnotations(chronology, players, dims.maxTurn);
    const placed: PlacedBox[] = [];
    drawBottomAgeMilestones(ctx, dims, palette, players, is2v2, annotations, placed);

    for (const ann of annotations) {
      if (ann.kind !== 'achievement') continue;
      const pIdx = players.findIndex((p) => p.id === ann.playerId);
      const color = getPlayerChartColor(Math.max(0, pIdx), is2v2);
      const arrowX = toX(ann.turn);
      const targetY = toY(getScoreAtTurn(ann.playerId, ann.turn));
      drawAchievementArrowAnnotation(ctx, dims, palette, ann.label, color, arrowX, targetY, placed);
    }
  }
}

export function drawEvalYAxis(
  canvas: HTMLCanvasElement,
  height: number,
  palette: GraphThemePalette
): void {
  const width = 44;
  const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1;
  canvas.width = width * dpr;
  canvas.height = height * dpr;
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const padTop = PLOT_PAD_TOP;
  const padBottom = PLOT_PAD_BOTTOM;
  const plotH = Math.max(100, height - padTop - padBottom);

  ctx.strokeStyle = palette.axis;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(width - 1, padTop);
  ctx.lineTo(width - 1, padTop + plotH);
  ctx.stroke();

  ctx.font = '10px "JetBrains Mono", monospace';
  ctx.fillStyle = palette.textSub;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';

  for (const pct of [0, 25, 50, 75, 100]) {
    const y = padTop + plotH - (pct / 100) * plotH;
    ctx.fillText(String(pct), width - 7, y);
  }

  ctx.save();
  ctx.translate(10, padTop + plotH / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.font = 'bold 10px "Plus Jakarta Sans", sans-serif';
  ctx.fillStyle = palette.textFaint;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('Win %', 0, 0);
  ctx.restore();
}

export function drawEvalPlotCanvas(
  canvas: HTMLCanvasElement,
  params: {
    dims: PlotDimensions;
    variant: GameVariant;
    players: ReadonlyArray<GraphPlayerInfo>;
    truePoints: ReadonlyArray<MatchEvalPoint>;
    perspectivePoints?: ReadonlyArray<MatchEvalPoint>;
    chronology: ReadonlyArray<MatchChronologyEvent>;
    showEye: boolean;
    showAnnotations: boolean;
    palette: GraphThemePalette;
  }
): void {
  const { dims } = params;
  const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1;
  canvas.width = dims.width * dpr;
  canvas.height = dims.height * dpr;
  canvas.style.width = `${dims.width}px`;
  canvas.style.height = `${dims.height}px`;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, dims.width, dims.height);

  drawEvalPlotInternal(ctx, params);
}

function getEvalPointX(
  pt: MatchEvalPoint,
  index: number,
  total: number,
  dims: PlotDimensions
): number {
  const isFinalSameTurn =
    index === total - 1 && total >= 2 && pt.turn === dims.maxTurn && index > 0;
  const tVal = isFinalSameTurn ? dims.maxTurn : pt.turn;
  return dims.padLeft + (Math.max(0, Math.min(dims.maxTurn, tVal)) / dims.maxTurn) * dims.plotW;
}

function formatPlayerNameWithStar(p: GraphPlayerInfo): string {
  return p.isWinner ? `${p.name} ★` : p.name;
}

function drawEvalPlotInternal(
  ctx: CanvasRenderingContext2D,
  params: {
    dims: PlotDimensions;
    variant: GameVariant;
    players: ReadonlyArray<GraphPlayerInfo>;
    truePoints: ReadonlyArray<MatchEvalPoint>;
    perspectivePoints?: ReadonlyArray<MatchEvalPoint>;
    chronology: ReadonlyArray<MatchChronologyEvent>;
    showEye: boolean;
    showAnnotations: boolean;
    palette: GraphThemePalette;
  }
): void {
  const {
    dims,
    variant,
    players,
    truePoints,
    perspectivePoints,
    chronology,
    showEye,
    showAnnotations,
    palette,
  } = params;
  const is2v2 = variant === '2v2';
  const toX = (turn: number) =>
    dims.padLeft + (Math.max(0, Math.min(dims.maxTurn, turn)) / dims.maxTurn) * dims.plotW;
  const toY = (prob: number) =>
    dims.padTop + dims.plotH - Math.max(0, Math.min(1, prob)) * dims.plotH;

  for (const pct of [25, 50, 75, 100]) {
    const y = toY(pct / 100);
    ctx.save();
    ctx.strokeStyle = pct === 50 && variant !== '1v1v1' ? palette.axis : palette.grid;
    if (pct === 50 && variant !== '1v1v1') {
      ctx.setLineDash([4, 4]);
    }
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(dims.padLeft, y);
    ctx.lineTo(dims.padLeft + dims.plotW, y);
    ctx.stroke();
    ctx.restore();
  }

  drawXAxisTurns(ctx, dims, palette);

  if (variant !== '1v1v1' && players.length >= 2) {
    const teamA = players[0].teamId;
    const teamAPlayers = players.filter((p) => p.teamId === teamA);
    const teamBPlayers = players.filter((p) => p.teamId !== teamA);
    const teamAWon = teamAPlayers.some((p) => p.isWinner);
    const teamBWon = teamBPlayers.some((p) => p.isWinner);

    const topLabel = is2v2
      ? `Team A${teamAWon ? ' ★' : ''} (${teamAPlayers.map((p) => p.name).join(' & ')})`
      : formatPlayerNameWithStar(players[0]);
    const botLabel = is2v2
      ? `Team B${teamBWon ? ' ★' : ''} (${teamBPlayers.map((p) => p.name).join(' & ')})`
      : formatPlayerNameWithStar(players[1]);

    ctx.font = 'bold 10px "Plus Jakarta Sans", sans-serif';
    ctx.textAlign = 'left';
    ctx.fillStyle = getPlayerChartColor(0, is2v2);
    ctx.textBaseline = 'top';
    ctx.fillText(topLabel, dims.padLeft + 4, dims.padTop + 3);

    ctx.fillStyle = getPlayerChartColor(1, is2v2);
    ctx.textBaseline = 'bottom';
    ctx.fillText(botLabel, dims.padLeft + 4, dims.padTop + dims.plotH - 3);
  }

  if (variant === '1v1v1' && truePoints.length > 0 && players.length >= 3) {
    const p0Id = players[0].id;
    const p1Id = players[1].id;
    const p2Id = players[2].id;
    const c0 = getPlayerChartColor(0, false);
    const c1 = getPlayerChartColor(1, false);
    const c2 = getPlayerChartColor(2, false);

    const xs = truePoints.map((pt, i) => getEvalPointX(pt, i, truePoints.length, dims));
    const b0 = truePoints.map((pt) => Math.max(0, Math.min(1, pt.trueProbsByPlayer[p0Id] ?? 1 / 3)));
    const b1 = truePoints.map((pt, idx) =>
      Math.max(b0[idx], Math.min(1, b0[idx] + (pt.trueProbsByPlayer[p1Id] ?? 1 / 3)))
    );

    const fillBand = (yLow: number[], yHigh: number[], color: string) => {
      ctx.save();
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.32;
      ctx.beginPath();
      xs.forEach((x, i) => {
        const y = toY(yLow[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      for (let i = xs.length - 1; i >= 0; i--) {
        ctx.lineTo(xs[i], toY(yHigh[i]));
      }
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    };

    fillBand(xs.map(() => 0), b0, c0);
    fillBand(b0, b1, c1);
    fillBand(b1, xs.map(() => 1), c2);

    for (const [band, col] of [
      [b0, c0],
      [b1, c1],
    ] as const) {
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      xs.forEach((x, i) => {
        const y = toY(band[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }

    const firstPt = truePoints[0];
    const s0 = firstPt.trueProbsByPlayer[p0Id] ?? 1 / 3;
    const s1 = firstPt.trueProbsByPlayer[p1Id] ?? 1 / 3;
    const s2 = firstPt.trueProbsByPlayer[p2Id] ?? 1 / 3;
    ctx.font = 'bold 10px "Plus Jakarta Sans", sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const bandLabels: Array<{ p: GraphPlayerInfo; mid: number; color: string }> = [
      { p: players[0], mid: s0 * 0.5, color: c0 },
      { p: players[1], mid: s0 + s1 * 0.5, color: c1 },
      { p: players[2], mid: s0 + s1 + s2 * 0.5, color: c2 },
    ];
    for (const bl of bandLabels) {
      ctx.fillStyle = bl.color;
      ctx.fillText(formatPlayerNameWithStar(bl.p), dims.padLeft + 4, toY(bl.mid));
    }

    if (showEye && perspectivePoints && perspectivePoints.length > 0) {
      const pxs = perspectivePoints.map((pt, i) =>
        getEvalPointX(pt, i, perspectivePoints.length, dims)
      );
      const eb0 = perspectivePoints.map((pt) =>
        Math.max(0, Math.min(1, pt.perspectiveProbsByPlayer?.[p0Id] ?? 1 / 3))
      );
      const eb1 = perspectivePoints.map((pt, idx) =>
        Math.max(
          eb0[idx],
          Math.min(1, eb0[idx] + (pt.perspectiveProbsByPlayer?.[p1Id] ?? 1 / 3))
        )
      );
      ctx.save();
      ctx.setLineDash([5, 3]);
      ctx.lineWidth = 2;
      for (const [band, col] of [
        [eb0, c0],
        [eb1, c1],
      ] as const) {
        ctx.strokeStyle = col;
        ctx.beginPath();
        pxs.forEach((x, i) => {
          const y = toY(band[i]);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
      }
      ctx.restore();
    }
  } else if (truePoints.length > 0) {
    ctx.strokeStyle = palette.highlight;
    ctx.lineWidth = 2.6;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    truePoints.forEach((pt, i) => {
      const x = getEvalPointX(pt, i, truePoints.length, dims);
      const y = toY(pt.truePrimaryProb);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    if (showEye && perspectivePoints && perspectivePoints.length > 0) {
      const teamA = players[0]?.teamId;
      players.forEach((p, idx) => {
        const isTeamA = p.teamId === teamA;
        const color = getPlayerChartColor(idx, is2v2);
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.8;
        ctx.setLineDash([5, 3]);
        ctx.beginPath();
        let started = false;
        perspectivePoints.forEach((pt, i) => {
          const raw = pt.perspectiveProbsByPlayer?.[p.id];
          if (typeof raw !== 'number') return;
          const plotted = isTeamA ? raw : 1 - raw;
          const x = getEvalPointX(pt, i, perspectivePoints.length, dims);
          const y = toY(plotted);
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        });
        ctx.stroke();
        ctx.restore();
      });
    }
  }

  if (showAnnotations) {
    const annotations = buildGraphAnnotations(chronology, players, dims.maxTurn);
    const placed: PlacedBox[] = [];
    drawBottomAgeMilestones(ctx, dims, palette, players, is2v2, annotations, placed);

    const getTrueCurveProbAtTurn = (turn: number): number => {
      if (truePoints.length === 0) return 0.5;
      let bestPt = truePoints[0];
      for (const pt of truePoints) {
        if (pt.turn <= turn) bestPt = pt;
        else break;
      }
      return bestPt.truePrimaryProb;
    };

    for (const ann of annotations) {
      if (ann.kind !== 'achievement') continue;
      const pIdx = players.findIndex((p) => p.id === ann.playerId);
      const color = getPlayerChartColor(Math.max(0, pIdx), is2v2);
      const arrowX = toX(ann.turn);

      if (variant === '1v1v1') {
        ctx.save();
        ctx.strokeStyle = color;
        ctx.globalAlpha = 0.35;
        ctx.setLineDash([2, 3]);
        ctx.beginPath();
        ctx.moveTo(arrowX, dims.padTop);
        ctx.lineTo(arrowX, dims.padTop + dims.plotH);
        ctx.stroke();
        ctx.restore();

        drawAchievementArrowAnnotation(
          ctx,
          dims,
          palette,
          ann.label,
          color,
          arrowX,
          dims.padTop,
          placed,
          14
        );
      } else {
        const targetY = toY(getTrueCurveProbAtTurn(ann.turn));
        drawAchievementArrowAnnotation(ctx, dims, palette, ann.label, color, arrowX, targetY, placed);
      }
    }
  }
}

function drawLegendHeader(
  ctx: CanvasRenderingContext2D,
  width: number,
  title: string,
  players: ReadonlyArray<GraphPlayerInfo>,
  is2v2: boolean,
  extraBadges: string[],
  palette: GraphThemePalette,
  includeWinnerStar = false
): number {
  ctx.fillStyle = palette.text;
  ctx.font = 'bold 15px "Fraunces", Georgia, serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText(title, 16, 12);

  if (extraBadges.length > 0) {
    ctx.font = '11px "JetBrains Mono", monospace';
    ctx.fillStyle = palette.textSub;
    ctx.textAlign = 'right';
    ctx.fillText(extraBadges.join(' · '), width - 16, 15);
  }

  let lx = 16;
  const ly = 36;
  ctx.font = '11px "Plus Jakarta Sans", sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  players.forEach((p, idx) => {
    const color = getPlayerChartColor(idx, is2v2);
    ctx.fillStyle = color;
    ctx.fillRect(lx, ly - 2, 12, 4);
    lx += 16;
    ctx.fillStyle = palette.text;
    const star = includeWinnerStar && p.isWinner ? ' ★' : '';
    const label = `${p.name}${star} (${p.score})`;
    ctx.fillText(label, lx, ly);
    lx += ctx.measureText(label).width + 14;
  });
  return 54;
}

async function downloadCanvasPng(canvas: HTMLCanvasElement, filename: string): Promise<void> {
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((b) => resolve(b), 'image/png')
  );
  if (!blob) return;

  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.share === 'function' &&
    typeof File === 'function' &&
    /iPad|iPhone|iPod/i.test(navigator.userAgent || '')
  ) {
    try {
      const file = new File([blob], filename, { type: 'image/png' });
      if (!navigator.canShare || navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: filename });
        return;
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
    }
  }

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export async function exportFullScoreGraphPng(params: {
  players: ReadonlyArray<GraphPlayerInfo>;
  is2v2: boolean;
  turnSnapshots?: ReadonlyArray<MatchTurnSnapshot>;
  chronology: ReadonlyArray<MatchChronologyEvent>;
  totalTurns: number;
  showAnnotations: boolean;
  filename: string;
}): Promise<void> {
  const palette = getGraphThemePalette();
  const { points, maxTurn, maxScore } = buildScoreSeriesData(
    params.players,
    params.turnSnapshots,
    params.chronology,
    params.totalTurns
  );
  const plotDims = computePlotDimensions(maxTurn, 760, 320, 48);
  const headerH = 54;
  const fullW = plotDims.width;
  const fullH = headerH + plotDims.height;

  const offscreen = document.createElement('canvas');
  const scale = 2;
  offscreen.width = fullW * scale;
  offscreen.height = fullH * scale;
  const ctx = offscreen.getContext('2d');
  if (!ctx) {
    throw new Error('2D canvas context unavailable');
  }
  ctx.setTransform(scale, 0, 0, scale, 0, 0);

  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, fullW, fullH);

  drawLegendHeader(
    ctx,
    fullW,
    `Score Over Time (${params.totalTurns} Turns)`,
    params.players,
    params.is2v2,
    params.showAnnotations ? ['Annotations: ON'] : ['Annotations: OFF'],
    palette
  );

  const yAxisCanvas = document.createElement('canvas');
  drawScoreYAxis(yAxisCanvas, plotDims.height, maxScore, palette);
  ctx.drawImage(yAxisCanvas, 0, headerH, 46, plotDims.height);

  ctx.save();
  ctx.translate(0, headerH);
  drawScorePlotInternal(ctx, plotDims, {
    points,
    players: params.players,
    is2v2: params.is2v2,
    maxScore,
    chronology: params.chronology,
    showAnnotations: params.showAnnotations,
    palette,
  });
  ctx.restore();

  await downloadCanvasPng(offscreen, params.filename);
}

export async function exportFullEvalGraphPng(params: {
  variant: GameVariant;
  players: ReadonlyArray<GraphPlayerInfo>;
  truePoints: ReadonlyArray<MatchEvalPoint>;
  perspectivePoints?: ReadonlyArray<MatchEvalPoint>;
  chronology: ReadonlyArray<MatchChronologyEvent>;
  totalTurns: number;
  showEye: boolean;
  showAnnotations: boolean;
  filename: string;
}): Promise<void> {
  const palette = getGraphThemePalette();
  const is2v2 = params.variant === '2v2';
  const maxTurn = Math.max(
    1,
    params.totalTurns,
    params.truePoints[params.truePoints.length - 1]?.turn ?? 1
  );
  const plotDims = computePlotDimensions(maxTurn, 760, 320, 46);
  const headerH = 54;
  const fullW = plotDims.width;
  const fullH = headerH + plotDims.height;

  const offscreen = document.createElement('canvas');
  const scale = 2;
  offscreen.width = fullW * scale;
  offscreen.height = fullH * scale;
  const ctx = offscreen.getContext('2d');
  if (!ctx) {
    throw new Error('2D canvas context unavailable');
  }
  ctx.setTransform(scale, 0, 0, scale, 0, 0);

  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, fullW, fullH);

  const badges: string[] = ['True Eval'];
  if (params.showEye) badges.push('Player Perspective');
  if (!params.showAnnotations) badges.push('No Milestones');

  drawLegendHeader(
    ctx,
    fullW,
    `Win Probability Evaluation (${params.totalTurns} Turns)`,
    params.players,
    is2v2,
    badges,
    palette,
    true
  );

  const yAxisCanvas = document.createElement('canvas');
  drawEvalYAxis(yAxisCanvas, plotDims.height, palette);
  ctx.drawImage(yAxisCanvas, 0, headerH, 44, plotDims.height);

  ctx.save();
  ctx.translate(0, headerH);
  drawEvalPlotInternal(ctx, {
    dims: plotDims,
    variant: params.variant,
    players: params.players,
    truePoints: params.truePoints,
    perspectivePoints: params.perspectivePoints,
    chronology: params.chronology,
    showEye: params.showEye,
    showAnnotations: params.showAnnotations,
    palette,
  });
  ctx.restore();

  await downloadCanvasPng(offscreen, params.filename);
}
