import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { toPython } from '../../src/daggl/engine/pyexport';
import { computeTruth } from '../../src/daggl/engine/simulate';
import { modelCheck } from '../../src/daggl/engine/modelcheck';
import { effectiveSpec } from '../../src/daggl/engine/missing';
import type { EstimatorId } from '../../src/daggl/engine/types';
import { randomAdjust, randomDag, rng } from './gen';
const out = process.argv[2], K = +(process.argv[4] ?? 20), r = rng(+(process.argv[3] ?? 1));
mkdirSync(out, { recursive: true });
let done = 0, bad = 0;
for (let it = 0; done < K && it < 500; it++) {
  const d = randomDag(r, { scales: true, inter: true, contY: true, contL: r() < 0.3, measures: true, select: r() < 0.3, missing: r() < 0.3 });
  if (!d) continue;
  const spec = effectiveSpec(d, { adjust: randomAdjust(r, d), selectOn: d.nodes.some((n) => n.id === 'S') ? ['S'] : [] });
  const yb = d.nodes.find((n) => n.id === 'Y')!.kind === 'binary', k = yb ? 'RD' : 'MD';
  const form = r() < 0.5 ? 'main' : 'saturated';
  const ests: EstimatorId[] = ['crude', 'regression', 'gcomp', 'iptw', 'aipw', ...(d.nodes.some((n) => n.missingOf) ? ['ipcw' as EstimatorId] : [])];
  const cfg = { n: 3000, reps: 100, seed: 3, estimators: ests, truncate: null, truthN: 2_000_000, modelForm: form as 'main' | 'saturated' };
  const file = `${out}/r${it}.py`;
  writeFileSync(file, toPython(d, spec, cfg));
  let txt: string;
  try { txt = execFileSync('python3', [file], { encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { bad++; console.log(`r${it}: script failed`, String((e as { stderr?: string }).stderr ?? e).slice(-400)); done++; continue; }
  done++;
  const t = computeTruth(d, spec, 1, 2_000_000);
  const pyT = +(txt.match(new RegExp(`'${k}': (-?[\\d.e-]+)`))?.[1] ?? NaN);
  const tol = t.method === 'exact' ? 0.004 : 0.006;
  const probs: string[] = [];
  const scaleTol = yb ? 1 : Math.max(1, Math.abs(t.marginal[k]!));
  if (!(Math.abs(pyT - t.marginal[k]!) < tol * scaleTol)) probs.push(`truth py ${pyT} vs DAGgl ${t.marginal[k]} (${t.method})`);
  // Estimator means vs DAGgl's large-sample limits, when the sample is not selected.
  if (!spec.selectOn.length) {
    const mc = modelCheck(d, spec, { modelForm: form as 'main' | 'saturated', truncate: null, seed: 1 });
    for (const e of ['crude', 'gcomp', 'iptw', 'aipw'] as const) {
      const row = txt.split('\n').find((l) => new RegExp(`^${e}\\s+${k}\\b`).test(l));
      const lim = mc.limits[e]?.[k];
      if (!row || lim === undefined) continue;
      const [mean, , mcse] = row.trim().split(/\s+/).slice(2).map(Number);
      const lse = mc.limitSe[e]?.[k] ?? 0;
      if (!(Math.abs(mean - lim) <= 4.5 * Math.sqrt(mcse ** 2 + lse ** 2) + 1e-4)) probs.push(`${e} py mean ${mean} vs DAGgl limit ${lim} (MCSE ${mcse}, ${mc.method})`);
    }
  }
  if (probs.length) { bad++; console.log(`r${it} [${d.nodes.map((n) => n.id + (n.kind === 'continuous' ? '(c)' : '') + (n.scale && n.scale !== 'OR' ? `(${n.scale})` : '') + (n.inter?.length ? '(x)' : '') + (n.measures ? '(m)' : '') + (n.missingOf ? '(R)' : '')).join(' ')}] form ${form} sel ${spec.selectOn}: ${probs.join('; ')}`); }
}
console.log(`${done} scripts, ${bad} with problems`);
