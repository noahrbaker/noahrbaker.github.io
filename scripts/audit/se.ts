/**
 * Do the reported standard errors match the spread of the estimates? For each random diagram,
 * 400 studies are simulated and each estimator's mean SE is compared with the SD of its estimates.
 * What the app claims, and so what is checked:
 *   crude                 valid always;
 *   regression            valid when the main-effects outcome model is correct;
 *   IPTW                  conservative (at least as large) when the propensity model is correct;
 *   AIPW                  valid when both models are correct;
 *   sustained-strategy IPW and LTMLE: as IPTW and AIPW.
 * The ratio has simulation error: with 400 studies the SD of the estimates is known to about 3.5%.
 *
 *   npx vite-node scripts/audit/se.ts <seed> <designs>
 */
import { estimate } from '../../src/daggl/engine/estimators';
import { modelCheck } from '../../src/daggl/engine/modelcheck';
import { drawNoise, generate } from '../../src/daggl/engine/simulate';
import { simData, tvEstimate, tvSetup, type TVSetup } from '../../src/daggl/engine/timevarying';
import { Rng, mean, sd } from '../../src/daggl/engine/stats';
import type { EstimatorId } from '../../src/daggl/engine/types';
import { randomAdjust, randomDag, rng } from './gen';
import { randomCase } from './tvgen';

const r = rng(+(process.argv[2] ?? 1)), K = +(process.argv[3] ?? 30), REPS = 400, N = 1500;
const tally: Record<string, { n: number; fail: number; ratios: number[] }> = {};
const rec = (k: string, ratio: number, ok: boolean, msg: () => string) => {
  const t = (tally[k] ??= { n: 0, fail: 0, ratios: [] }); t.n++; t.ratios.push(ratio);
  if (!ok) { t.fail++; console.log(`FAIL ${k}: ${msg()}`); }
};
// Allow for simulation error in the SD of the estimates (about 1/sqrt(2 × 400) = 3.5%, so 4 SDs = 14%).
const LOW = 0.86, HIGH = 1.16;

let done = 0;
for (let it = 0; done < K && it < 2000; it++) {
  const d = randomDag(r, { scales: true, inter: r() < 0.5, contY: true, contL: true });
  if (!d) continue;
  const Z = randomAdjust(r, d);
  const spec = { adjust: Z, selectOn: [] as string[] };
  const yb = d.nodes.find((n) => n.id === 'Y')!.kind === 'binary', k = yb ? 'RD' : 'MD';
  const mc = modelCheck(d, spec, { modelForm: 'main', truncate: null, seed: 1 });
  if (mc.outcome.correct === null || mc.ps.correct === null) continue;
  done++;
  const ests: EstimatorId[] = ['crude', 'regression', 'iptw', 'aipw'];
  const draws: Record<string, { t: number[]; s: number[] }> = {};
  let maxW = 0;
  const rn = new Rng(77 + it);
  for (let rep = 0; rep < REPS; rep++) {
    const data = generate(d, drawNoise(d, N, rn), N);
    const { out, diag } = estimate(data, 'A', 'Y', Z, yb, { estimators: ests, truncate: null, bootstrap: 0, modelForm: 'main' });
    if (diag) maxW = Math.max(maxW, diag.maxW);
    for (const e of ests) {
      const kk = e === 'regression' ? (yb ? 'OR' : 'MD') : k;
      const o = out[e];
      if (!o.ok || !Number.isFinite(o.se[kk]!)) continue;
      (draws[e] ??= { t: [], s: [] }).t.push(o.theta[kk]!); draws[e].s.push(o.se[kk]!);
    }
  }
  const ratio = (e: string) => (draws[e] && draws[e].t.length > REPS * 0.95 ? mean(draws[e].s) / sd(draws[e].t) : NaN);
  const tag = `d${it} Z={${Z}} Y ${yb ? 'binary' : 'continuous'} outcome model ${mc.outcome.correct ? 'right' : 'wrong'}, PS model ${mc.ps.correct ? 'right' : 'wrong'}, max weight ${maxW.toFixed(0)}`;
  const q = (e: string) => ratio(e).toFixed(3);
  { const x = ratio('crude'); if (Number.isFinite(x)) rec('crude: valid', x, x > LOW && x < HIGH, () => `${tag} ratio ${q('crude')}`); }
  if (mc.outcome.correct) { const x = ratio('regression'); if (Number.isFinite(x)) rec('regression: valid when its model is right', x, x > LOW && x < HIGH, () => `${tag} ratio ${q('regression')}`); }
  if (mc.ps.correct) { const x = ratio('iptw'); if (Number.isFinite(x)) rec('IPTW: conservative when the PS model is right', x, x > LOW, () => `${tag} ratio ${q('iptw')}`); }
  if (mc.ps.correct && mc.outcome.correct) { const x = ratio('aipw'); if (Number.isFinite(x)) rec('AIPW: valid when both models are right', x, x > LOW && x < HIGH, () => `${tag} ratio ${q('aipw')}`); }
  for (const e of ['iptw', 'aipw']) { const x = ratio(e); if (Number.isFinite(x)) (tally[`(all designs) ${e} ratio`] ??= { n: 0, fail: 0, ratios: [] }).ratios.push(x); }
}

