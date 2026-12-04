/**
 * DAGgl's exact quantities versus R packages run on large samples from the same diagram:
 *   - E-values: EValue::evalues.RR (VanderWeele & Ding 2017), exact;
 *   - mediation formula: mediation::mediate with saturated models on 50,000 people (Tingley et al. 2014);
 *   - Wald instrument estimand: ivreg::ivreg two-stage least squares.
 *
 *   npx vite-node scripts/audit/rpackages.ts <outdir> <seed> <designs>
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { eValue, eValueCI } from '../../src/daggl/engine/sensitivity';
import { mediationFormula } from '../../src/daggl/engine/mediation';
import { instrumentAnalysis } from '../../src/daggl/engine/identification';
import { drawNoise, generate } from '../../src/daggl/engine/simulate';
import { exactEligible } from '../../src/daggl/engine/exact';
import { invalidNodes } from '../../src/daggl/engine/scales';
import { Rng } from '../../src/daggl/engine/stats';
import type { Dag, DagNode } from '../../src/daggl/engine/types';
import { randomDag, rng } from './gen';

const out = process.argv[2], r = rng(+(process.argv[3] ?? 1)), K = +(process.argv[4] ?? 10);
mkdirSync(out, { recursive: true });
const Rrun = (file: string, code: string) => { writeFileSync(file, code); return execFileSync('Rscript', [file], { encoding: 'utf8', maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'pipe'] }); };
const writeCsv = (file: string, d: Dag, n: number, seed: number, cols: string[]) => {
  const data = generate(d, drawNoise(d, n, new Rng(seed)), n);
  writeFileSync(file, [cols.join(','), ...Array.from({ length: n }, (_, i) => cols.map((c) => data.get(c)![i]).join(','))].join('\n'));
};
const tally: Record<string, [number, number]> = {};
const rec = (k: string, ok: boolean, msg: () => string) => { const t = (tally[k] ??= [0, 0]); t[ok ? 0 : 1]++; if (!ok) console.log(`FAIL ${k}: ${msg()}`); };

// 1. E-values on a grid of point estimates and intervals, exact.
{
  const cases: [number, number, number][] = [];
  for (let k = 0; k < 300; k++) { const est = Math.exp((r() - 0.5) * 4), h = Math.exp(r() * 0.8); cases.push([est, est / h, est * h]); }
  cases.push([1, 0.8, 1.2], [2, 1.0001, 4], [0.5, 0.25, 0.9999]);
  const txt = Rrun(`${out}/ev.R`, `suppressMessages(library(EValue))
x <- matrix(c(${cases.flat().join(', ')}), ncol = 3, byrow = TRUE)
for (i in seq_len(nrow(x))) { e <- evalues.RR(x[i, 1], x[i, 2], x[i, 3]); cat(sprintf("%.15g %.15g\\n", e["E-values", "point"], ifelse(is.na(e["E-values", "lower"]), e["E-values", "upper"], e["E-values", "lower"]))) }
`);
  txt.trim().split('\n').forEach((line, i) => {
    const [pt, ci] = line.split(' ').map(Number), [est, lo, hi] = cases[i];
    rec('E-value (point)', Math.abs(eValue(est) - pt) < 1e-9 * pt, () => `RR ${est}: DAGgl ${eValue(est)} EValue ${pt}`);
    rec('E-value (interval)', Math.abs(eValueCI(lo, hi) - ci) < 1e-9 * ci, () => `CI ${lo}-${hi}: DAGgl ${eValueCI(lo, hi)} EValue ${ci}`);
  });
}

// 2. Mediation formula versus mediation::mediate on 50,000 people, saturated models.
let m = 0;
for (let it = 0; m < K && it < 500; it++) {
  const d = randomDag(r, { scales: true, inter: true, mediator: true, contY: true });
  if (!d || !exactEligible(d)) continue;
  const C = d.nodes.filter((n) => /^L/.test(n.id) && !n.unobserved).map((n) => n.id).slice(0, 3);
  const f = mediationFormula(d, 'M', C);
  if (!f) continue;
  m++;
  const yb = d.nodes.find((n) => n.id === 'Y')!.kind === 'binary';
  writeCsv(`${out}/m${it}.csv`, d, 50_000, 7 + it, ['A', 'M', 'Y', ...C]);
  const sat = (vs: string[]) => vs.join(' * ');
  const txt = Rrun(`${out}/m${it}.R`, `suppressMessages(library(mediation))
d <- read.csv("${out}/m${it}.csv"); set.seed(1)
mm <- glm(M ~ ${sat(['A', ...C])}, binomial, data = d)
my <- ${yb ? 'glm' : 'lm'}(Y ~ ${sat(['A', 'M', ...C])}, ${yb ? 'family = binomial, ' : ''}data = d)
s <- mediate(mm, my, treat = "A", mediator = "M", sims = 200)
cat(s$z0, sd(s$z0.sims), s$d1, sd(s$d1.sims), "\\n")
`);
  const [nde, ndeSe, nie, nieSe] = txt.trim().split(/\s+/).map(Number);
  // DAGgl: pure natural direct effect E[Y(1, M(0))] − E[Y(0)], total natural indirect effect E[Y(1)] − E[Y(1, M(0))];
  // mediate: ADE(control) z0 and ACME(treated) d1.
  rec('mediation NDE', Math.abs(f.y10 - f.y0 - nde) < 4.5 * ndeSe, () => `m${it}: DAGgl ${f.y10 - f.y0} mediate ${nde} (SE ${ndeSe})`);
  rec('mediation NIE', Math.abs(f.y1 - f.y10 - nie) < 4.5 * nieSe, () => `m${it}: DAGgl ${f.y1 - f.y10} mediate ${nie} (SE ${nieSe})`);
}

// 3. Wald estimand versus two-stage least squares on 200,000 people.
let v = 0;
for (let it = 0; v < K && it < 500; it++) {
  const b = (id: string, o: Partial<DagNode> = {}): DagNode => ({ id, label: id, x: 0, y: 0, kind: 'binary', base: 0.2 + 0.6 * r(), noiseSd: 1, unobserved: false, ...o });
  const ycont = r() < 0.4;
  const d: Dag = {
    nodes: [b('U', { unobserved: true }), b('Z'), b('A'), ycont ? b('Y', { kind: 'continuous', base: 0, noiseSd: 1 }) : b('Y')],
    edges: [['Z', 'A'], ['U', 'A'], ['U', 'Y'], ['A', 'Y'], ...(r() < 0.3 ? [['Z', 'Y']] : []), ...(r() < 0.3 ? [['U', 'Z']] : [])]
      .map(([f, t]) => ({ id: f + t, from: f, to: t, weight: (f === 'Z' && t === 'A' ? 1 + r() : r() - 0.5) * (ycont && t === 'Y' ? 1 : 2) })),
    exposure: 'A', outcome: 'Y',
  };
  if (invalidNodes(d).length) continue;
  const iv = instrumentAnalysis(d, 'Z');
  if ('reason' in iv) continue;
  v++;
  writeCsv(`${out}/v${it}.csv`, d, 200_000, 9 + it, ['Z', 'A', 'Y']);
  const txt = Rrun(`${out}/v${it}.R`, `suppressMessages(library(ivreg)); d <- read.csv("${out}/v${it}.csv")
f <- ivreg(Y ~ A | Z, data = d); cat(coef(f)[["A"]], sqrt(vcov(f)["A", "A"]), "\\n")`);
  const [est, se] = txt.trim().split(/\s+/).map(Number);
  rec('Wald estimand vs 2SLS', Math.abs(iv.wald - est) < 4.5 * se, () => `v${it}: DAGgl ${iv.wald} ivreg ${est} (SE ${se})`);
  if (iv.valid) rec('valid instrument: Wald = LATE', Math.abs(iv.wald - iv.late) < 1e-9, () => `v${it}: Wald ${iv.wald} LATE ${iv.late}`);
}
for (const [k, [p, f]] of Object.entries(tally)) console.log(`${f ? 'FAIL' : 'ok  '} ${k}: ${p} pass, ${f} fail`);
