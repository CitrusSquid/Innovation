import React, { createContext, useContext, useMemo } from 'react';
import { formatIconText, getIconLabels, ICON_LABELS } from '../engine/constants';
import type { FunctionalIcon } from '../engine/types';

interface IconNamingContextValue {
  useOfficialIconNames: boolean;
  iconLabels: Record<FunctionalIcon, string>;
  formatText: (text: string) => string;
}

const IconNamingContext = createContext<IconNamingContextValue>({
  useOfficialIconNames: false,
  iconLabels: ICON_LABELS,
  formatText: (text: string) => text,
});

export const IconNamingProvider: React.FC<{
  useOfficialIconNames: boolean;
  children: React.ReactNode;
}> = ({ useOfficialIconNames, children }) => {
  const value = useMemo<IconNamingContextValue>(
    () => ({
      useOfficialIconNames,
      iconLabels: getIconLabels(useOfficialIconNames),
      formatText: (text: string) => formatIconText(text, useOfficialIconNames),
    }),
    [useOfficialIconNames]
  );

  return <IconNamingContext.Provider value={value}>{children}</IconNamingContext.Provider>;
};

export function useIconNaming(): IconNamingContextValue {
  return useContext(IconNamingContext);
}
