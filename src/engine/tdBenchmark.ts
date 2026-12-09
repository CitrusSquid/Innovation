import {
  computeArenaStats,
  extractVictoryCardName,
  formatBenchmarkLogText,
  formatVictoryDetailLabel,
  formatVictoryReasonLabel,
  runHeadlessBenchmarkMatchAsyncWithModel,
  runHeadlessBenchmarkMatchWithModel,
  sortHandCards,
  type ArenaStats,
  type BenchmarkMatchResult,
  type BenchmarkPlayerSummary,
  type FormatBenchmarkLogOptions,
  type HandSortMode,
  type RunBenchmarkMatchOptions,
} from './tdBenchmarkCore';
import { getActiveTDModel } from './tdWeights';

export {
  computeArenaStats,
  extractVictoryCardName,
  formatBenchmarkLogText,
  formatVictoryDetailLabel,
  formatVictoryReasonLabel,
  sortHandCards,
  type ArenaStats,
  type BenchmarkMatchResult,
  type BenchmarkPlayerSummary,
  type FormatBenchmarkLogOptions,
  type HandSortMode,
  type RunBenchmarkMatchOptions,
};

export function runHeadlessBenchmarkMatch(
  opts: RunBenchmarkMatchOptions
): BenchmarkMatchResult {
  return runHeadlessBenchmarkMatchWithModel(opts, (variant) => getActiveTDModel(variant));
}

export async function runHeadlessBenchmarkMatchAsync(
  opts: RunBenchmarkMatchOptions,
  isCancelled?: () => boolean
): Promise<BenchmarkMatchResult | null> {
  return runHeadlessBenchmarkMatchAsyncWithModel(
    opts,
    (variant) => getActiveTDModel(variant),
    isCancelled
  );
}
