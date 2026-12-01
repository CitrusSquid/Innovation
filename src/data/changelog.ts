import changelogJson from './changelog.json';

export interface ChangelogEntry {
  version: string;
  summary: string;
}

export function normalizeChangelogVersion(raw: string): string {
  return raw.trim().replace(/^v/i, '');
}

export const CHANGELOG_ENTRIES: ReadonlyArray<ChangelogEntry> = (
  changelogJson as ChangelogEntry[]
).map((entry) => ({
  version: normalizeChangelogVersion(entry.version),
  summary: entry.summary,
}));

export function getLatestChangelogVersion(
  entries: ReadonlyArray<ChangelogEntry> = CHANGELOG_ENTRIES
): string {
  return entries[0]?.version ?? '0.0';
}

export const LATEST_VERSION: string = getLatestChangelogVersion();