// Sustained strategies: saturated models are correct, so IPW should be conservative and LTMLE valid.
let tv = 0;
for (let it = 0; tv < Math.ceil(K / 2) && it < 2000; it++) {
  const { dag, spec } = randomCase(r);
  const s0 = tvSetup(dag, spec);
  if ('reason' in s0 || !s0.identified.every(Boolean)) continue;
  if (JSON.stringify(spec.strategies![0]) === JSON.stringify(spec.strategies![1])) continue; // identical strategies: SE and SD are both 0
  const s = s0 as TVSetup;
  const draws: Record<string, { t: number[]; s: number[] }> = {};
  const rn = new Rng(900 + it);
  for (let rep = 0; rep < REPS; rep++) {
    const out = tvEstimate(s, simData(dag, s, 2000, rn), 'saturated', null, ['crude', 'ipw', 'ltmle']).out;
    for (const e of ['crude', 'ipw', 'ltmle'] as const) {
      if (!out[e].ok || !Number.isFinite(out[e].se.RD!)) continue;
      (draws[e] ??= { t: [], s: [] }).t.push(out[e].theta.RD!); draws[e].s.push(out[e].se.RD!);
    }
  }
  if (!['crude', 'ipw', 'ltmle'].every((e) => draws[e]?.t.length > REPS * 0.95)) continue;
  tv++;
  const ratio = (e: string) => mean(draws[e].s) / sd(draws[e].t);
  const tag = `tv${it} ${JSON.stringify(spec.strategies)} censor ${s.censor} events ${s.events}`;
  rec('strategies crude: valid', ratio('crude'), ratio('crude') > LOW && ratio('crude') < HIGH, () => `${tag} ratio ${ratio('crude').toFixed(3)}`);
  rec('strategies IPW: conservative (saturated models)', ratio('ipw'), ratio('ipw') > LOW, () => `${tag} ratio ${ratio('ipw').toFixed(3)}`);
  rec('strategies LTMLE: valid (saturated models)', ratio('ltmle'), ratio('ltmle') > LOW && ratio('ltmle') < HIGH, () => `${tag} ratio ${ratio('ltmle').toFixed(3)}`);
}
for (const [k, t] of Object.entries(tally)) {
  const rs = [...t.ratios].sort((a, b) => a - b);
  console.log(`${t.fail ? 'FAIL' : 'ok  '} ${k}: ${t.n ? `${t.n - t.fail} pass, ${t.fail} fail; ` : ''}SE / SD from ${rs[0].toFixed(2)} to ${rs[rs.length - 1].toFixed(2)}, median ${rs[Math.floor(rs.length / 2)].toFixed(2)}`);
}
