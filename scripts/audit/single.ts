/**
 * Randomized audit of the single-time engine against exact enumeration and large simulations.
 *   npx vite-node scripts/audit/single.ts <seed> <graphs>
 */
import { analyze, descendants, indexGraph } from '../../src/daggl/engine/graph';
import { computeTruth, drawNoise, generate, observationWeights } from '../../src/daggl/engine/simulate';
import { exactEligible, walk } from '../../src/daggl/engine/exact';
import { topoOrder } from '../../src/daggl/engine/graph';
import { modelCheck } from '../../src/daggl/engine/modelcheck';
import { estimate } from '../../src/daggl/engine/estimators';
import { mediationConditions, mediationFormula, mediationTruth } from '../../src/daggl/engine/mediation';
import { frontDoorAnalysis, instrumentAnalysis } from '../../src/daggl/engine/identification';
import { effectiveSpec, observationCovariates } from '../../src/daggl/engine/missing';
import { Rng } from '../../src/daggl/engine/stats';
import type { AnalysisSpec, Dag } from '../../src/daggl/engine/types';
import { randomAdjust, randomDag, reweight, rng } from './gen';

const seed = +(process.argv[2] ?? 1), G = +(process.argv[3] ?? 200), only = process.argv[4];
const r = rng(seed);
let nInsuff = 0, insuffBiased = 0;
const tally = new Map<string, { pass: number; fail: number; ex: string[] }>();
const rec = (k: string, ok: boolean, info: () => string) => {
  const t = tally.get(k) ?? { pass: 0, fail: 0, ex: [] }; tally.set(k, t);
  if (ok) t.pass++; else { t.fail++; if (t.ex.length < 3) t.ex.push(info()); }
};
const show = (d: Dag) => `${d.edges.map((e) => `${e.from}>${e.to}`).join(' ')} | ${d.nodes.map((n) => `${n.id}${n.unobserved ? '(u)' : ''}${n.kind === 'continuous' ? '(c)' : ''}${n.scale && n.scale !== 'OR' ? `(${n.scale})` : ''}${n.inter?.length ? '(x)' : ''}${n.measures ? `(m:${n.measures})` : ''}${n.missingOf ? '(R)' : ''}`).join(' ')}`;
const truthRD = (d: Dag) => { const t = computeTruth(d, { adjust: [], selectOn: [] }, 1); return t.mu1 - t.mu0; };
const want = (k: string) => !only || only === k;

/** E[Y | A, Z] and P(A, Z) in the population, optionally restricted to S = 1. */
function cellsOf(d: Dag, Z: string[], sel: string[]) {
  const pos = new Map(topoOrder(d).map((id, k) => [id, k]));
  const c = new Map<string, { p: number[]; py: number[] }>();
  walk(d, new Map(), { leaf: (v, p, y) => {
    if (!sel.every((s) => v[pos.get(s)!] === 1)) return;
    const k = Z.map((z) => v[pos.get(z)!]).join(); const a = v[pos.get('A')!];
    const x = c.get(k) ?? { p: [0, 0], py: [0, 0] }; x.p[a] += p; x.py[a] += p * y; c.set(k, x);
  } });
  return c;
}

