import fs from 'node:fs';
import path from 'node:path';
import { auditTDFeatureUsage, formatFeatureAuditReport } from '../src/engine/tdFeatureAudit';
import type { CanonicalAIBackend } from '../src/engine/tdWeights';
import type { GameVariant } from '../src/engine/types';

function parseArgs(argv: string[]) {
  const getVal = (flag: string): string | undefined => {
    const idx = argv.indexOf(flag);
    return idx !== -1 && idx + 1 < argv.length ? argv[idx + 1] : undefined;
  };

  const variantRaw = getVal('--variant') ?? 'all';
  const variants: GameVariant[] =
    variantRaw === 'all'
      ? ['1v1', '1v1v1', '2v2']
      : variantRaw === '1v1' || variantRaw === '1v1v1' || variantRaw === '2v2'
      ? [variantRaw]
      : (() => {
          throw new Error(`Invalid --variant "${variantRaw}". Use 1v1, 1v1v1, 2v2, or all.`);
        })();

  const games = Math.max(1, Number(getVal('--games') ?? 30));
  const backendRaw = (getVal('--backend') ?? 'mixed') as CanonicalAIBackend | 'mixed';
  const validBackends = new Set([
    'mixed',
    'heuristic',
    'td_very_easy',
    'td_easy',
    'td_medium',
    'td_hard',
    'td_expert',
  ]);
  if (!validBackends.has(backendRaw)) {
    throw new Error(`Invalid --backend "${backendRaw}".`);
  }
  const seed = Number(getVal('--seed') ?? 202611);
  const jsonOut = getVal('--json');

  return { variants, games, backend: backendRaw, seed, jsonOut };
}

const args = parseArgs(process.argv.slice(2));
const summary = auditTDFeatureUsage({
  variants: args.variants,
  gamesPerVariant: args.games,
  backend: args.backend,
  seed: args.seed,
});

console.log(formatFeatureAuditReport(summary));

if (args.jsonOut) {
  const abs = path.resolve(args.jsonOut);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, JSON.stringify(summary, null, 2), 'utf-8');
  console.log(`\nWrote JSON feature audit to ${abs}`);
}
