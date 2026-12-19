import type { CardRankingReportData } from '../../src/engine/cardCounterfactual';
import type { GameVariant } from '../../src/engine/types';

export interface MultiVariantCardRankingData {
  schema: 'multi_variant_v1';
  defaultVariant: GameVariant;
  variants: Partial<Record<GameVariant, CardRankingReportData>>;
}

function serializeJsonSafelyForHtml(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function normalizeToBundle(
  input: CardRankingReportData | MultiVariantCardRankingData
): MultiVariantCardRankingData {
  if ('schema' in input) {
    return input;
  }
  return {
    schema: 'multi_variant_v1',
    defaultVariant: input.variant,
    variants: {
      [input.variant]: input,
    },
  };
}

/**
 * Extracts and normalizes the embedded report payload from a generated HTML file.
 * Supports both legacy single-variant reports and `multi_variant_v1` bundles.
 */
export function extractEmbeddedReportBundle(
  html: string
): MultiVariantCardRankingData | null {
  const startMarker = '<script id="card-ranking-data" type="application/json">';
  const startIdx = html.indexOf(startMarker);
  if (startIdx === -1) return null;
  const jsonStart = startIdx + startMarker.length;
  const endIdx = html.indexOf('</script>', jsonStart);
  if (endIdx === -1) return null;

  try {
    const parsed = JSON.parse(html.slice(jsonStart, endIdx)) as unknown;
    if (!parsed || typeof parsed !== 'object') return null;
    const obj = parsed as Record<string, unknown>;
    if (obj.schema === 'multi_variant_v1' && obj.variants && typeof obj.variants === 'object') {
      const variants = obj.variants as Partial<Record<GameVariant, CardRankingReportData>>;
      const rawDefault = obj.defaultVariant as GameVariant | undefined;
      const fallbackVariant = (['1v1', '1v1v1', '2v2'] as GameVariant[]).find(
        (v) => Boolean(variants[v])
      );
      if (!fallbackVariant) return null;
      return {
        schema: 'multi_variant_v1',
        defaultVariant: rawDefault && variants[rawDefault] ? rawDefault : fallbackVariant,
        variants,
      };
    }
    if (typeof obj.variant === 'string' && Array.isArray(obj.allCards)) {
      const single = parsed as CardRankingReportData;
      return normalizeToBundle(single);
    }
    return null;
  } catch {
    return null;
  }
}

export function renderCardRankingHtml(
  input: CardRankingReportData | MultiVariantCardRankingData
): string {
  const bundle = normalizeToBundle(input);
  const embeddedJson = serializeJsonSafelyForHtml(bundle);
  const activeReport = bundle.variants[bundle.defaultVariant];
  const titleText = activeReport
    ? `Innovation 4E — Card Power Rankings (${activeReport.variant}, ${activeReport.aiBackend})`
    : 'Innovation 4E — Card Power Rankings';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtmlText(titleText)}</title>
<style>
  :root {
    --bg: #0f1318;
    --bg-elev: #161b22;
    --bg-card: #1c222b;
    --bg-soft: #222a35;
    --border: #2e3846;
    --text: #edf2f7;
    --muted: #9aa7b8;
    --accent: #e5b248;
    --pos: #34d399;
    --pos-bg: rgba(52, 211, 153, 0.14);
    --neg: #fb7185;
    --neg-bg: rgba(251, 113, 133, 0.14);
    --neutral: #94a3b8;
    --neutral-bg: rgba(148, 163, 184, 0.14);
    --warn: #fbbf24;
    --warn-bg: rgba(245, 158, 11, 0.11);
    --warn-border: rgba(245, 158, 11, 0.42);
    --shadow: 0 18px 44px rgba(0, 0, 0, 0.55);
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: radial-gradient(circle at top right, #1b2430 0%, #0f1318 55%);
    color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, Helvetica, Arial, sans-serif;
    line-height: 1.45;
    -webkit-font-smoothing: antialiased;
  }
  button, input, select {
    font: inherit;
    color: inherit;
  }
  code {
    background: rgba(255, 255, 255, 0.08);
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 5px;
    padding: 1px 5px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.82em;
    color: #fde68a;
  }
  .wrap {
    max-width: 1360px;
    margin: 0 auto;
    padding: 16px 18px 64px;
  }

  /* Compact top header */
  .hero {
    background: linear-gradient(135deg, #19212c 0%, #141920 100%);
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 14px 16px;
    box-shadow: var(--shadow);
    margin-bottom: 12px;
  }
  .hero-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .hero h1 {
    margin: 0;
    font-size: 1.25rem;
    letter-spacing: -0.01em;
    color: #f8fafc;
  }
  .hero-controls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
  }

  /* Equal-width segmented groups */
  .eq-grid-3 {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 4px;
  }
  .eq-grid-6 {
    display: grid;
    grid-template-columns: repeat(6, minmax(0, 1fr));
    gap: 5px;
  }
  .eq-grid-ages {
    display: grid;
    grid-template-columns: repeat(var(--age-cols, 12), minmax(0, 1fr));
    gap: 5px;
  }
  .seg-wrap {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 3px;
  }
  .variant-tabs {
    min-width: 240px;
  }
  .drawer-tabs {
    min-width: 318px;
  }
  .view-tabs {
    min-width: 282px;
  }

  .seg-btn {
    border: none;
    background: transparent;
    padding: 6px 8px;
    border-radius: 7px;
    font-size: 0.82rem;
    font-weight: 600;
    color: var(--muted);
    cursor: pointer;
    text-align: center;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    transition: background 0.12s, color 0.12s, box-shadow 0.12s;
  }
  .seg-btn:hover {
    color: var(--text);
    background: rgba(255, 255, 255, 0.05);
  }
  .seg-btn.active {
    background: var(--bg-soft);
    color: #fff;
    box-shadow: inset 0 0 0 1px rgba(229, 178, 72, 0.7);
  }
  .seg-btn.has-warn {
    color: #fde68a;
  }
  .seg-btn.has-warn.active {
    box-shadow: inset 0 0 0 1px rgba(245, 158, 11, 0.75);
  }
  .variant-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    flex-shrink: 0;
    background: #475569;
  }
  .variant-dot.loaded {
    background: var(--pos);
  }

  /* Collapsible top drawers (closed by default) */
  .drawer-panel {
    margin-top: 12px;
    padding: 14px 16px;
    background: rgba(15, 19, 24, 0.72);
    border: 1px solid var(--border);
    border-radius: 12px;
    display: none;
  }
  .drawer-panel.open {
    display: block;
  }
  .drawer-panel h2 {
    margin: 0 0 10px;
    font-size: 0.96rem;
    color: #fbd379;
    letter-spacing: 0.01em;
  }
  .guide-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(290px, 1fr));
    gap: 14px;
  }
  .guide-card {
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: 11px;
    padding: 12px 14px;
    font-size: 0.85rem;
    color: #d6dde6;
  }
  .guide-card h3 {
    margin: 0 0 8px;
    font-size: 0.86rem;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: #fbd379;
  }
  .guide-card p {
    margin: 0 0 8px;
    color: #cbd5e1;
  }
  .guide-card p:last-child {
    margin-bottom: 0;
  }
  .guide-card ul {
    margin: 0;
    padding-left: 17px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .guide-card li {
    color: #cbd5e1;
  }
  .guide-card strong {
    color: #f8fafc;
  }

  .meta-top-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 10px;
  }
  .meta-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(145px, 1fr));
    gap: 9px;
  }
  .meta-card {
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 8px 11px;
  }
  .meta-label {
    font-size: 0.71rem;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--muted);
  }
  .meta-val {
    font-size: 0.96rem;
    font-weight: 700;
    margin-top: 2px;
    color: #f8fafc;
  }

  .btn {
    background: var(--bg-soft);
    border: 1px solid var(--border);
    border-radius: 9px;
    padding: 7px 12px;
    font-size: 0.83rem;
    font-weight: 600;
    cursor: pointer;
    transition: background 0.14s, border-color 0.14s, transform 0.08s;
  }
  .btn:hover {
    background: #2b3544;
    border-color: #455366;
  }
  .btn:active { transform: translateY(1px); }
  .btn-accent {
    background: rgba(229, 178, 72, 0.16);
    border-color: rgba(229, 178, 72, 0.5);
    color: #fbd379;
  }
  .btn-accent:hover {
    background: rgba(229, 178, 72, 0.24);
  }

  .warnings-box {
    background: var(--warn-bg);
    border: 1px solid var(--warn-border);
    border-radius: 10px;
    padding: 10px 14px;
    font-size: 0.86rem;
    color: #fde68a;
  }
  .warnings-box ul {
    margin: 4px 0 0 18px;
    padding: 0;
  }
  .warnings-empty {
    font-size: 0.86rem;
    color: var(--muted);
  }

  /* Controls toolbar */
  .toolbar {
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 11px 14px;
    margin-bottom: 14px;
    display: flex;
    flex-direction: column;
    gap: 9px;
    position: sticky;
    top: 8px;
    z-index: 20;
    backdrop-filter: blur(8px);
    box-shadow: 0 10px 26px rgba(0, 0, 0, 0.35);
  }
  .toolbar-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
  }
  .search-input {
    flex: 1 1 220px;
    min-width: 180px;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 9px;
    padding: 7px 11px;
    font-size: 0.86rem;
    outline: none;
  }
  .search-input:focus {
    border-color: var(--accent);
  }
  .sort-select {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 9px;
    padding: 7px 10px;
    font-size: 0.83rem;
    cursor: pointer;
    min-width: 175px;
  }
  .filter-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }
  .filter-section {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .filter-section.ages-section {
    flex: 1 1 430px;
  }
  .filter-section.colors-section {
    flex: 0 0 262px;
  }
  .filter-label {
    font-size: 0.74rem;
    color: var(--muted);
    text-transform: uppercase;
    letter-spacing: 0.05em;
    flex-shrink: 0;
  }
  .eq-grid-ages,
  .eq-grid-6 {
    width: 100%;
  }
  .pill {
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--muted);
    border-radius: 9px;
    height: 30px;
    padding: 0 6px;
    font-size: 0.8rem;
    font-weight: 700;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    white-space: nowrap;
    transition: all 0.12s;
  }
  .pill:hover {
    border-color: #4d5d73;
    color: var(--text);
  }
  .pill.active {
    background: #2b3646;
    border-color: var(--accent);
    color: #fff;
  }
  .pill.color-pill {
    padding: 0;
  }

  /* Empty variant state */
  .empty-variant {
    background: var(--bg-elev);
    border: 1px dashed #425066;
    border-radius: 14px;
    padding: 40px 24px;
    text-align: center;
  }
  .empty-variant h2 {
    margin: 0 0 8px;
    font-size: 1.15rem;
    color: #f8fafc;
  }
  .empty-variant p {
    margin: 0 auto 14px;
    max-width: 620px;
    color: var(--muted);
    font-size: 0.9rem;
  }
  .empty-cmd {
    display: inline-block;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 9px;
    padding: 10px 14px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 0.82rem;
    color: #fde68a;
    max-width: 100%;
    overflow-x: auto;
    white-space: nowrap;
  }

  /* Age section & tables */
  .age-section {
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: 14px;
    margin-bottom: 16px;
    overflow: hidden;
  }
  .age-header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 12px 16px;
    background: linear-gradient(90deg, rgba(255,255,255,0.03), transparent);
    border-bottom: 1px solid var(--border);
    cursor: pointer;
    user-select: none;
  }
  .age-title {
    display: flex;
    align-items: center;
    gap: 10px;
    font-weight: 700;
    font-size: 1.02rem;
  }
  .age-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 26px;
    height: 24px;
    padding: 0 7px;
    border-radius: 6px;
    background: #2a3444;
    border: 1px solid #485870;
    font-weight: 800;
    font-size: 0.82rem;
    color: #fbd379;
  }
  .age-stats {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    font-size: 0.8rem;
    color: var(--muted);
  }
  .table-scroll {
    width: 100%;
    overflow-x: auto;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 0.86rem;
  }
  th {
    text-align: left;
    padding: 9px 11px;
    font-size: 0.74rem;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--muted);
    background: rgba(15, 19, 24, 0.45);
    border-bottom: 1px solid var(--border);
    white-space: nowrap;
    cursor: pointer;
    user-select: none;
  }
  th:hover { color: #fff; }
  th.num, td.num { text-align: right; font-variant-numeric: tabular-nums; }
  td {
    padding: 9px 11px;
    border-bottom: 1px solid rgba(46, 56, 70, 0.55);
    vertical-align: middle;
  }
  tr.card-row {
    cursor: pointer;
    transition: background 0.1s;
  }
  tr.card-row:hover {
    background: rgba(255, 255, 255, 0.045);
  }
  tr.card-row:last-child td {
    border-bottom: none;
  }

  .card-trigger {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    text-align: left;
    background: none;
    border: none;
    padding: 0;
    cursor: pointer;
    color: #f8fafc;
    font-weight: 700;
  }
  .card-trigger:hover .card-name-txt {
    text-decoration: underline;
    color: #fbd379;
  }
  .color-dot {
    width: 11px;
    height: 11px;
    border-radius: 3px;
    flex-shrink: 0;
    border: 1px solid rgba(255,255,255,0.45);
  }
  .icon-row-mini {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    vertical-align: middle;
  }
  .sig-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 8px;
    border-radius: 999px;
    font-weight: 700;
    font-size: 0.81rem;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .sig-pos { background: var(--pos-bg); color: var(--pos); border: 1px solid rgba(52, 211, 153, 0.35); }
  .sig-neg { background: var(--neg-bg); color: var(--neg); border: 1px solid rgba(251, 113, 133, 0.35); }
  .sig-neutral { background: var(--neutral-bg); color: #cbd5e1; border: 1px solid rgba(148, 163, 184, 0.25); }

  /* Diverging CI bar */
  .ci-bar-wrap {
    position: relative;
    width: 136px;
    height: 16px;
    background: #10151c;
    border: 1px solid #2b3544;
    border-radius: 999px;
    overflow: hidden;
  }
  .ci-zero {
    position: absolute;
    left: 50%;
    top: 0;
    bottom: 0;
    width: 1px;
    background: rgba(255, 255, 255, 0.28);
  }
  .ci-whisker {
    position: absolute;
    top: 7px;
    height: 2px;
    background: rgba(255, 255, 255, 0.45);
  }
  .ci-point {
    position: absolute;
    top: 4px;
    width: 8px;
    height: 8px;
    margin-left: -4px;
    border-radius: 50%;
    border: 1px solid #0f1318;
  }

  /* Visual Card Grid */
  .card-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(265px, 1fr));
    gap: 14px;
  }
  .grid-item {
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 10px;
    cursor: pointer;
    transition: transform 0.12s, border-color 0.12s, box-shadow 0.12s;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .grid-item:hover {
    transform: translateY(-2px);
    border-color: var(--accent);
    box-shadow: 0 12px 26px rgba(0,0,0,0.45);
  }
  .grid-stat-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    font-size: 0.8rem;
  }

  /* Authentic Innovation 4E Card Mockup */
  .inno-card {
    border-radius: 12px;
    border: 2px solid var(--c-border);
    background: var(--c-bg);
    color: #fff;
    overflow: hidden;
    box-shadow: 0 10px 24px rgba(0,0,0,0.42);
    display: flex;
    flex-direction: column;
  }
  .inno-card.compact .inno-body {
    font-size: 0.75rem;
    padding: 7px 8px;
    min-height: 98px;
  }
  .inno-head {
    background: var(--c-header);
    padding: 7px 9px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    border-bottom: 1px solid rgba(255,255,255,0.18);
  }
  .inno-head-left {
    display: flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
  }
  .inno-title-wrap {
    min-width: 0;
  }
  .inno-name {
    font-weight: 800;
    font-size: 0.92rem;
    letter-spacing: 0.02em;
    line-height: 1.15;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .inno-color-sub {
    display: flex;
    align-items: center;
    gap: 4px;
    font-size: 0.68rem;
    opacity: 0.88;
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }
  .inno-age-pill {
    flex-shrink: 0;
    min-width: 28px;
    height: 28px;
    padding: 0 7px;
    border-radius: 7px;
    background: #f5efe2;
    color: var(--c-badge-text);
    border: 1.5px solid #1f1a17;
    font-weight: 900;
    font-size: 0.9rem;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .inno-body {
    background: #f5efe2;
    color: #1f1a17;
    padding: 10px 11px;
    font-size: 0.82rem;
    line-height: 1.38;
    display: flex;
    flex-direction: column;
    gap: 7px;
    flex: 1;
  }
  .inno-ability {
    display: flex;
    align-items: flex-start;
    gap: 7px;
    padding: 5px 7px;
    border-radius: 7px;
    background: rgba(255, 255, 255, 0.58);
    border: 1px solid rgba(31, 26, 23, 0.12);
  }
  .inno-ability.is-demand {
    background: #fce7e4;
    border-color: rgba(142, 41, 32, 0.35);
  }
  .demand-tag {
    display: inline-block;
    font-size: 0.65rem;
    font-weight: 800;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    background: #8e2920;
    color: #fff;
    padding: 1px 5px;
    border-radius: 4px;
    margin-right: 4px;
    vertical-align: middle;
  }
  .inline-age-chip {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 17px;
    height: 17px;
    padding: 0 4px;
    border-radius: 4px;
    background: #1f1a17;
    color: #f5efe2;
    font-weight: 800;
    font-size: 0.72rem;
    vertical-align: text-bottom;
  }
  .inline-icon {
    display: inline-flex;
    vertical-align: -3px;
    margin: 0 1px;
  }
  .inno-foot {
    background: var(--c-header);
    padding: 6px 10px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    border-top: 1px solid rgba(255,255,255,0.18);
  }

  /* Hover popover (desktop mouse only) */
  .hover-popover {
    position: fixed;
    z-index: 90;
    width: 335px;
    max-width: calc(100vw - 20px);
    pointer-events: none;
    display: none;
    filter: drop-shadow(0 20px 38px rgba(0,0,0,0.72));
  }
  .hover-popover.open { display: block; }
  .hover-stats-strip {
    margin-top: 6px;
    background: #141920;
    border: 1px solid #394659;
    border-radius: 10px;
    padding: 7px 10px;
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 6px;
    font-size: 0.75rem;
    color: #e2e8f0;
  }
  .hover-stats-strip strong {
    display: block;
    font-size: 0.84rem;
    color: #fff;
  }

  /* Pinned click/tap modal */
  .modal-backdrop {
    position: fixed;
    inset: 0;
    z-index: 100;
    background: rgba(6, 9, 13, 0.76);
    backdrop-filter: blur(4px);
    display: none;
    align-items: center;
    justify-content: center;
    padding: 16px;
  }
  .modal-backdrop.open { display: flex; }
  .modal-panel {
    width: 100%;
    max-width: 920px;
    max-height: calc(100vh - 32px);
    overflow-y: auto;
    background: var(--bg-elev);
    border: 1px solid #3c4a5e;
    border-radius: 16px;
    box-shadow: var(--shadow);
    padding: 18px 20px;
  }
  .modal-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 14px;
    padding-bottom: 10px;
    border-bottom: 1px solid var(--border);
  }
  .modal-head h2 {
    margin: 0;
    font-size: 1.12rem;
  }
  .modal-close {
    width: 34px;
    height: 34px;
    border-radius: 9px;
    border: 1px solid var(--border);
    background: var(--bg-soft);
    font-size: 1.25rem;
    line-height: 1;
    cursor: pointer;
  }
  .modal-close:hover { background: #334052; }
  .modal-body-grid {
    display: grid;
    grid-template-columns: 320px 1fr;
    gap: 18px;
    align-items: start;
  }
  .kpi-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(122px, 1fr));
    gap: 9px;
    margin-bottom: 14px;
  }
  .kpi-box {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 8px 10px;
  }
  .kpi-label {
    font-size: 0.71rem;
    color: var(--muted);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .kpi-value {
    font-size: 1rem;
    font-weight: 700;
    margin-top: 2px;
  }
  .h2h-cols {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
  }
  .h2h-box {
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 11px;
    padding: 10px 12px;
  }
  .h2h-box h3 {
    margin: 0 0 8px;
    font-size: 0.84rem;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--muted);
  }
  .h2h-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 5px 0;
    border-bottom: 1px solid rgba(46, 56, 70, 0.45);
    font-size: 0.83rem;
  }
  .h2h-item:last-child { border-bottom: none; }
  .h2h-link {
    background: none;
    border: none;
    padding: 0;
    color: #93c5fd;
    font-weight: 600;
    cursor: pointer;
    text-align: left;
  }
  .h2h-link:hover {
    text-decoration: underline;
    color: #fbd379;
  }
  .empty-state {
    padding: 36px 18px;
    text-align: center;
    color: var(--muted);
    background: var(--bg-elev);
    border: 1px solid var(--border);
    border-radius: 14px;
  }

  @media (max-width: 780px) {
    .hero-controls { width: 100%; }
    .variant-tabs, .drawer-tabs, .view-tabs { width: 100%; min-width: 0; }
    .filter-section.ages-section { flex: 1 1 100%; }
    .filter-section.colors-section { flex: 1 1 100%; }
    .eq-grid-ages { grid-template-columns: repeat(6, minmax(0, 1fr)); }
    .modal-body-grid { grid-template-columns: 1fr; }
    .toolbar { position: static; }
  }
  @media (max-width: 600px) {
    .h2h-cols { grid-template-columns: 1fr; }
  }
