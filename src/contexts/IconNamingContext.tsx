import React, { createContext, useContext, useMemo } from 'react';
import { IconGlyph } from '../components/IconGlyph';
import {
  formatIconText,
  getIconLabels,
  ICON_LABELS,
  OFFICIAL_ICON_LABELS,
  tokenizeIconText,
} from '../engine/constants';
import type { IconNamesMode } from '../engine/settings';
import type { FunctionalIcon } from '../engine/types';

interface IconNamingContextValue {
  iconNamesMode: IconNamesMode;
  iconLabels: Record<FunctionalIcon, string>;
  formatText: (text: string) => string;
}

const IconNamingContext = createContext<IconNamingContextValue>({
  iconNamesMode: 'icons',
  iconLabels: ICON_LABELS,
  formatText: (text: string) => formatIconText(text, 'icons'),
});

export const IconNamingProvider: React.FC<{
  iconNamesMode: IconNamesMode;
  children: React.ReactNode;
}> = ({ iconNamesMode, children }) => {
  const value = useMemo<IconNamingContextValue>(
    () => ({
      iconNamesMode,
      iconLabels: getIconLabels(iconNamesMode),
      formatText: (text: string) => formatIconText(text, iconNamesMode),
    }),
    [iconNamesMode]
  );

  return <IconNamingContext.Provider value={value}>{children}</IconNamingContext.Provider>;
};

export function useIconNaming(): IconNamingContextValue {
  return useContext(IconNamingContext);
}

/**
 * Renders prose containing `{{icon}}` tokens either with inline `<IconGlyph />` graphics
 * (`iconNamesMode === 'icons'`) or Descriptor / Official words (`'descriptors'` / `'official'`).
 */
export const FormattedIconText: React.FC<{
  text: string;
}> = ({ text }) => {
  const { iconNamesMode, formatText } = useIconNaming();
  if (!text) return null;
  if (iconNamesMode !== 'icons') {
    return <>{formatText(text)}</>;
  }
  const segments = tokenizeIconText(text);
  if (segments.length === 1 && segments[0].kind === 'text') {
    return <>{segments[0].text}</>;
  }

  // Group contiguous non-whitespace runs so punctuation attached to an icon
  // (e.g. "{{crown}}," or "({{tower}})") never wraps onto a new line without the icon.
  type InlinePart =
    | { kind: 'text'; text: string }
    | { kind: 'icon'; icon: FunctionalIcon };
  const runs: Array<
    | { kind: 'plain'; text: string }
    | { kind: 'group'; parts: InlinePart[] }
  > = [];

  let currentRun: InlinePart[] = [];
  let currentHasIcon = false;

  const flushRun = () => {
    if (currentRun.length === 0) return;
    if (currentHasIcon) {
      runs.push({ kind: 'group', parts: currentRun });
    } else {
      const joined = currentRun.map((p) => (p.kind === 'text' ? p.text : '')).join('');
      const prev = runs[runs.length - 1];
      if (prev && prev.kind === 'plain') {
        prev.text += joined;
      } else {
        runs.push({ kind: 'plain', text: joined });
      }
    }
    currentRun = [];
    currentHasIcon = false;
  };

  for (const seg of segments) {
    if (seg.kind === 'icon') {
      currentRun.push(seg);
      currentHasIcon = true;
    } else {
      const pieces = seg.text.split(/(\s+)/);
      for (const piece of pieces) {
        if (!piece) continue;
        if (/^\s+$/.test(piece)) {
          flushRun();
          const prev = runs[runs.length - 1];
          if (prev && prev.kind === 'plain') {
            prev.text += piece;
          } else {
            runs.push({ kind: 'plain', text: piece });
          }
        } else {
          currentRun.push({ kind: 'text', text: piece });
        }
      }
    }
  }
  flushRun();

  const renderIcon = (icon: FunctionalIcon, key: React.Key) => (
    <span
      key={key}
      title={
        ICON_LABELS[icon] === OFFICIAL_ICON_LABELS[icon]
          ? ICON_LABELS[icon]
          : `${ICON_LABELS[icon]} (${OFFICIAL_ICON_LABELS[icon]})`
      }
      aria-label={ICON_LABELS[icon]}
      className="inline-block w-[0.8em] h-[0.8em] align-[-0.08em] leading-none overflow-hidden select-none"
    >
      <IconGlyph slot={icon} size="100%" tight className="block w-full h-full" />
    </span>
  );

  return (
    <>
      {runs.map((run, idx) => {
        if (run.kind === 'plain') {
          return <React.Fragment key={idx}>{run.text}</React.Fragment>;
        }
        if (run.parts.length === 1 && run.parts[0].kind === 'icon') {
          return renderIcon(run.parts[0].icon, idx);
        }
        return (
          <span key={idx} className="inline whitespace-nowrap">
            {run.parts.map((part, pIdx) =>
              part.kind === 'text' ? (
                <React.Fragment key={pIdx}>{part.text}</React.Fragment>
              ) : (
                renderIcon(part.icon, pIdx)
              )
            )}
          </span>
        );
      })}
    </>
  );
};
