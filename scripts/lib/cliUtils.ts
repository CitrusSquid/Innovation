/**
 * Shared CLI parsing & aggregation helpers for training and benchmark scripts.
 */

export function parsePositiveInt(
  raw: string | undefined,
  fallback: number,
  flagName = 'option'
): number {
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 1 || !Number.isInteger(parsed)) {
    throw new Error(`Invalid value "${raw}" for ${flagName}; expected a positive integer.`);
  }
  return parsed;
}

export function parseNonNegativeInt(
  raw: string | undefined,
  fallback: number,
  flagName = 'option'
): number {
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0 || !Number.isInteger(parsed)) {
    throw new Error(`Invalid value "${raw}" for ${flagName}; expected a non-negative integer.`);
  }
  return parsed;
}

export function parseFiniteFloat(
  raw: string | undefined,
  fallback: number,
  flagName = 'option'
): number {
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid value "${raw}" for ${flagName}; expected a finite number.`);
  }
  return parsed;
}

export function mergeReasons(target: Record<string, number>, src: Record<string, number>): void {
  for (const [k, v] of Object.entries(src)) {
    target[k] = (target[k] ?? 0) + v;
  }
}
