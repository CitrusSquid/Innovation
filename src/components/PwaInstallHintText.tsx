import React from 'react';
import { GITHUB_PAGES_URL } from '../hooks/usePwaInstall';

/**
 * Renders a PWA install hint message, turning the GitHub Pages URL into a clickable link when present.
 */
export const PwaInstallHintText: React.FC<{ hint: string }> = ({ hint }) => {
  const idx = hint.indexOf(GITHUB_PAGES_URL);
  if (idx === -1) {
    return <>{hint}</>;
  }
  const before = hint.slice(0, idx);
  const after = hint.slice(idx + GITHUB_PAGES_URL.length);
  return (
    <>
      {before}
      <a
        href={GITHUB_PAGES_URL}
        target="_blank"
        rel="noopener noreferrer"
        className="text-t-highlight underline hover:text-t-highlight-bright break-all"
      >
        {GITHUB_PAGES_URL}
      </a>
      {after}
    </>
  );
};
