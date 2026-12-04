/**
 * Cross-validate the TypeScript engine against the exported Python (statsmodels) scripts.
 *   npx vite-node scripts/crosscheck.ts [outdir]
 * Writes one .py per scenario to outdir, runs it, and prints both sets of results.
 */
import { writeFileSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PRESETS } from '../src/daggl/presets';
import { toPython } from '../src/daggl/engine/pyexport';
import { runSimulation } from '../src/daggl/engine/simulate';
import type { EstimatorId, ModelForm } from '../src/daggl/engine/types';

const out = process.argv[2] ?? mkdtempSync(join(tmpdir(), 'daggl-'));
const only = process.argv[3]?.split(',');
const cases: [string, string[], ModelForm][] = [
  ['confounding', ['L'], 'main'], ['mediator', [], 'main'], ['amplification', ['Z'], 'main'], ['selection', [], 'main'], ['noncollapse', ['L'], 'main'],
  ['modification', ['L'], 'main'], ['modification', ['L'], 'saturated'], ['mismeasured', ['L*'], 'main'], ['positivity', ['L'], 'main'],
];
for (const [id, adjust, modelForm] of cases.filter((c) => !only || only.includes(c[0]))) {
  const p = PRESETS.find((x) => x.id === id)!;
  const spec = { adjust, selectOn: p.spec.selectOn };
  const cfg = { n: 2000, reps: 200, seed: 5, estimators: ['crude', 'regression', 'gcomp', 'iptw', 'aipw'] as EstimatorId[], truncate: null, modelForm };
  const file = join(out, `${id}-${modelForm}.py`);
  writeFileSync(file, toPython(p.dag, spec, cfg));
  const r = runSimulation(p.dag, spec, cfg);
  console.log(`\n=== ${id} (adjust: {${adjust.join(', ')}}, ${modelForm}) ===`);
  console.log('TS truth:', Object.fromEntries(Object.entries(r.truth.marginal).map(([k, v]) => [k, +v!.toFixed(4)])));
  for (const m of r.metrics) console.log(`TS ${m.estimator.padEnd(11)}${m.scale.padEnd(4)} mean ${m.mean.toFixed(4)}  empSE ${m.empSE.toFixed(4)}`);
  console.log(execFileSync('python3', ['-I', file], { encoding: 'utf8' }));
}