for (let it = 0; it < G; it++) {
  // ---- T1: identification without selection, exact ----
  if (want('T1')) {
    const d = randomDag(r, { scales: true, inter: true, contY: true, measures: true });
    if (d && exactEligible(d)) {
      const Z = randomAdjust(r, d);
      const an = analyze(d, Z, []);
      const mc = modelCheck(d, { adjust: Z, selectOn: [] }, { modelForm: 'saturated', truncate: null, seed: 1 });
      const yb = d.nodes.find((n) => n.id === 'Y')!.kind === 'binary', k = yb ? 'RD' : 'MD';
      if (mc.standardized) {
        const tr = truthRD(d), st = mc.standardized[k]!;
        if (an.valid) {
          rec('T1 valid => standardization = truth', Math.abs(st - tr) < 1e-9, () => `${show(d)} Z=${Z} st=${st} truth=${tr}`);
          for (const e of ['gcomp', 'iptw', 'aipw'] as const) rec(`T1 valid => saturated ${e} limit = truth`, Math.abs(mc.limits[e]![k]! - tr) < 1e-8, () => `${show(d)} Z=${Z} ${mc.limits[e]![k]} vs ${tr}`);
        } else {
          let miss = Math.abs(st - tr) > 1e-7;
          for (let t = 0; t < 4 && !miss; t++) {
            const d2 = reweight(r, d); if (!d2) continue;
            const m2 = modelCheck(d2, { adjust: Z, selectOn: [] }, { modelForm: 'saturated', truncate: null, seed: 1 });
            if (m2.standardized) miss = Math.abs(m2.standardized[k]! - truthRD(d2)) > 1e-7;
          }
          rec('T1 not valid => biased for some weights', miss, () => `${show(d)} Z=${Z}`);
        }
        // T5-lite: closed-form internal consistency of the main-effects limits.
        const mm = modelCheck(d, { adjust: Z, selectOn: [] }, { modelForm: 'main', truncate: null, seed: 1 });
        if (mm.standardized) {
          const s = mm.standardized[k]!;
          if (mm.outcome.correct) rec('T5 outcome model "correct" => main g-comp = standardization', Math.abs(mm.limits.gcomp![k]! - s) < 1e-6, () => `${show(d)} Z=${Z}`);
          if (mm.ps.correct) rec('T5 PS model "correct" => main IPTW = standardization', Math.abs(mm.limits.iptw![k]! - s) < 1e-6, () => `${show(d)} Z=${Z}`);
          if (mm.ps.correct || mm.outcome.correct) rec('T5 either "correct" => main AIPW = standardization', Math.abs(mm.limits.aipw![k]! - s) < 1e-6, () => `${show(d)} Z=${Z}`);
        }
      }
    }
  }
  // ---- T2-T4: selection ----
  if (want('T2')) {
    const d = randomDag(r, { scales: true, select: true });
    if (d && exactEligible(d) && d.nodes.some((n) => n.id === 'S')) {
      const Z = randomAdjust(r, d), sel = ['S'];
      const an = analyze(d, Z, sel);
      const pre = !descendants(indexGraph(d), 'A').has('S');
      const sp: AnalysisSpec = { adjust: Z, selectOn: sel };
      const mc = modelCheck(d, sp, { modelForm: 'saturated', truncate: null, seed: 1 });
      const tr = computeTruth(d, sp, 1);
      if (pre && mc.standardized && tr.selected) {
        const st = mc.standardized.RD!, ts = tr.selected.marginal.RD!;
        if (an.valid) rec('T2 valid, pre-exposure selection => standardization = selected-population truth', Math.abs(st - ts) < 1e-9, () => `${show(d)} Z=${Z} ${st} vs ${ts}`);
        else {
          let miss = Math.abs(st - ts) > 1e-7;
          for (let t = 0; t < 4 && !miss; t++) {
            const d2 = reweight(r, d); if (!d2) continue;
            const m2 = modelCheck(d2, sp, { modelForm: 'saturated', truncate: null, seed: 1 }); const t2 = computeTruth(d2, sp, 1);
            if (m2.standardized && t2.selected) miss = Math.abs(m2.standardized.RD! - t2.selected.marginal.RD!) > 1e-7;
          }
          rec('T2 not valid, pre-exposure selection => biased for some weights', miss, () => `${show(d)} Z=${Z}`);
        }
      }
      if (an.selection?.outcomeIndependent) {
        const a = cellsOf(d, Z, []), b = cellsOf(d, Z, sel);
        let ok = true;
        for (const [k, cb] of b) for (const av of [0, 1]) if (cb.p[av] > 1e-12) { const ca = a.get(k)!; if (Math.abs(cb.py[av] / cb.p[av] - ca.py[av] / ca.p[av]) > 1e-9) ok = false; }
        rec('T3 outcomeIndependent => E[Y|A,Z] same in sample and source', ok, () => `${show(d)} Z=${Z}`);
      }
      if (an.selection?.oddsRatioPreserved) {
        const a = cellsOf(d, Z, []), b = cellsOf(d, Z, sel);
        const or = (c: { p: number[]; py: number[] }) => { const m1 = c.py[1] / c.p[1], m0 = c.py[0] / c.p[0]; return (m1 / (1 - m1)) / (m0 / (1 - m0)); };
        let ok = true;
        for (const [k, cb] of b) if (cb.p[0] > 1e-12 && cb.p[1] > 1e-12) if (Math.abs(Math.log(or(cb)) - Math.log(or(a.get(k)!))) > 1e-8) ok = false;
        rec('T4 oddsRatioPreserved => stratum ORs same in sample and source', ok, () => `${show(d)} Z=${Z}`);
      }
    }
  }
  // ---- T6: exact truth vs simulated truth (every feature) ----
  if (want('T6') && it % 4 === 0) {
    const d = randomDag(r, { scales: true, inter: true, contY: true, measures: true });
    if (d && exactEligible(d)) {
      const Z = randomAdjust(r, d).filter((z) => !descendants(indexGraph(d), 'A').has(z));
      const sp = { adjust: Z, selectOn: [] };
      const ex = computeTruth(d, sp, 1), si = computeTruth(d, sp, 3, 400_000, 'simulate');
      const k = d.nodes.find((n) => n.id === 'Y')!.kind === 'binary' ? 'RD' : 'MD';
      rec('T6 exact truth = simulated truth (marginal)', Math.abs(ex.marginal[k]! - si.marginal[k]!) < 4.5 * si.se[k]! + 1e-12, () => `${show(d)} ${ex.marginal[k]} vs ${si.marginal[k]} se ${si.se[k]}`);
      if (ex.conditional !== null && si.conditional !== null && si.conditionalSe) rec('T6 exact conditional = simulated conditional', Math.abs(ex.conditional - si.conditional) < 4.5 * si.conditionalSe + 1e-9, () => `${show(d)} Z=${Z} ${ex.conditional} vs ${si.conditional} se ${si.conditionalSe}`);
    }
  }
  // ---- T7: estimator code vs closed-form limits ----
  if (want('T7') && it % 4 === 1) {
    const d = randomDag(r, { scales: true, inter: true, contY: true });
    if (d && exactEligible(d)) {
      const Z = randomAdjust(r, d);
      const yb = d.nodes.find((n) => n.id === 'Y')!.kind === 'binary', k = yb ? 'RD' : 'MD';
      const N = 300_000, data = generate(d, drawNoise(d, N, new Rng(seed * 1000 + it)), N);
      for (const form of ['main', 'saturated'] as const) {
        const mc = modelCheck(d, { adjust: Z, selectOn: [] }, { modelForm: form, truncate: null, seed: 1 });
        if (mc.positivityViolated) continue;
        const est = estimate(data, 'A', 'Y', Z, yb, { estimators: ['crude', 'regression', 'gcomp', 'iptw', 'aipw'], truncate: null, bootstrap: 0, modelForm: form }).out;
        for (const e of ['crude', 'gcomp', 'iptw', 'aipw'] as const) {
          const lim = mc.limits[e]?.[k], o = est[e];
          if (lim === undefined || !o.ok) continue;
          const se = e === 'gcomp' ? est.aipw.se[k]! : o.se[k]!;
          rec(`T7 ${e} (${form}) on 300k = its closed-form limit`, Math.abs(o.theta[k]! - lim) < 5 * se, () => `${show(d)} Z=${Z} est ${o.theta[k]} lim ${lim} se ${se}`);
        }
        const rl = mc.limits.regression?.[yb ? 'OR' : 'MD'], ro = est.regression;
        if (rl !== undefined && ro.ok) rec('T7 regression coefficient on 300k = its closed-form limit', Math.abs(ro.theta[yb ? 'OR' : 'MD']! - rl) < 5 * ro.se[yb ? 'OR' : 'MD']!, () => `${show(d)} Z=${Z} ${ro.theta[yb ? 'OR' : 'MD']} vs ${rl}`);
      }
    }
  }
  // ---- T8: mediation ----
  if (want('T8')) {
    const d = randomDag(r, { scales: true, mediator: true, contY: true });
    if (d && exactEligible(d)) {
      const C = d.nodes.filter((n) => n.id.startsWith('L') && !n.unobserved && r() < 0.6).map((n) => n.id);
      const mc = mediationConditions(d, 'M', C), f = mediationFormula(d, 'M', C), t = mediationTruth(d, 'M');
      if (f) {
        const err = Math.max(Math.abs(f.y1 - t.y1), Math.abs(f.y0 - t.y0), Math.abs(f.y10 - t.y10));
        if (mc.identified) rec('T8 mediation identified => formula = cross-world truth', err < 1e-9, () => `${show(d)} C=${C} err ${err}`);
        else if (descendants(indexGraph(d), 'A').has('M') && descendants(indexGraph(d), 'M').has('Y')) {
          let miss = err > 1e-7;
          for (let k = 0; k < 4 && !miss; k++) { const d2 = reweight(r, d); if (!d2) continue; const f2 = mediationFormula(d2, 'M', C), t2 = mediationTruth(d2, 'M'); if (f2) miss = Math.abs(f2.y10 - t2.y10) > 1e-7 || Math.abs(f2.y1 - t2.y1) > 1e-7 || Math.abs(f2.y0 - t2.y0) > 1e-7; }
          rec('T8 mediation not identified => formula wrong for some weights', miss, () => `${show(d)} C=${C} ${mc.conditions.filter((c) => !c.ok).map((c) => c.text).join(' / ')}`);
        }
      }
    }
  }
  // ---- T9: instruments and front door ----
  if (want('T9')) {
    const d = randomDag(r, { scales: true, mediator: true });
    if (d && exactEligible(d)) {
      for (const n of d.nodes) {
        if (n.id === 'A' || n.id === 'Y' || n.unobserved || n.kind !== 'binary') continue;
        const iv = instrumentAnalysis(d, n.id);
        if (!('reason' in iv) && iv.valid) rec('T9 IV valid => Wald = true LATE', Math.abs(iv.wald - iv.late) < 1e-8, () => `${show(d)} Z=${n.id} ${iv.wald} vs ${iv.late}`);
        const fd = frontDoorAnalysis(d, n.id);
        if (!('reason' in fd) && fd.valid && fd.est) rec('T9 front door valid => estimand = truth', Math.abs(fd.est.y1 - fd.truth.y1) < 1e-9 && Math.abs(fd.est.y0 - fd.truth.y0) < 1e-9, () => `${show(d)} M=${n.id}`);
        if (!('reason' in fd) && !fd.valid && fd.est && fd.conditions[0].ok) {
          let miss = Math.abs(fd.est.y1 - fd.truth.y1) > 1e-7 || Math.abs(fd.est.y0 - fd.truth.y0) > 1e-7;
          for (let k = 0; k < 4 && !miss; k++) { const d2 = reweight(r, d); if (!d2) continue; const f2 = frontDoorAnalysis(d2, n.id); if (!('reason' in f2) && f2.est) miss = Math.abs(f2.est.y1 - f2.truth.y1) > 1e-7 || Math.abs(f2.est.y0 - f2.truth.y0) > 1e-7; }
          rec('T9 front door not valid => estimand wrong for some weights', miss, () => `${show(d)} M=${n.id}`);
        }
      }
    }
  }
  // ---- T10: missing data and IPCW ----
  if (want('T10')) {
    const d = randomDag(r, { missing: true });
    const R = d?.nodes.find((n) => n.missingOf);
    if (d && R && exactEligible(d)) {
      const Z = randomAdjust(r, d);
      const sp = effectiveSpec(d, { adjust: Z, selectOn: [] });
      const cov = observationCovariates(d, sp);
      const fullValid = analyze(d, Z, []).valid;
      if (cov && fullValid) {
        const N = 300_000;
        let data = generate(d, drawNoise(d, N, new Rng(seed * 77 + it)), N);
        const w0 = observationWeights(d, sp, data, 'saturated');
        if (!w0) continue;
        const w = w0;
        const keep: number[] = []; for (let i = 0; i < N; i++) if (sp.selectOn.every((s) => data.get(s)![i] === 1)) keep.push(i);
        const sub = new Map([...data].map(([k, v]) => [k, Float64Array.from(keep, (i) => v[i])]));
        const out = estimate(sub, 'A', 'Y', Z, true, { estimators: ['ipcw', 'aipw'], truncate: null, bootstrap: 0, modelForm: 'saturated' }, undefined, Float64Array.from(keep, (i) => w[i])).out;
        const tr = truthRD(d);
        if (out.ipcw.ok) {
          const z = Math.abs(out.ipcw.theta.RD! - tr) / out.ipcw.se.RD!;
          if (cov.sufficient) rec('T10 IPCW "sufficient" + valid set => IPCW consistent', z < 5, () => `${show(d)} Z=${Z} W=${cov.W} ipcw ${out.ipcw.theta.RD} truth ${tr} z ${z.toFixed(1)}`);
          else nInsuff++, insuffBiased += z > 5 ? 1 : 0;
        }
      }
    }
  }
}
console.log('IPCW insufficient cases', nInsuff, 'of which biased at this weight draw', insuffBiased);
for (const [k, t] of [...tally].sort()) {
  console.log(`${t.fail ? 'FAIL' : 'ok  '} ${k}: ${t.pass} pass, ${t.fail} fail`);
  for (const e of t.ex) console.log('       e.g.', e);
}