</style>
</head>
<body>
<div class="wrap">
  <header class="hero">
    <div class="hero-bar">
      <h1>Innovation 4E — Card Power Rankings</h1>
      <div class="hero-controls">
        <div class="seg-wrap eq-grid-3 variant-tabs" role="tablist" aria-label="Game mode" id="variant-tabs">
          <button type="button" class="seg-btn" data-variant="1v1"><span class="variant-dot" data-vdot="1v1"></span>1v1</button>
          <button type="button" class="seg-btn" data-variant="1v1v1"><span class="variant-dot" data-vdot="1v1v1"></span>1v1v1</button>
          <button type="button" class="seg-btn" data-variant="2v2"><span class="variant-dot" data-vdot="2v2"></span>2v2</button>
        </div>
        <div class="seg-wrap eq-grid-3 drawer-tabs" aria-label="Info panels" id="drawer-tabs">
          <button type="button" class="seg-btn" data-drawer="guide">Guide &amp; Method</button>
          <button type="button" class="seg-btn" data-drawer="settings">Run Info</button>
          <button type="button" class="seg-btn" data-drawer="warnings" id="btn-drawer-warnings">Warnings</button>
        </div>
      </div>
    </div>

    <section class="drawer-panel" id="drawer-guide" aria-label="Methodology and interpretation guide">
      <h2>Methodology, Features &amp; How to Read These Rankings</h2>
      <div class="guide-grid">
        <div class="guide-card">
          <h3>Methodology: Paired-Seed Counterfactual Swaps</h3>
          <p>
            Naive self-play stats (such as &ldquo;win rate when melded&rdquo; or &ldquo;win rate when drawn&rdquo;) are distorted by selection bias:
            players meld situational cards only when they are already good, and only draw high Ages when ahead in tempo.
          </p>
          <ul>
            <li><strong>Phase 1 — Snapshot Bank:</strong> For <strong>Age 1</strong>, Turn-0 opening hands are captured before the simultaneous setup meld. For <strong>Ages 2&ndash;11</strong>, real self-play games are sampled right before a player draws from an untouched supply deck. A tracker prunes any card that ever left its deck (even if later returned) so swaps only touch unseen cards.</li>
            <li><strong>Phase 2 — Symmetric A/B Swaps:</strong> Each trial clones a snapshot into <strong>Branch A</strong> and <strong>Branch B</strong>. Card A is swapped into the focal slot in Branch A, and Card B in Branch B, moving displaced cards symmetrically so all 115 cards remain conserved in identical positions elsewhere.</li>
            <li><strong>Common Random Numbers:</strong> Both branches are played to completion by the same AI using the <strong>exact same RNG seed</strong>, cancelling out future luck. Pairing is balanced within each Age so rare cards receive the same sample count as common ones.</li>
          </ul>
        </div>
        <div class="guide-card">
          <h3>Views &amp; Features</h3>
          <ul>
            <li><strong>By Age:</strong> Separates cards by Age (1&ndash;11) with per-Age snapshot counts, decisive flip rates, and average turn number. This is the fairest view because Age-1 cards influence far more turns than Age-10 finishers.</li>
            <li><strong>Global:</strong> Combines every evaluated card across all Ages into a single sortable leaderboard.</li>
            <li><strong>Card Grid:</strong> Visual gallery of authentic Innovation 4E cards colored by suit with Age rank, global rank, and Causal &Delta;WR badges.</li>
            <li><strong>Filters &amp; Card Inspector:</strong> Filter by Age, suit color shape, or search text (matches card name, ID, icons, or ability text). Click or tap any card to pin its full inspector, 95% confidence band, and interactive within-Age head-to-head matchups (click any opponent card to jump straight to it).</li>
            <li><strong>Mode Tabs (1v1 / 1v1v1 / 2v2):</strong> Switch between game variants stored inside this report file. Empty tabs show the exact command to generate and merge that variant into this same HTML.</li>
          </ul>
        </div>
        <div class="guide-card">
          <h3>Interpretation &amp; What &Delta;WR Means</h3>
          <ul>
            <li><strong>Causal &Delta;WR (On Draw / Opening Deal):</strong> The average change in win probability <strong>when you receive this card into your hand</strong> (from the opening deal in Age 1 setup, or from drawing it in Ages 2&ndash;11) &mdash; <strong>whether or not the AI melds or activates it</strong> &mdash; compared directly against receiving another random card of the same Age in the exact same board state. For example, <code>+10.0%</code> means drawing/being dealt this card raises your win chance by 10 percentage points over an average same-Age replacement.</li>
            <li><strong>&plusmn;95% CI &amp; Colors:</strong> 95% confidence band around Causal &Delta;WR. Green means the lower bound is above <code>0%</code> (reliably strong); rose means the upper bound is below <code>0%</code> (reliably weak); slate overlaps <code>0%</code> (needs more pairs to be conclusive).</li>
            <li><strong>Age Elo:</strong> Regularized Bradley-Terry rating fitted within that Age (centered at <code>1500</code>), adjusting for which rivals each card faced.</li>
            <li><strong>Flips (+W / &minus;L / =T):</strong> Paired branch outcomes: <code>+W</code> flipped a loss into a win, <code>&minus;L</code> flipped a win into a loss, <code>=T</code> produced the same outcome in both branches.</li>
            <li><strong>Raw WR:</strong> Unpaired win rate across this card&rsquo;s branches (affected by mid-game board state, which Causal &Delta;WR cancels out).</li>
            <li><strong>Meld % &amp; Dogmas:</strong> How often the AI melded the card after receiving it, and average Dogma activations per branch &mdash; separates core engines from situational cards or scoring fodder.</li>
          </ul>
        </div>
      </div>
    </section>

    <section class="drawer-panel" id="drawer-settings" aria-label="Run settings">
      <div class="meta-top-row">
        <h2 style="margin:0;">Run Settings</h2>
        <button type="button" class="btn btn-accent" id="btn-download-json">Download JSON</button>
      </div>
      <div class="meta-grid" id="meta-grid"></div>
    </section>

    <section class="drawer-panel" id="drawer-warnings" aria-label="Warnings">
      <h2>Warnings</h2>
      <div id="warnings-container"></div>
    </section>
  </header>

  <section class="toolbar" id="toolbar">
    <div class="toolbar-row">
      <div class="seg-wrap eq-grid-3 view-tabs" role="tablist" aria-label="View mode">
        <button type="button" class="seg-btn active" data-tab="by-age">By Age</button>
        <button type="button" class="seg-btn" data-tab="global">Global</button>
        <button type="button" class="seg-btn" data-tab="grid">Card Grid</button>
      </div>
      <input type="search" id="search-input" class="search-input" placeholder="Search card name, ability text, or icon..." />
      <select id="sort-select" class="sort-select" aria-label="Sort cards">
        <option value="causalDeltaWR">Sort: Causal &Delta;WR</option>
        <option value="btElo">Sort: Age Elo</option>
        <option value="decisiveWR">Sort: Decisive Flip WR</option>
        <option value="rawBranchWR">Sort: Raw WR</option>
        <option value="meldRate">Sort: Meld Rate</option>
        <option value="avgDogmaUses">Sort: Avg Dogmas</option>
        <option value="age">Sort: Age</option>
        <option value="name">Sort: Card Name</option>
      </select>
    </div>
    <div class="filter-bar">
      <div class="filter-section ages-section">
        <span class="filter-label">Age</span>
        <div class="eq-grid-ages" id="age-filters"></div>
      </div>
      <div class="filter-section colors-section">
        <span class="filter-label">Color</span>
        <div class="eq-grid-6" id="color-filters"></div>
      </div>
    </div>
  </section>

  <main id="main-content"></main>
