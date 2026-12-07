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
  return (
    <>
      {segments.map((seg, idx) =>
        seg.kind === 'text' ? (
          <React.Fragment key={idx}>{seg.text}</React.Fragment>
        ) : (
          <span
            key={idx}
            title={
              ICON_LABELS[seg.icon] === OFFICIAL_ICON_LABELS[seg.icon]
                ? ICON_LABELS[seg.icon]
                : `${ICON_LABELS[seg.icon]} (${OFFICIAL_ICON_LABELS[seg.icon]})`
            }
            aria-label={ICON_LABELS[seg.icon]}
            className="inline-block w-[0.8em] h-[0.8em] align-[-0.08em] leading-none overflow-hidden select-none"
          >
            <IconGlyph slot={seg.icon} size="100%" tight className="block w-full h-full" />
          </span>
        )
      )}
    </>
  );
};
