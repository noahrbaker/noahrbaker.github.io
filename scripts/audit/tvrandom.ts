import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { runTV, tvLimits, tvSetup, tvTruth, type TVSetup } from '../../src/daggl/engine/timevarying';
import { toPythonTV, toRTV } from '../../src/daggl/engine/tvexport';
import { DEFAULT_CFG } from '../../src/daggl/state';
import { randomCase, rng } from './tvgen';
const out = process.argv[2], r = rng(+(process.argv[3] ?? 1)), K = +(process.argv[4] ?? 10);
// Optional 5th argument: 'contY', 'contL' or 'contY,contL' for continuous outcomes or covariates.
const opt = Object.fromEntries((process.argv[5] ?? '').split(',').filter(Boolean).map((k) => [k, true]));
mkdirSync(out, { recursive: true });
let done = 0, bad = 0;
for (let it = 0; done < K && it < 1000; it++) {
  const { dag, spec } = randomCase(r, opt);
  const s0 = tvSetup(dag, spec);
  if ('reason' in s0 || !s0.identified.every(Boolean)) continue;
  const s = s0 as TVSetup;
  const form = r() < 0.5 ? 'main' : 'saturated';
  const k = s.yBinary ? 'RD' : 'MD';
  const T = tvTruth(dag, s, 1), truth = T.marginal[k]!, truthSe = T.se[k] ?? 0, L0 = tvLimits(dag, s, form, 1), lim = L0.est.out;
  const cfg = { ...DEFAULT_CFG, n: 2000, reps: 120, seed: 11, modelForm: form as 'main' | 'saturated', truncate: null };
  const app = runTV(dag, spec, { n: 2000, reps: 80, seed: 5, truncate: null, modelForm: form as 'main' | 'saturated', bootstrap: 0 });
  const appFail = Object.fromEntries(app.metrics.filter((m) => m.scale === k).map((m) => [m.estimator, m.nFailed / (m.nOk + m.nFailed)]));
  for (const lang of ['py', 'R'] as const) {
    const file = `${out}/tv${it}.${lang}`;
    writeFileSync(file, lang === 'py' ? toPythonTV(dag, s, cfg) : toRTV(dag, s, cfg));
    let txt: string;
    try { txt = execFileSync(lang === 'py' ? 'python3' : 'Rscript', [file], { encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { bad++; console.log(`tv${it} ${lang}: script failed`, String((e as { stderr?: string }).stderr ?? e).slice(-500)); continue; }
    const probs: string[] = [];
    const own = +(txt.match(new RegExp(`${k}['"]?:? ?(-?[\\d.]+(?:e[-+]?\\d+)?)`))?.[1] ?? NaN);
    // The script's own truth is simulated on 200,000 people; allow for that and for DAGgl's own error.
    if (!(Math.abs(own - truth) < 0.004 + 4.5 * truthSe + (s.yBinary ? 0 : 0.03))) probs.push(`truth ${own} vs ${truth} (${T.method})`);
    for (const e of ['crude', 'conventional', 'gformula', 'ipw', 'ltmle'] as const) {
      const row = txt.split('\n').find((l) => new RegExp(`^${e}\\s+${k}\\b`).test(l));
      const L = lim[e].theta[k];
      if (!row || L === undefined) { if (L !== undefined && appFail[e] < 0.95) probs.push(`${e}: no row, app failed in ${(100 * appFail[e]).toFixed(0)}%`); continue; }
      const nums = row.trim().split(/\s+/).slice(2).map(Number);
      const [mean, , mcse] = nums, nf = nums[nums.length - 1];
      if (Math.abs(nf / 120 - appFail[e]) > 0.2) probs.push(`${e} failed in ${nf}/120 vs app ${(100 * appFail[e]).toFixed(0)}%`);
      if (nf > 60) continue;
      const lse = L0.method === 'simulated' ? Math.max(truthSe, 0.002) : 0;
      if (!(Math.abs(mean - L) < 4.5 * Math.sqrt(mcse ** 2 + lse ** 2) + 1e-4)) probs.push(`${e} mean ${mean} vs DAGgl limit ${L.toFixed(4)} (MCSE ${mcse}, ${L0.method})`);
    }
    if (probs.length) { bad++; console.log(`tv${it} ${lang} ${form} ${JSON.stringify(spec)} events ${s.events} censor ${s.censor}: ${probs.join('; ')}`); }
  }
  done++;
}
console.log(`${done} designs x 2 languages, ${bad} with problems`);