</div>

<div class="hover-popover" id="hover-popover" aria-hidden="true"></div>

<div class="modal-backdrop" id="inspector-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
  <div class="modal-panel">
    <div class="modal-head">
      <h2 id="modal-title">Card Inspector</h2>
      <button type="button" class="modal-close" id="modal-close" aria-label="Close inspector">&times;</button>
    </div>
    <div id="modal-content"></div>
  </div>
</div>

<script id="card-ranking-data" type="application/json">${embeddedJson}</script>
<script>
(function () {
  'use strict';

  var ALL_VARIANTS = ['1v1', '1v1v1', '2v2'];
  var rawPayload = JSON.parse(document.getElementById('card-ranking-data').textContent);
  var bundle = (rawPayload && rawPayload.schema === 'multi_variant_v1')
    ? rawPayload
    : {
        schema: 'multi_variant_v1',
        defaultVariant: rawPayload.variant,
        variants: (function () { var m = {}; m[rawPayload.variant] = rawPayload; return m; })()
      };

  var COLOR_THEMES = {
    red:    { bg: '#8E2920', header: '#6B1C15', border: '#C95A4E', badgeText: '#6B1C15', label: 'Red' },
    yellow: { bg: '#B87B14', header: '#8B5B0A', border: '#E5B248', badgeText: '#784E06', label: 'Yellow' },
    green:  { bg: '#235B34', header: '#174224', border: '#4E9964', badgeText: '#174224', label: 'Green' },
    blue:   { bg: '#1E4E79', header: '#153858', border: '#538CC2', badgeText: '#153858', label: 'Blue' },
    purple: { bg: '#553368', header: '#3D224C', border: '#9367AC', badgeText: '#3D224C', label: 'Purple' }
  };

  function svgIcon(slot, size) {
    var s = size || 20;
    var head = '<svg width="' + s + '" height="' + s + '" viewBox="0 0 24 24" shape-rendering="geometricPrecision" aria-hidden="true">';
    switch (slot) {
      case 'tower':
        return head + '<rect x="2" y="2" width="20" height="20" rx="3" fill="#4A2D28" stroke="#1F1A17" stroke-width="1.5"/><path d="M5.5 19.5V9.5H5V5.5H8V7.5H10.5V5.5H13.5V7.5H16V5.5H19V9.5H18.5V19.5H14.5V14.8C14.5 13.4 13.4 12.3 12 12.3C10.6 12.3 9.5 13.4 9.5 14.8V19.5H5.5Z" fill="#F0E5CF" stroke="#1F1A17" stroke-width="1.15" stroke-linejoin="round"/><rect x="6.5" y="10" width="11" height="1.2" fill="#4A2D28"/></svg>';
      case 'crown':
        return head + '<rect x="2" y="2" width="20" height="20" rx="3" fill="#7D560A" stroke="#1F1A17" stroke-width="1.5"/><path d="M4.5 16.5L5.8 8.2L9.8 12.2L12 5.8L14.2 12.2L18.2 8.2L19.5 16.5H4.5Z" fill="#F8CE4E" stroke="#1F1A17" stroke-width="1.2" stroke-linejoin="round"/><rect x="5" y="17.2" width="14" height="2.3" rx="0.6" fill="#F8CE4E" stroke="#1F1A17" stroke-width="1"/></svg>';
      case 'leaf':
        return head + '<rect x="2" y="2" width="20" height="20" rx="3" fill="#184726" stroke="#1F1A17" stroke-width="1.5"/><path d="M17.5 6.5C11 6.5 6.5 10.5 6.5 17C13 17 17.5 13 17.5 6.5Z" fill="#7CC76E" stroke="#1F1A17" stroke-width="1.2" stroke-linejoin="round"/><path d="M6.5 17.5L14.5 9.5" stroke="#184726" stroke-width="1.4" stroke-linecap="round"/></svg>';
      case 'lightbulb':
        return head + '<rect x="2" y="2" width="20" height="20" rx="3" fill="#4B345E" stroke="#1F1A17" stroke-width="1.5"/><path d="M12 5C9.2 5 7 7.1 7 9.8C7 11.7 8.1 13.3 9.5 14.3V16H14.5V14.3C15.9 13.3 17 11.7 17 9.8C17 7.1 14.8 5 12 5Z" fill="#F7EAD9" stroke="#1F1A17" stroke-width="1.1"/><rect x="9.5" y="16.8" width="5" height="2.2" rx="0.8" fill="#D5B88E" stroke="#1F1A17" stroke-width="0.9"/></svg>';
      case 'factory':
        return head + '<rect x="2" y="2" width="20" height="20" rx="3" fill="#63261F" stroke="#1F1A17" stroke-width="1.5"/><path d="M4.5 18.8V10.5L8.8 13.3V10.5L13.1 13.3V10.5L16.2 12.5V5.2H19.3V18.8H4.5Z" fill="#E58574" stroke="#1F1A17" stroke-width="1.15" stroke-linejoin="round"/></svg>';
      case 'clock':
        return head + '<rect x="2" y="2" width="20" height="20" rx="3" fill="#173A5C" stroke="#1F1A17" stroke-width="1.5"/><circle cx="12" cy="12" r="6.2" fill="#DCECF9" stroke="#1F1A17" stroke-width="1.2"/><path d="M12 8.2V12L14.8 13.6" stroke="#173A5C" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      case 'persona':
        return head + '<rect x="2" y="2" width="20" height="20" rx="3" fill="#1F5B8E" stroke="#1F1A17" stroke-width="1.5"/><circle cx="12" cy="8.5" r="3" fill="#F5EFE2" stroke="#1F1A17" stroke-width="1.1"/><path d="M6.8 18.5C7.3 15 9.4 13.2 12 13.2C14.6 13.2 16.7 15 17.2 18.5H6.8Z" fill="#F5EFE2" stroke="#1F1A17" stroke-width="1.1" stroke-linejoin="round"/></svg>';
      default:
        return head + '<polygon points="12,3 20,7.5 20,16.5 12,21 4,16.5 4,7.5" fill="#2E2620" stroke="#D9C7A3" stroke-width="1.5"/></svg>';
    }
  }

  function colorShapeSvg(color, size) {
    var s = size || 14;
    var t = COLOR_THEMES[color] || COLOR_THEMES.red;
    var h = '<svg width="' + s + '" height="' + s + '" viewBox="0 0 16 16" aria-hidden="true">';
    if (color === 'red') return h + '<polygon points="5,1 11,1 15,5 15,11 11,15 5,15 1,11 1,5" fill="' + t.bg + '" stroke="#F5EFE2" stroke-width="1.2"/></svg>';
    if (color === 'yellow') return h + '<polygon points="8,1 10,5 15,4 12,8 15,12 10,11 8,15 6,11 1,12 4,8 1,4 6,5" fill="' + t.bg + '" stroke="#F5EFE2" stroke-width="1.1"/></svg>';
    if (color === 'green') return h + '<rect x="2" y="2" width="12" height="12" rx="1.5" fill="' + t.bg + '" stroke="#F5EFE2" stroke-width="1.2"/></svg>';
    if (color === 'blue') return h + '<circle cx="8" cy="8" r="6" fill="' + t.bg + '" stroke="#F5EFE2" stroke-width="1.2"/></svg>';
    return h + '<polygon points="8,1 15,8 8,15 1,8" fill="' + t.bg + '" stroke="#F5EFE2" stroke-width="1.2"/></svg>';
  }

  function esc(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatAbilityText(raw) {
    var html = esc(raw);
    html = html.replace(/\\{\\{(tower|crown|leaf|lightbulb|factory|clock|persona|hexagon)\\}\\}/g, function (_, icon) {
      return '<span class="inline-icon" title="' + icon + '">' + svgIcon(icon, 16) + '</span>';
    });
    html = html.replace(/\\[(\\d+)\\]/g, function (_, age) {
      return '<span class="inline-age-chip">' + age + '</span>';
    });
    return html;
  }

  function renderInnoCard(def, compact) {
    var theme = COLOR_THEMES[def.color] || COLOR_THEMES.red;
    var styleVars = '--c-bg:' + theme.bg + ';--c-header:' + theme.header + ';--c-border:' + theme.border + ';--c-badge-text:' + theme.badgeText + ';';
    var abilitiesHtml = (def.abilities || []).map(function (ab) {
      return '<div class="inno-ability' + (ab.isDemand ? ' is-demand' : '') + '">' +
        '<span style="flex-shrink:0;margin-top:1px;">' + svgIcon(ab.icon, compact ? 15 : 18) + '</span>' +
        '<div>' + (ab.isDemand ? '<span class="demand-tag">Demand</span>' : '') + formatAbilityText(ab.text) + '</div>' +
      '</div>';
    }).join('');
    if (!abilitiesHtml) {
      abilitiesHtml = '<div class="inno-ability"><em>No dogma abilities.</em></div>';
    }

    return '<div class="inno-card' + (compact ? ' compact' : '') + '" style="' + styleVars + '">' +
      '<div class="inno-head">' +
        '<div class="inno-head-left">' +
          svgIcon(def.icons.tl, compact ? 22 : 26) +
          '<div class="inno-title-wrap">' +
            '<div class="inno-name" title="' + esc(def.name) + '">' + esc(def.name) + '</div>' +
            '<div class="inno-color-sub">' + colorShapeSvg(def.color, 11) + '<span>' + theme.label + ' &middot; ' + esc(def.id) + '</span></div>' +
          '</div>' +
        '</div>' +
        '<div class="inno-age-pill">' + def.age + '</div>' +
      '</div>' +
      '<div class="inno-body">' + abilitiesHtml + '</div>' +
      '<div class="inno-foot">' +
        svgIcon(def.icons.bl, compact ? 20 : 24) +
        svgIcon(def.icons.bc, compact ? 20 : 24) +
        svgIcon(def.icons.br, compact ? 20 : 24) +
      '</div>' +
    '</div>';
  }

  function fmtSignedPct(v) {
    var pct = (v * 100).toFixed(1);
    return (v >= 0 ? '+' : '') + pct + '%';
  }
  function fmtPct(v) { return (v * 100).toFixed(1) + '%'; }
  function decisiveWinRate(c) {
    var dec = c.decisiveWins + c.decisiveLosses;
    return dec > 0 ? c.decisiveWins / dec : 0.5;
  }
  function sigClass(c) {
    if (c.causalDeltaWR - c.ci95 > 0.0001) return 'sig-pos';
    if (c.causalDeltaWR + c.ci95 < -0.0001) return 'sig-neg';
    return 'sig-neutral';
  }
  function renderCiBar(c) {
    var maxSpan = 0.5;
    function toPct(val) {
      var clamped = Math.max(-maxSpan, Math.min(maxSpan, val));
      return ((clamped / maxSpan) * 50 + 50).toFixed(2);
    }
    var lo = Number(toPct(c.causalDeltaWR - c.ci95));
    var hi = Number(toPct(c.causalDeltaWR + c.ci95));
    var mid = Number(toPct(c.causalDeltaWR));
    var cls = sigClass(c);
    var dotColor = cls === 'sig-pos' ? '#34d399' : cls === 'sig-neg' ? '#fb7185' : '#94a3b8';
    return '<div class="ci-bar-wrap" title="' + fmtSignedPct(c.causalDeltaWR) + ' &plusmn; ' + fmtPct(c.ci95) + '">' +
      '<div class="ci-zero"></div>' +
      '<div class="ci-whisker" style="left:' + lo + '%;width:' + Math.max(1, hi - lo).toFixed(2) + '%;background:' + dotColor + ';"></div>' +
      '<div class="ci-point" style="left:' + mid + '%;background:' + dotColor + ';"></div>' +
    '</div>';
  }

  // App state (all drawers closed by default so only cards + toolbar show on load)
  var state = {
    variant: bundle.defaultVariant || '1v1',
    openDrawer: null,
    tab: 'by-age',
    ageFilter: 'all',
    colorFilter: 'all',
    search: '',
    sortBy: 'causalDeltaWR',
    sortDir: 'desc',
    collapsedAges: {}
  };

  var cardById = {};

  function getActiveReport() {
    return bundle.variants[state.variant] || null;
  }

  function rebuildCardIndex(report) {
    cardById = {};
    if (!report) return;
    report.allCards.forEach(function (c) { cardById[c.def.id] = c; });
  }

  function updateVariantTabs() {
    ALL_VARIANTS.forEach(function (v) {
      var btn = document.querySelector('[data-variant="' + v + '"]');
      var dot = document.querySelector('[data-vdot="' + v + '"]');
      if (btn) btn.classList.toggle('active', state.variant === v);
      if (dot) dot.classList.toggle('loaded', Boolean(bundle.variants[v]));
    });
  }

  function updateDrawers(report) {
    var warnCount = report && report.warnings ? report.warnings.length : 0;
    var warnBtn = document.getElementById('btn-drawer-warnings');
    warnBtn.textContent = warnCount > 0 ? 'Warnings (' + warnCount + ')' : 'Warnings';
    warnBtn.classList.toggle('has-warn', warnCount > 0);

    ['guide', 'settings', 'warnings'].forEach(function (name) {
      var panel = document.getElementById('drawer-' + name);
      var btn = document.querySelector('[data-drawer="' + name + '"]');
      var isOpen = state.openDrawer === name;
      if (panel) panel.classList.toggle('open', isOpen);
      if (btn) btn.classList.toggle('active', isOpen);
    });

    // Run Info (no dates, no elapsed time, no training timestamps)
    var metaGrid = document.getElementById('meta-grid');
    var downloadBtn = document.getElementById('btn-download-json');
    if (!report) {
      metaGrid.innerHTML = '<div class="meta-card"><div class="meta-label">Status</div><div class="meta-val">No data loaded for ' + esc(state.variant) + '</div></div>';
      downloadBtn.disabled = true;
      downloadBtn.style.opacity = '0.5';
    } else {
      downloadBtn.disabled = false;
      downloadBtn.style.opacity = '';
      var rolloutAiLabel = report.aiBackend + (report.temperature !== undefined ? ' (temp=' + report.temperature + ')' : '');
      var harvestAiLabel = report.harvestAIBackend + (report.harvestTemperature !== undefined ? ' (temp=' + report.harvestTemperature + ')' : '');
      var metaItems = [
        ['Variant', report.variant],
        ['Rollout AI', rolloutAiLabel],
        ['Harvest AI', harvestAiLabel],
        ['Ages Evaluated', report.ageSummaries.length ? report.ageSummaries.map(function (a) { return a.age; }).join(', ') : 'None'],
        ['Age-1 Source', report.age1Source],
        ['Pairs / Card', String(report.pairsPerCardTarget)],
        ['Paired Trials', report.totalPairs.toLocaleString()],
        ['Total Rollouts', report.totalRollouts.toLocaleString()],
        ['Harvest Games', report.harvestGamesPlayed.toLocaleString()],
        ['Base Seed', String(report.baseSeed)]
      ];
      metaGrid.innerHTML = metaItems.map(function (pair) {
        return '<div class="meta-card"><div class="meta-label">' + esc(pair[0]) + '</div><div class="meta-val">' + esc(pair[1]) + '</div></div>';
      }).join('');
    }

    // Warnings panel
    var warningsContainer = document.getElementById('warnings-container');
    if (report && report.warnings && report.warnings.length > 0) {
      warningsContainer.innerHTML =
        '<div class="warnings-box"><ul>' +
        report.warnings.map(function (w) { return '<li>' + esc(w) + '</li>'; }).join('') +
        '</ul></div>';
    } else if (report) {
      warningsContainer.innerHTML = '<div class="warnings-empty">No warnings for ' + esc(report.variant) + '.</div>';
    } else {
      warningsContainer.innerHTML = '<div class="warnings-empty">No data loaded for ' + esc(state.variant) + '.</div>';
    }
  }

  function renderFilterPills(report) {
    var ageFiltersEl = document.getElementById('age-filters');
    var evalAges = report ? report.ageSummaries.map(function (s) { return s.age; }) : [];
    if (state.ageFilter !== 'all' && evalAges.indexOf(Number(state.ageFilter)) === -1) {
      state.ageFilter = 'all';
    }
    var ageCols = Math.max(1, evalAges.length + 1);
    ageFiltersEl.style.setProperty('--age-cols', String(ageCols));
    ageFiltersEl.innerHTML =
      '<button type="button" class="pill' + (state.ageFilter === 'all' ? ' active' : '') + '" data-age="all">All</button>' +
      evalAges.map(function (a) {
        return '<button type="button" class="pill' + (String(a) === state.ageFilter ? ' active' : '') + '" data-age="' + a + '">' + a + '</button>';
      }).join('');

    var colorFiltersEl = document.getElementById('color-filters');
    colorFiltersEl.innerHTML =
      '<button type="button" class="pill' + (state.colorFilter === 'all' ? ' active' : '') + '" data-color="all" title="All colors" aria-label="All colors">All</button>' +
      ['red', 'yellow', 'green', 'blue', 'purple'].map(function (col) {
        var label = COLOR_THEMES[col].label;
        return '<button type="button" class="pill color-pill' + (state.colorFilter === col ? ' active' : '') + '" data-color="' + col + '" title="' + label + '" aria-label="' + label + '">' +
          colorShapeSvg(col, 16) +
        '</button>';
      }).join('');
  }

  document.getElementById('btn-download-json').addEventListener('click', function () {
    var report = getActiveReport();
    if (!report) return;
    var blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'card-rankings-' + report.variant + '-' + report.aiBackend + (report.temperature !== undefined ? '-t' + String(report.temperature).replace(/\./g, '_') : '') + '.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  });

  function matchesFilter(c) {
    if (state.ageFilter !== 'all' && String(c.def.age) !== state.ageFilter) return false;
    if (state.colorFilter !== 'all' && c.def.color !== state.colorFilter) return false;
    if (state.search.trim()) {
      var q = state.search.trim().toLowerCase();
      var text = (
        c.def.name + ' ' +
        c.def.id + ' ' +
        c.def.color + ' ' +
        c.def.icons.tl + ' ' + c.def.icons.bl + ' ' + c.def.icons.bc + ' ' + c.def.icons.br + ' ' +
        (c.def.abilities || []).map(function (ab) { return ab.text; }).join(' ')
      ).toLowerCase();
      if (text.indexOf(q) === -1) return false;
    }
    return true;
  }

  function sortCards(list) {
    var dir = state.sortDir === 'asc' ? 1 : -1;
    var key = state.sortBy;
    return list.slice().sort(function (a, b) {
      var diff = 0;
      if (key === 'name') diff = a.def.name.localeCompare(b.def.name);
      else if (key === 'age') diff = a.def.age - b.def.age;
      else if (key === 'decisiveWR') diff = decisiveWinRate(a) - decisiveWinRate(b);
      else diff = (a[key] || 0) - (b[key] || 0);
      if (Math.abs(diff) > 1e-12) return diff * dir;
      return (b.causalDeltaWR - a.causalDeltaWR) || a.def.name.localeCompare(b.def.name);
    });
  }

  function renderTableHeaders() {
    var cols = [
      ['ageRank', '#'],
      ['name', 'Card'],
      ['age', 'Age'],
      ['icons', 'Icons'],
      ['causalDeltaWR', 'Causal &Delta;WR (&plusmn;95% CI)'],
      ['ciBar', '95% CI'],
      ['btElo', 'Age Elo'],
      ['decisiveWR', 'Flips (+W / -L / =T)'],
      ['rawBranchWR', 'Raw WR'],
      ['meldRate', 'Meld %'],
      ['avgDogmaUses', 'Dogmas']
    ];
    return '<thead><tr>' + cols.map(function (col) {
      var k = col[0];
      var isNum = ['ageRank', 'age', 'causalDeltaWR', 'btElo', 'decisiveWR', 'rawBranchWR', 'meldRate', 'avgDogmaUses'].indexOf(k) !== -1;
      var arrow = state.sortBy === k ? (state.sortDir === 'asc' ? ' &uarr;' : ' &darr;') : '';
      return '<th class="' + (isNum ? 'num' : '') + '" data-sort="' + k + '">' + col[1] + arrow + '</th>';
    }).join('') + '</tr></thead>';
  }

  function renderCardRow(c, showOverallRank) {
    var rankNum = showOverallRank ? c.overallRank : c.ageRank;
    var theme = COLOR_THEMES[c.def.color] || COLOR_THEMES.red;
    var decWR = decisiveWinRate(c);
    var sigCls = sigClass(c);
    var iconsMini = '<span class="icon-row-mini">' +
      svgIcon(c.def.icons.tl, 16) +
      svgIcon(c.def.icons.bl, 16) +
      svgIcon(c.def.icons.bc, 16) +
      svgIcon(c.def.icons.br, 16) +
    '</span>';
    return '<tr class="card-row" data-card-id="' + esc(c.def.id) + '">' +
      '<td class="num"><strong>' + rankNum + '</strong></td>' +
      '<td><button type="button" class="card-trigger" data-card-id="' + esc(c.def.id) + '">' +
        '<span class="color-dot" style="background:' + theme.bg + ';"></span>' +
        '<span class="card-name-txt">' + esc(c.def.name) + '</span>' +
      '</button></td>' +
      '<td class="num">' + c.def.age + '</td>' +
      '<td>' + iconsMini + '</td>' +
      '<td class="num"><span class="sig-chip ' + sigCls + '">' + fmtSignedPct(c.causalDeltaWR) + ' &plusmn; ' + fmtPct(c.ci95) + '</span></td>' +
      '<td>' + renderCiBar(c) + '</td>' +
      '<td class="num"><strong>' + c.btElo.toFixed(0) + '</strong></td>' +
      '<td class="num"><span title="Decisive WR: ' + fmtPct(decWR) + '">+' + c.decisiveWins + ' / -' + c.decisiveLosses + ' / =' + c.ties + '</span></td>' +
      '<td class="num">' + fmtPct(c.rawBranchWR) + '</td>' +
      '<td class="num">' + fmtPct(c.meldRate) + '</td>' +
      '<td class="num">' + c.avgDogmaUses.toFixed(2) + '</td>' +
    '</tr>';
  }

  function renderMain() {
    var report = getActiveReport();
    rebuildCardIndex(report);
    updateVariantTabs();
    updateDrawers(report);
    renderFilterPills(report);

    var toolbar = document.getElementById('toolbar');
    var main = document.getElementById('main-content');

    if (!report) {
      toolbar.style.display = 'none';
      var ref = bundle.variants[bundle.defaultVariant];
      var aiFlag = ref ? ref.aiBackend : 'td_hard';
      var tempFlag = ref && ref.temperature !== undefined ? ' --temp ' + ref.temperature : '';
      var pairsFlag = ref ? ref.pairsPerCardTarget : 120;
      var snapsFlag = ref ? ref.snapshotsPerAgeTarget : 100;
      var outName = 'card-rankings-' + (ref ? ref.variant : '1v1') + '-' + aiFlag + (ref && ref.temperature !== undefined ? '-t' + String(ref.temperature).replace(/\./g, '_') : '') + '.html';
      var cmd = 'npm run rank:cards -- --variant ' + state.variant + ' --ai ' + aiFlag + tempFlag + ' --pairs ' + pairsFlag + ' --snapshots ' + snapsFlag + ' --out ' + outName + ' --checkpoint card-rankings-' + state.variant + '-' + aiFlag + '.ckpt.jsonl';
      main.innerHTML =
        '<div class="empty-variant">' +
          '<h2>No ' + esc(state.variant) + ' data in this report yet</h2>' +
          '<p>Generate ' + esc(state.variant) + ' rankings and merge them straight into this same HTML file as a new tab by pointing <code>--out</code> at this file (with a separate <code>--checkpoint</code>):</p>' +
          '<div class="empty-cmd">' + esc(cmd) + '</div>' +
        '</div>';
      return;
    }

    toolbar.style.display = '';
    if (state.tab === 'by-age') {
      var sections = report.ageSummaries.filter(function (s) {
        return state.ageFilter === 'all' || String(s.age) === state.ageFilter;
      }).map(function (summary) {
        var filtered = sortCards(summary.cards.filter(matchesFilter));
        if (filtered.length === 0) return '';
        var collapsed = Boolean(state.collapsedAges[state.variant + ':' + summary.age]);
        return '<section class="age-section">' +
          '<div class="age-header" data-toggle-age="' + summary.age + '">' +
            '<div class="age-title">' +
              '<span class="age-badge">' + summary.age + '</span>' +
              '<span>Age ' + summary.age + ': ' + esc(summary.ageName) + '</span>' +
              '<span style="font-size:0.8rem;color:var(--muted);font-weight:500;">(' + filtered.length + '/' + summary.cardCount + ' cards)</span>' +
            '</div>' +
            '<div class="age-stats">' +
              '<span>Snapshots: <strong>' + summary.snapshotCount + '</strong>' +
                (summary.setupSnapshotCount > 0 ? ' (' + summary.setupSnapshotCount + ' setup, ' + summary.drawSnapshotCount + ' draw)' : '') +
              '</span>' +
              '<span>Pairs: <strong>' + summary.totalPairs + '</strong></span>' +
              '<span>Decisive Flips: <strong>' + fmtPct(summary.decisiveRate) + '</strong></span>' +
              '<span>Avg Turn: <strong>' + summary.meanTurnNumber.toFixed(1) + '</strong></span>' +
              '<span>' + (collapsed ? '&#9654; Expand' : '&#9660; Collapse') + '</span>' +
            '</div>' +
          '</div>' +
          (collapsed ? '' : '<div class="table-scroll"><table>' + renderTableHeaders() + '<tbody>' + filtered.map(function (c) { return renderCardRow(c, false); }).join('') + '</tbody></table></div>') +
        '</section>';
      }).join('');
      main.innerHTML = sections || '<div class="empty-state">No cards match the current filters.</div>';
    } else if (state.tab === 'global') {
      var list = sortCards(report.allCards.filter(matchesFilter));
      if (list.length === 0) {
        main.innerHTML = '<div class="empty-state">No cards match the current filters.</div>';
      } else {
        main.innerHTML = '<section class="age-section"><div class="table-scroll"><table>' +
          renderTableHeaders() +
          '<tbody>' + list.map(function (c) { return renderCardRow(c, true); }).join('') + '</tbody>' +
        '</table></div></section>';
      }
    } else {
      var gridCards = sortCards(report.allCards.filter(matchesFilter));
      if (gridCards.length === 0) {
        main.innerHTML = '<div class="empty-state">No cards match the current filters.</div>';
      } else {
        main.innerHTML = '<div class="card-grid">' + gridCards.map(function (c) {
          return '<div class="grid-item" data-card-id="' + esc(c.def.id) + '">' +
            '<div class="grid-stat-bar">' +
              '<span><strong>Age #' + c.ageRank + '</strong> &middot; Global #' + c.overallRank + '</span>' +
              '<span class="sig-chip ' + sigClass(c) + '">' + fmtSignedPct(c.causalDeltaWR) + '</span>' +
            '</div>' +
            renderInnoCard(c.def, true) +
            '<div class="grid-stat-bar" style="color:var(--muted);font-size:0.76rem;">' +
              '<span>Elo <strong>' + c.btElo.toFixed(0) + '</strong></span>' +
              '<span>+' + c.decisiveWins + ' / -' + c.decisiveLosses + ' / =' + c.ties + '</span>' +
              '<span>Meld ' + fmtPct(c.meldRate) + '</span>' +
            '</div>' +
          '</div>';
        }).join('') + '</div>';
      }
    }
  }

  // Hover popover (mouse only, never touch)
  var popover = document.getElementById('hover-popover');
  var hoveredCardId = null;

  function positionPopover(clientX, clientY) {
    var pad = 14;
    var rect = popover.getBoundingClientRect();
    var w = rect.width || 335;
    var h = rect.height || 280;
    var x = clientX + 18;
    var y = clientY + 14;
    if (x + w + pad > window.innerWidth) x = clientX - w - 18;
    if (x < pad) x = pad;
    if (y + h + pad > window.innerHeight) y = window.innerHeight - h - pad;
    if (y < pad) y = pad;
    popover.style.left = x + 'px';
    popover.style.top = y + 'px';
  }

  function showPopover(cardId, clientX, clientY) {
    var c = cardById[cardId];
    if (!c) return;
    if (hoveredCardId !== cardId) {
      hoveredCardId = cardId;
      popover.innerHTML = renderInnoCard(c.def, false) +
        '<div class="hover-stats-strip">' +
          '<div>Causal &Delta;WR<strong>' + fmtSignedPct(c.causalDeltaWR) + ' &plusmn; ' + fmtPct(c.ci95) + '</strong></div>' +
          '<div>Age Elo<strong>' + c.btElo.toFixed(0) + ' (#' + c.ageRank + ')</strong></div>' +
          '<div>Flips / Meld<strong>+' + c.decisiveWins + '/-' + c.decisiveLosses + ' &middot; ' + fmtPct(c.meldRate) + '</strong></div>' +
        '</div>';
    }
    popover.classList.add('open');
    positionPopover(clientX, clientY);
  }

  function hidePopover() {
    hoveredCardId = null;
    popover.classList.remove('open');
  }

  document.addEventListener('pointerover', function (e) {
    if (e.pointerType !== 'mouse') return;
    var target = e.target && e.target.closest ? e.target.closest('[data-card-id]') : null;
    if (target) {
      showPopover(target.getAttribute('data-card-id'), e.clientX, e.clientY);
    }
  });
  document.addEventListener('pointermove', function (e) {
    if (e.pointerType !== 'mouse' || !hoveredCardId) return;
    var target = e.target && e.target.closest ? e.target.closest('[data-card-id]') : null;
    if (!target) {
      hidePopover();
      return;
    }
    positionPopover(e.clientX, e.clientY);
  });
  document.addEventListener('pointerout', function (e) {
    if (e.pointerType !== 'mouse') return;
    var rel = e.relatedTarget && e.relatedTarget.closest ? e.relatedTarget.closest('[data-card-id]') : null;
    if (!rel) hidePopover();
  });

  // Pinned click/tap modal
  var modal = document.getElementById('inspector-modal');
  var modalContent = document.getElementById('modal-content');
  var modalTitle = document.getElementById('modal-title');

  function renderH2HList(entries, emptyLabel) {
    if (!entries || entries.length === 0) {
      return '<div style="color:var(--muted);font-size:0.82rem;">' + esc(emptyLabel) + '</div>';
    }
    return entries.map(function (entry) {
      var flipColor = entry.netFlips > 0 ? 'var(--pos)' : entry.netFlips < 0 ? 'var(--neg)' : 'var(--muted)';
      var sign = entry.netFlips > 0 ? '+' : '';
      return '<div class="h2h-item">' +
        '<button type="button" class="h2h-link" data-card-id="' + esc(entry.oppDefId) + '">' + esc(entry.oppName) + '</button>' +
        '<span style="font-variant-numeric:tabular-nums;color:' + flipColor + ';font-weight:700;">' +
          sign + entry.netFlips + ' (' + entry.wins + 'W-' + entry.losses + 'L-' + entry.ties + 'T)' +
        '</span>' +
      '</div>';
    }).join('');
  }

  function openInspector(cardId) {
    var c = cardById[cardId];
    if (!c) return;
    hidePopover();
    modalTitle.textContent = c.def.name + ' (Age ' + c.def.age + ' · ' + (COLOR_THEMES[c.def.color] ? COLOR_THEMES[c.def.color].label : c.def.color) + ')';

    var decWR = decisiveWinRate(c);
    var kpis = [
      ['Causal &Delta;WR (on draw)', fmtSignedPct(c.causalDeltaWR) + ' &plusmn; ' + fmtPct(c.ci95)],
      ['Age Elo', c.btElo.toFixed(1)],
      ['Age / Global Rank', '#' + c.ageRank + ' / #' + c.overallRank],
      ['z-Score', c.zScore.toFixed(2)],
      ['Paired Trials', String(c.pairs)],
      ['Decisive Flips', '+' + c.decisiveWins + ' / -' + c.decisiveLosses + ' / =' + c.ties + ' (' + fmtPct(decWR) + ')'],
      ['Raw WR', fmtPct(c.rawBranchWR)],
      ['Meld Rate', fmtPct(c.meldRate)],
      ['Avg Dogmas / Branch', c.avgDogmaUses.toFixed(2)]
    ];

    modalContent.innerHTML =
      '<div class="modal-body-grid">' +
        '<div>' +
          renderInnoCard(c.def, false) +
          '<div style="margin-top:10px;display:flex;align-items:center;justify-content:space-between;font-size:0.8rem;color:var(--muted);">' +
            '<span>95% Confidence Band</span>' + renderCiBar(c) +
          '</div>' +
        '</div>' +
        '<div>' +
          '<div class="kpi-grid">' +
            kpis.map(function (k) {
              return '<div class="kpi-box"><div class="kpi-label">' + k[0] + '</div><div class="kpi-value">' + k[1] + '</div></div>';
            }).join('') +
          '</div>' +
          '<div class="h2h-cols">' +
            '<div class="h2h-box"><h3>Biggest Causal Flips Won</h3>' + renderH2HList(c.topBeat, 'No positive head-to-head flips recorded.') + '</div>' +
            '<div class="h2h-box"><h3>Biggest Causal Flips Lost</h3>' + renderH2HList(c.topLostTo, 'No negative head-to-head flips recorded.') + '</div>' +
          '</div>' +
          '<details style="margin-top:12px;">' +
            '<summary style="cursor:pointer;font-weight:600;font-size:0.84rem;color:#fbd379;">Full Within-Age Head-to-Head (' + c.headToHead.length + ' opponents)</summary>' +
            '<div class="h2h-box" style="margin-top:8px;max-height:240px;overflow-y:auto;">' +
              renderH2HList(c.headToHead, 'No head-to-head opponents recorded.') +
            '</div>' +
          '</details>' +
        '</div>' +
      '</div>';

    modal.classList.add('open');
  }

  function closeInspector() {
    modal.classList.remove('open');
  }

  document.getElementById('modal-close').addEventListener('click', closeInspector);
  modal.addEventListener('click', function (e) {
    if (e.target === modal) closeInspector();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && modal.classList.contains('open')) closeInspector();
  });

  // Delegated clicks for cards, variant tabs, drawers, view tabs, filters, sorting, and age collapse
  document.addEventListener('click', function (e) {
    var cardEl = e.target && e.target.closest ? e.target.closest('[data-card-id]') : null;
    if (cardEl) {
      openInspector(cardEl.getAttribute('data-card-id'));
      return;
    }

    var variantEl = e.target && e.target.closest ? e.target.closest('[data-variant]') : null;
    if (variantEl) {
      state.variant = variantEl.getAttribute('data-variant');
      hidePopover();
      closeInspector();
      renderMain();
      return;
    }

    var drawerEl = e.target && e.target.closest ? e.target.closest('[data-drawer]') : null;
    if (drawerEl) {
      var name = drawerEl.getAttribute('data-drawer');
      state.openDrawer = state.openDrawer === name ? null : name;
      updateDrawers(getActiveReport());
      return;
    }

    var tabEl = e.target && e.target.closest ? e.target.closest('[data-tab]') : null;
    if (tabEl) {
      state.tab = tabEl.getAttribute('data-tab');
      document.querySelectorAll('[data-tab]').forEach(function (b) {
        b.classList.toggle('active', b === tabEl);
      });
      renderMain();
      return;
    }

    var ageFilterEl = e.target && e.target.closest ? e.target.closest('[data-age]') : null;
    if (ageFilterEl) {
      state.ageFilter = ageFilterEl.getAttribute('data-age');
      renderMain();
      return;
    }

    var colorFilterEl = e.target && e.target.closest ? e.target.closest('[data-color]') : null;
    if (colorFilterEl) {
      state.colorFilter = colorFilterEl.getAttribute('data-color');
      renderMain();
      return;
    }

    var sortTh = e.target && e.target.closest ? e.target.closest('th[data-sort]') : null;
    if (sortTh) {
      var key = sortTh.getAttribute('data-sort');
      if (key === 'icons' || key === 'ciBar') return;
      if (key === 'ageRank') key = 'causalDeltaWR';
      if (state.sortBy === key) {
        state.sortDir = state.sortDir === 'desc' ? 'asc' : 'desc';
      } else {
        state.sortBy = key;
        state.sortDir = (key === 'name' || key === 'age') ? 'asc' : 'desc';
      }
      document.getElementById('sort-select').value = state.sortBy;
      renderMain();
      return;
    }

    var toggleAgeEl = e.target && e.target.closest ? e.target.closest('[data-toggle-age]') : null;
    if (toggleAgeEl) {
      var ageNum = state.variant + ':' + toggleAgeEl.getAttribute('data-toggle-age');
      state.collapsedAges[ageNum] = !state.collapsedAges[ageNum];
      renderMain();
    }
  });

  document.getElementById('search-input').addEventListener('input', function (e) {
    state.search = e.target.value || '';
    renderMain();
  });

  document.getElementById('sort-select').addEventListener('change', function (e) {
    state.sortBy = e.target.value;
    state.sortDir = (state.sortBy === 'name' || state.sortBy === 'age') ? 'asc' : 'desc';
    renderMain();
  });

  renderMain();
})();
</script>
</body>
</html>`;
}
