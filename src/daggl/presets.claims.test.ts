import { H, R, W } from './components/Canvas';
/**
 * Every number and qualitative claim stated in a scenario's text, recomputed from its model.
 * If a scenario's parameters change, these fail until the text is updated.
 */
import { describe, expect, it } from 'vitest';
import { PRESETS } from './presets';
import { computeTruth, runSimulation } from './engine/simulate';
import { modelCheck } from './engine/modelcheck';
import { compareSets, pathBias } from './engine/diagnostics';
import { coefficientMeanings, optimalSet } from './engine/covariates';
import { confoundingBounds, eValue } from './engine/sensitivity';
import { mediationConditions, mediationFormula, mediationTruth } from './engine/mediation';
import { effectiveSpec } from './engine/missing';
import { instrumentAnalysis } from './engine/identification';
import { analyze } from './engine/graph';
import { tvLimits, tvSetup, tvTruth, type TVSetup } from './engine/timevarying';
import type { AnalysisSpec, Dag } from './engine/types';

const P = (id: string) => structuredClone(PRESETS.find((p) => p.id === id)!);
const rr = (x: number | undefined) => Math.exp(x!);
const none: AnalysisSpec = { adjust: [], selectOn: [] };
/** Large-sample value of the crude contrast in the analyzed population, exactly. */
const crudeLimit = (dag: Dag, spec: AnalysisSpec) => {
  const c = compareSets(dag, spec, [{ set: [], tags: [] }], { seed: 1, n: 1000, modelForm: 'main' });
  const t = computeTruth(dag, none, 1).marginal;
  return { RR: c.rows[0].bias!.RR! + t.RR!, RD: c.rows[0].bias!.RD! + t.RD! };
};

/** Large-sample value of nonparametric adjustment for the scenario's set, on the log RR scale. */
const crudeLimitFor = (dag: Dag, spec: AnalysisSpec) => {
  const c = compareSets(dag, spec, [{ set: spec.adjust, tags: [] }], { seed: 1, n: 1000, modelForm: 'main' });
  return c.rows[0].bias!.RR! + c.truth.RR!;
};

describe('scenario claims', () => {
  it('Simpson: truth RR 0.72, crude RR 1.60; with L → A reversed, L is a mediator', () => {
    const p = P('simpson');
    expect(rr(computeTruth(p.dag, none, 1).marginal.RR)).toBeCloseTo(0.72, 2);
    expect(rr(crudeLimit(p.dag, none).RR)).toBeCloseTo(1.60, 2);
    const e = p.dag.edges.find((x) => x.from === 'L' && x.to === 'A')!;
    [e.from, e.to] = [e.to, e.from];
    const an = analyze(p.dag, ['L'], []);
    expect(an.valid).toBe(false);
    expect(an.problems.some((x) => x.kind === 'mediator')).toBe(true);
    expect(analyze(p.dag, [], []).minimalSets).toEqual([[]]);
  });

  it('birth weight: truth RR 1.59, RR among LBW 0.79; the collider path carries the bias; without U → Death the RR among LBW is about 1.5', () => {
    const p = P('birthweight');
    expect(rr(computeTruth(p.dag, none, 1).marginal.RR)).toBeCloseTo(1.59, 2);
    const inLbw = rr(crudeLimit(p.dag, p.spec).RR);
    expect(inLbw).toBeCloseTo(0.79, 2);
    const pb = pathBias(p.dag, p.spec, { seed: 1, modelForm: 'main' });
    const paths = pb.rows.filter((r) => r.kind === 'path');
    expect(paths.map((r) => r.path)).toEqual(['Smoking → LBW ← U → Death']);
    expect(paths[0].bias!.RR!).toBeLessThan(-0.6);
    // Remove U → Death (OR 1).
    p.dag.edges.find((x) => x.from === 'U' && x.to === 'Death')!.weight = 0;
    const noU = rr(crudeLimit(p.dag, p.spec).RR);
    expect(noU).toBeCloseTo(1.43, 2);
    // Every estimator finds smoking protective at the scenario's sample size.
    const r = runSimulation(P('birthweight').dag, p.spec, { n: 5000, reps: 100, seed: 2026, estimators: ['crude', 'gcomp', 'iptw', 'aipw'], truncate: null, bootstrap: 0 });
    for (const m of r.metrics.filter((x) => x.scale === 'RR')) expect(Math.exp(m.mean)).toBeLessThan(0.85);
  });

  it('Table 2: HIV coefficient is the effect; smoking and age are direct effects; an unmeasured smoking–stroke confounder breaks only smoking; for smoking the set is {Age}', () => {
    const p = P('table2');
    expect(analyze(p.dag, p.spec.adjust, []).valid).toBe(true);
    const ms = coefficientMeanings(p.dag, p.spec.adjust, []);
    expect(ms.map((m) => [m.id, m.kind])).toEqual([['Age', 'direct'], ['Smoking', 'direct']]);
    expect(ms[1].heldFixed).toEqual(['HIV']);
    const q = P('table2');
    q.dag.nodes.push({ id: 'U', label: 'U', x: 0, y: 0, kind: 'binary', base: 0.3, noiseSd: 1, unobserved: true });
    q.dag.edges.push({ id: 'u1', from: 'U', to: 'Smoking', weight: 1 }, { id: 'u2', from: 'U', to: 'Stroke', weight: 1 });
    expect(analyze(q.dag, q.spec.adjust, []).valid).toBe(true);
    expect(coefficientMeanings(q.dag, q.spec.adjust, []).find((m) => m.id === 'Smoking')!.kind).toBe('none');
    const s = P('table2');
    s.dag.exposure = 'Smoking';
    expect(analyze(s.dag, [], []).minimalSets).toEqual([['Age']]);
  });

  it('precision: O = {C, P}; {C, Z} needs about 50% more people than {C, P} on the RD scale; the empirical SE follows the same order', () => {
    const p = P('precision');
    expect(optimalSet(p.dag).set).toEqual(['C', 'P']);
    const sets = [['C', 'P'], ['C'], ['C', 'Z']];
    const cmp = compareSets(p.dag, p.spec, sets.map((set) => ({ set, tags: [] })), { seed: 1, n: 1000, modelForm: 'main' });
    const se = cmp.rows.map((r) => r.se!.RD!);
    expect((se[2] / se[0]) ** 2).toBeGreaterThan(1.45);
    expect((se[2] / se[0]) ** 2).toBeLessThan(1.56);
    for (const r of cmp.rows) expect(Math.abs(r.bias!.RD!)).toBeLessThan(1e-12);
    const emp = sets.map((set) => runSimulation(p.dag, { adjust: set, selectOn: [] }, { n: 1000, reps: 400, seed: 5, estimators: ['aipw'], truncate: null, bootstrap: 0 }).metrics.find((m) => m.scale === 'RD')!.empSE);
    expect(emp[0]).toBeLessThan(emp[1]);
    expect(emp[1]).toBeLessThan(emp[2]);
  });

  it('existing scenarios: mediator total RD 0.13 and direct 0.05; modification RR 2.0 and 1.25; mismeasured 1.60 vs 1.82 vs 1.37', () => {
    const m = P('mediator');
    expect(computeTruth(m.dag, none, 1).marginal.RD).toBeCloseTo(0.13, 10);
    expect(modelCheck(m.dag, { adjust: ['M'], selectOn: [] }, { modelForm: 'saturated', truncate: null, seed: 1 }).standardized!.RD).toBeCloseTo(0.05, 10);
    const e = P('modification');
    const lv = computeTruth(e.dag, e.spec, 1).byModifier!;
    expect(rr(lv[0].marginal.RR)).toBeCloseTo(2, 10);
    expect(rr(lv[1].marginal.RR)).toBeCloseTo(1.25, 10);
    expect(lv[0].marginal.RD).toBeCloseTo(0.1, 10);
    const x = P('mismeasured');
    const c = modelCheck(x.dag, x.spec, { modelForm: 'saturated', truncate: null, seed: 1 });
    expect(rr(c.standardized!.RR)).toBeCloseTo(1.60, 2);
    expect(rr(c.limits.crude!.RR)).toBeCloseTo(1.82, 2);
    expect(rr(computeTruth(x.dag, none, 1).marginal.RR)).toBeCloseTo(1.37, 2);
  });
  it('E-value: adjusted RR 1.79, truth 1.41, E-value 2.98; U about 2.1 and 2.5 to 2.7; B about 1.47; bias 1.26 to 1.29', () => {
    const p = P('evalue');
    const obs = rr(crudeLimitFor(p.dag, p.spec));
    expect(obs).toBeCloseTo(1.79, 2);
    expect(rr(computeTruth(p.dag, none, 1).marginal.RR)).toBeCloseTo(1.41, 2);
    expect(eValue(obs)).toBeCloseTo(2.98, 1);
    const b = confoundingBounds(p.dag, p.spec);
    if ('reason' in b) throw new Error(b.reason);
    for (const s of b.strata) {
      expect(s.rrEU).toBeGreaterThan(2.0); expect(s.rrEU).toBeLessThan(2.2);
      expect(s.rrUD).toBeGreaterThan(2.5); expect(s.rrUD).toBeLessThan(2.75);
      expect(s.bound).toBeCloseTo(1.47, 1);
      expect(s.biasRatio).toBeGreaterThan(1.255); expect(s.biasRatio).toBeLessThan(1.295);
      expect(s.holds).toBe(true);
    }
  });
  it('mediation: TE 0.151 = NDE 0.073 + NIE 0.078; CDE 0.05 and 0.15; adjusting for M 0.084; variants with U and L', () => {
    const p = P('mediation');
    const t = mediationTruth(p.dag, 'M');
    expect(t.y1 - t.y0).toBeCloseTo(0.151, 3);
    expect(t.y10 - t.y0).toBeCloseTo(0.073, 3);
    expect(t.y1 - t.y10).toBeCloseTo(0.078, 3);
    expect(t.cde!.m0[1] - t.cde!.m0[0]).toBeCloseTo(0.05, 10);
    expect(t.cde!.m1[1] - t.cde!.m1[0]).toBeCloseTo(0.15, 10);
    const f = mediationFormula(p.dag, 'M', ['C'])!;
    expect(f.adjustedForM).toBeCloseTo(0.084, 3);
    expect(f.y10).toBeCloseTo(t.y10, 12);
    expect(mediationConditions(p.dag, 'M', ['C']).identified).toBe(true);
    const u = P('mediation');
    u.dag.nodes.push({ id: 'U', label: 'U', x: 0, y: 0, kind: 'binary', base: 0.3, noiseSd: 1, unobserved: true });
    u.dag.edges.push({ id: 'u1', from: 'U', to: 'M', weight: 1.4 }, { id: 'u2', from: 'U', to: 'Y', weight: 0.2 });
    const tu = mediationTruth(u.dag, 'M'), fu = mediationFormula(u.dag, 'M', ['C'])!;
    expect(Math.abs((fu.y10 - fu.y0) - (tu.y10 - tu.y0))).toBeGreaterThan(0.01);
    expect(fu.y1 - fu.y0).toBeCloseTo(tu.y1 - tu.y0, 10);
    const l = P('mediation');
    l.dag.nodes.push({ id: 'L', label: 'L', x: 0, y: 0, kind: 'binary', base: 0.3, noiseSd: 1, unobserved: false });
    l.dag.edges.push({ id: 'l1', from: 'A', to: 'L', weight: 1.1 }, { id: 'l2', from: 'L', to: 'M', weight: 1.1 }, { id: 'l3', from: 'L', to: 'Y', weight: 0.1 });
    expect(mediationConditions(l.dag, 'M', ['C']).exposureInduced).toEqual(['L']);
    const z = P('mediation');
    z.dag.nodes.find((n) => n.id === 'Y')!.inter = [{ a: 'A', b: 'M', weight: 0 }];
    const tz = mediationTruth(z.dag, 'M');
    expect(tz.y10 - tz.y0).toBeCloseTo(tz.cde!.m0[1] - tz.cde!.m0[0], 12);
    expect(tz.cde!.m1[1] - tz.cde!.m1[0]).toBeCloseTo(tz.cde!.m0[1] - tz.cde!.m0[0], 12);
  });
  it('missing outcome: complete-case RD 0.112 vs true 0.141; with L 0.135; IPCW unbiased; MNAR stays biased; MCAR unbiased', () => {
    const p = P('missing');
    const limit = (dag: Dag, adjust: string[]) => {
      const spec = effectiveSpec(dag, { adjust, selectOn: [] });
      const c = compareSets(dag, spec, [{ set: adjust, tags: [] }], { seed: 1, n: 1000, modelForm: 'main' });
      return c.rows[0].bias!.RD! + c.truth.RD!;
    };
    expect(computeTruth(p.dag, none, 1).marginal.RD).toBeCloseTo(0.141, 3);
    expect(limit(p.dag, [])).toBeCloseTo(0.112, 3);
    expect(limit(p.dag, ['L'])).toBeCloseTo(0.135, 3);
    const run = (dag: Dag) => runSimulation(dag, effectiveSpec(dag, { adjust: [], selectOn: [] }), { n: 1000, reps: 300, seed: 4, estimators: ['crude', 'ipcw'], truncate: null, bootstrap: 0 }).metrics.filter((m) => m.scale === 'RD');
    const [crude, ipcw] = run(p.dag);
    expect(Math.abs(crude.bias)).toBeGreaterThan(5 * crude.biasSe);
    expect(Math.abs(ipcw.bias)).toBeLessThan(3.5 * ipcw.biasSe);
    const mnar = P('missing');
    mnar.dag.edges.push({ id: 'yr', from: 'Y', to: 'R_Y', weight: Math.log(0.3) });
    const [, ipcw2] = run(mnar.dag);
    expect(Math.abs(ipcw2.bias)).toBeGreaterThan(5 * ipcw2.biasSe);
    const mcar = P('missing');
    mcar.dag.edges = mcar.dag.edges.filter((e) => e.to !== 'R_Y');
    expect(limit(mcar.dag, [])).toBeCloseTo(computeTruth(mcar.dag, none, 1).marginal.RD!, 10);
  });
  it('case-control: Y 2.4%; true OR 1.99, RR 1.96; conditional OR 2.00 preserved; A → S breaks it; baseline 0.2 separates OR and RR', () => {
    const p = P('casecontrol');
    const t = computeTruth(p.dag, p.spec, 1);
    expect(rr(t.marginal.OR)).toBeCloseTo(1.99, 2);
    expect(rr(t.marginal.RR)).toBeCloseTo(1.96, 2);
    expect(rr(t.conditional!)).toBeCloseTo(2.0, 2);
    const an = analyze(p.dag, p.spec.adjust, p.spec.selectOn);
    expect(an.selection!.oddsRatioPreserved).toBe(true);
    // The logistic coefficient in the case-control population equals the population conditional OR.
    const mc = modelCheck(p.dag, p.spec, { modelForm: 'main', truncate: null, seed: 1 });
    expect(rr(mc.limits.regression!.OR)).toBeCloseTo(2.0, 1);
    expect(analyze(p.dag, [], p.spec.selectOn).selection!.oddsRatioPreserved).toBe(false);
    const q = P('casecontrol');
    q.dag.edges.push({ id: 'as', from: 'A', to: 'S', weight: 0 });
    expect(analyze(q.dag, q.spec.adjust, q.spec.selectOn).selection!.oddsRatioPreserved).toBe(false);
    const r = P('casecontrol');
    r.dag.nodes.find((n) => n.id === 'Y')!.base = 0.2;
    const tr = computeTruth(r.dag, none, 1).marginal;
    expect(rr(tr.OR) - rr(tr.RR)).toBeGreaterThan(0.3);
  });
  it('instrument: crude 0.318, ATE 0.170, LATE 0.109 among 39.8% compliers; interaction 0 gives LATE = ATE; Z → Y breaks exclusion', () => {
    const p = P('instrument');
    expect(analyze(p.dag, [], []).valid).toBe(false);
    const c = compareSets(p.dag, none, [{ set: [], tags: [] }], { seed: 1, n: 1000, modelForm: 'main' });
    expect(c.rows[0].bias!.RD! + c.truth.RD!).toBeCloseTo(0.318, 3);
    const r = instrumentAnalysis(p.dag, 'Z');
    if ('reason' in r) throw new Error(r.reason);
    expect(r.valid).toBe(true);
    expect(r.ate).toBeCloseTo(0.17, 10);
    expect(r.late).toBeCloseTo(0.109, 3);
    expect(r.wald).toBeCloseTo(r.late, 10);
    expect(r.compliers).toBeCloseTo(0.398, 3);
    const q = P('instrument');
    q.dag.nodes.find((n) => n.id === 'Y')!.inter![0].weight = 0;
    const r2 = instrumentAnalysis(q.dag, 'Z');
    if ('reason' in r2) throw new Error(r2.reason);
    expect(r2.wald).toBeCloseTo(r2.ate, 10);
    q.dag.edges.push({ id: 'zy', from: 'Z', to: 'Y', weight: 0.1 });
    const r3 = instrumentAnalysis(q.dag, 'Z');
    if ('reason' in r3) throw new Error(r3.reason);
    expect(r3.conditions[2].ok).toBe(false);
    expect(Math.abs(r3.wald - r3.ate)).toBeGreaterThan(0.1);
  });

  it('corrected step claims: mediator, M-bias, amplification, modification, case-control, Simpson, Table 2', () => {
    // Mediator: adjusting for M, g-computation with main effects 0.045, saturated 0.05, AIPW 0.05.
    const med = P('mediator');
    const sM = { adjust: ['M'], selectOn: [] };
    const mMain = modelCheck(med.dag, sM, { modelForm: 'main', truncate: null, seed: 1 }).limits;
    const mSat = modelCheck(med.dag, sM, { modelForm: 'saturated', truncate: null, seed: 1 }).limits;
    expect(mMain.gcomp!.RD).toBeCloseTo(0.0455, 4);
    expect(mMain.aipw!.RD).toBeCloseTo(0.05, 3);
    expect(mSat.gcomp!.RD).toBeCloseTo(0.05, 10);

    // M-bias: unticking Unmeasured on U1 keeps ∅ as the only minimal set and makes {C, U1} sufficient.
    const mb = P('mbias');
    mb.dag.nodes.find((n) => n.id === 'U1')!.unobserved = false;
    const anM = analyze(mb.dag, [], []);
    expect(anM.minimalSets).toEqual([[]]);
    expect(analyze(mb.dag, ['C', 'U1'], []).valid).toBe(true);
    expect(analyze(mb.dag, ['C'], []).valid).toBe(false);

    // Amplification: the Z-adjusted large-sample bias barely moves as Z → A strengthens; the unadjusted one falls.
    const amp = P('amplification');
    const za = amp.dag.edges.find((e) => e.from === 'Z' && e.to === 'A')!;
    const biasAt = (w: number, adj: string[]) => { za.weight = w; const b = compareSets(amp.dag, { adjust: adj, selectOn: [] }, [{ set: adj, tags: [] }], { seed: 1, n: 1000, modelForm: 'main' }).rows[0].bias!; return b.MD ?? b.RR!; };
    const adjLo = biasAt(0.5, ['Z']), adjHi = biasAt(3, ['Z']), unLo = biasAt(0.5, []), unHi = biasAt(3, []);
    expect(Math.abs(adjHi - adjLo)).toBeLessThan(0.03);
    expect(unLo - unHi).toBeGreaterThan(0.15);

    // Modification: as loaded, main-effects g-computation converges to an RD of 0.095 instead of 0.100;
    // switching to RD and setting an A × L interaction of 0.1 gives RDs of 0.1 and 0.2.
    const mod = P('modification');
    const lim = modelCheck(mod.dag, mod.spec, { modelForm: 'main', truncate: null, seed: 1 }).limits.gcomp!.RD!;
    expect(lim).toBeCloseTo(0.095, 3);
    const y = mod.dag.nodes.find((n) => n.id === mod.dag.outcome)!;
    y.inter = [{ a: 'A', b: 'L', weight: 0.1 }];
    const by = computeTruth(mod.dag, mod.spec, 1).byModifier!;
    expect(by[0].marginal.RD).toBeCloseTo(0.1, 10);
    expect(by[1].marginal.RD).toBeCloseTo(0.2, 10);

    // Case-control: marginal OR standardized to the sample is 1.91.
    const cc = P('casecontrol');
    const ccLim = modelCheck(cc.dag, cc.spec, { modelForm: 'main', truncate: null, seed: 1 }).limits;
    expect(rr(ccLim.gcomp!.OR)).toBeCloseTo(1.91, 2);

    // Simpson: after reversing L → A, L is a mediator and the only minimal set is empty.
    const sp = P('simpson');
    const la = sp.dag.edges.find((e) => e.from === 'L' && e.to === 'A')!;
    la.from = 'A'; la.to = 'L';
    expect(analyze(sp.dag, ['L'], []).valid).toBe(false);
    expect(analyze(sp.dag, [], []).minimalSets).toEqual([[]]);

    // Table 2: with U → Smoking and U → Stroke, smoking and age lose meaning, the HIV set stays sufficient.
    const t2 = P('table2');
    t2.dag.nodes.push({ id: 'U', label: 'U', x: 0, y: 0, kind: 'binary', base: 0.3, noiseSd: 1, unobserved: true });
    const sm = t2.dag.nodes.find((n) => n.label === 'Smoking')!.id, st = t2.dag.outcome!, age = t2.dag.nodes.find((n) => n.label === 'Age')!.id;
    t2.dag.edges.push({ id: 'u1', from: 'U', to: sm, weight: 1 }, { id: 'u2', from: 'U', to: st, weight: 1 });
    const kinds = Object.fromEntries(coefficientMeanings(t2.dag, t2.spec.adjust, []).map((c) => [c.id, c.kind]));
    expect(kinds[sm]).toBe('none');
    expect(kinds[age]).toBe('none');
    expect(analyze(t2.dag, t2.spec.adjust, []).valid).toBe(true);

    // E-value strata: RR with A 2.0 to 2.1, bounding factor 1.47 to 1.48.
    const ev = P('evalue');
    const b = confoundingBounds(ev.dag, ev.spec);
    if ('reason' in b) throw new Error(b.reason);
    for (const st2 of b.strata) {
      expect(st2.rrEU).toBeGreaterThan(2.0); expect(st2.rrEU).toBeLessThan(2.15);
      expect(st2.bound).toBeGreaterThan(1.465); expect(st2.bound).toBeLessThan(1.485);
    }
  });

  it('positivity: truncation changes only IPTW and raises its bias; a skewed L lowers the maximum weight', () => {
    const p = P('positivity');
    const run = (dag: Dag, truncate: number | null) => runSimulation(dag, p.spec, { n: 1000, reps: 200, seed: 9, estimators: ['iptw', 'aipw'], truncate, bootstrap: 0 });
    const r0 = run(p.dag, null), r5 = run(p.dag, 0.05);
    const get = (r: ReturnType<typeof run>, e: string) => r.metrics.find((m) => m.estimator === e && m.scale === 'RD')!;
    expect(get(r5, 'aipw').mean).toBeCloseTo(get(r0, 'aipw').mean, 12);
    expect(Math.abs(get(r5, 'iptw').bias)).toBeGreaterThan(3 * Math.abs(get(r0, 'iptw').bias));
    const q = P('positivity');
    q.dag.nodes.find((n) => n.id === 'L')!.dist = 'skewed';
    expect(run(q.dag, null).iptw!.meanMaxWeight).toBeLessThan(r0.iptw!.meanMaxWeight);
  });

  it('time-varying confounding: truth 0.57, conventional 0.63, crude 0.67, g-methods 0.57; null gives conventional 1.09; steps break identification', () => {
    const p = P('timevarying');
    const s = tvSetup(p.dag, p.spec) as TVSetup;
    expect(s.identified).toEqual([true, true]);
    const t = tvTruth(p.dag, s, 1);
    expect(rr(t.marginal.RR)).toBeCloseTo(0.57, 2);
    const lim = tvLimits(p.dag, s, 'main', 1).est.out;
    expect(rr(lim.conventional.theta.RR)).toBeCloseTo(0.63, 2);
    expect(rr(lim.crude.theta.RR)).toBeCloseTo(0.67, 2);
    expect(rr(lim.gformula.theta.RR)).toBeCloseTo(0.57, 2);
    expect(rr(lim.ipw.theta.RR)).toBeCloseTo(rr(t.marginal.RR), 8);
    expect(lim.ltmle.theta.RR).toBeCloseTo(t.marginal.RR!, 8);
    const sat = tvLimits(p.dag, s, 'saturated', 1).est.out;
    expect(sat.gformula.theta.RR).toBeCloseTo(t.marginal.RR!, 8);
    const q = P('timevarying');
    q.dag.edges = q.dag.edges.filter((e) => e.to !== 'Y' || e.from === 'U');
    const sq = tvSetup(q.dag, q.spec) as TVSetup;
    expect(tvTruth(q.dag, sq, 1).marginal.RR).toBeCloseTo(0, 12);
    const lq = tvLimits(q.dag, sq, 'main', 1).est.out;
    expect(rr(lq.conventional.theta.RR)).toBeCloseTo(1.09, 2);
    expect(Math.abs(lq.ipw.theta.RR!)).toBeLessThan(1e-8);
    expect((tvSetup(p.dag, { ...p.spec, adjust: [] }) as TVSetup).identified).toEqual([true, false]);
    const u = P('timevarying');
    u.dag.edges.push({ id: 'ua1', from: 'U', to: 'A1', weight: Math.log(2) });
    expect((tvSetup(u.dag, u.spec) as TVSetup).identified).toEqual([true, false]);
  });

  it('three times: truth 0.49, conventional 0.55, crude 0.58, about 8% follow always; dynamic vs never 0.85, 0.88, 0.90; L2 unadjusted breaks A2', () => {
    const p = P('dynamic');
    const s = tvSetup(p.dag, p.spec) as TVSetup;
    expect(s.identified).toEqual([true, true, true]);
    const t = tvTruth(p.dag, s, 1);
    expect(rr(t.marginal.RR)).toBeCloseTo(0.49, 2);
    const lim = tvLimits(p.dag, s, 'main', 1).est;
    expect(rr(lim.out.conventional.theta.RR)).toBeCloseTo(0.55, 2);
    expect(rr(lim.out.crude.theta.RR)).toBeCloseTo(0.58, 2);
    for (const k of ['gformula', 'ipw', 'ltmle'] as const) expect(rr(lim.out[k].theta.RR)).toBeCloseTo(0.49, 2);
    expect(lim.follow[0]).toBeGreaterThan(0.075);
    expect(lim.follow[0]).toBeLessThan(0.085);
    const dyn = { ...p.spec, strategies: [{ A0: '0', A1: 'if:L1', A2: 'if:L2' }, {}] as [Record<string, string>, Record<string, string>] };
    const sd = tvSetup(p.dag, dyn) as TVSetup;
    const td = tvTruth(p.dag, sd, 1);
    expect(rr(td.marginal.RR)).toBeCloseTo(0.85, 2);
    const ld = tvLimits(p.dag, sd, 'main', 1).est.out;
    expect(rr(ld.conventional.theta.RR)).toBeCloseTo(0.88, 2);
    expect(rr(ld.crude.theta.RR)).toBeCloseTo(0.90, 2);
    expect(sd.identified).toEqual([true, true, true]);
    // An unmeasured cause V of A0 and L1: the static check passes, the dynamic one fails at A0,
    // and the g-formula misses the dynamic strategy's effect.
    const v = structuredClone(p.dag);
    v.nodes.push({ id: 'V', label: 'V', x: 100, y: 40, kind: 'binary', base: 0.5, noiseSd: 1, unobserved: true });
    v.edges.push({ id: 'va0', from: 'V', to: 'A0', weight: Math.log(4) }, { id: 'vl1', from: 'V', to: 'L1', weight: Math.log(4) });
    expect((tvSetup(v, p.spec) as TVSetup).identified).toEqual([true, true, true]);
    const sv = tvSetup(v, dyn) as TVSetup;
    expect(sv.identified).toEqual([false, true, true]);
    expect(Math.abs(tvLimits(v, sv, 'saturated', 1).est.out.gformula.theta.RD! - tvTruth(v, sv, 1).marginal.RD!)).toBeGreaterThan(0.001);
    expect((tvSetup(p.dag, { ...p.spec, adjust: ['L1'] }) as TVSetup).identified).toEqual([true, true, false]);
  });

  it('death and loss to follow-up: risks 0.23 and 0.37, RR 0.64; conventional 0.35, crude 0.78; unticking D1 or U → R_Y breaks identification', () => {
    const p = P('survival');
    const spec = effectiveSpec(p.dag, p.spec);
    const s = tvSetup(p.dag, spec) as TVSetup;
    expect(s.censor).toBe('R_Y');
    expect(s.events).toEqual(['D1']);
    expect(s.identified).toEqual([true, true, true]);
    const t = tvTruth(p.dag, s, 1);
    expect(t.mu1).toBeCloseTo(0.23, 2);
    expect(t.mu0).toBeCloseTo(0.37, 2);
    expect(rr(t.marginal.RR)).toBeCloseTo(0.64, 2);
    const lim = tvLimits(p.dag, s, 'main', 1).est.out;
    expect(rr(lim.conventional.theta.RR)).toBeCloseTo(0.35, 2);
    expect(rr(lim.crude.theta.RR)).toBeCloseTo(0.78, 2);
    for (const k of ['gformula', 'ipw', 'ltmle'] as const) expect(rr(lim[k].theta.RR)).toBeCloseTo(0.64, 2);
    // Everyone who died before A1 is untreated at A1.
    const q = P('survival');
    delete q.dag.nodes.find((n) => n.id === 'D1')!.eventOf;
    const sq = tvSetup(q.dag, effectiveSpec(q.dag, q.spec)) as TVSetup;
    expect(sq.events).toEqual([]);
    expect(sq.identified).toEqual([true, false, true]);
    const u = P('survival');
    u.dag.edges.push({ id: 'ur', from: 'U', to: 'R_Y', weight: Math.log(2) });
    expect((tvSetup(u.dag, effectiveSpec(u.dag, u.spec)) as TVSetup).identified).toEqual([true, true, false]);
  });

  it('every scenario node lies inside the canvas', () => {
    for (const p of PRESETS) for (const n of p.dag.nodes) {
      expect(n.x, `${p.id}.${n.id}`).toBeGreaterThanOrEqual(R + 4);
      expect(n.x, `${p.id}.${n.id}`).toBeLessThanOrEqual(W - R - 4);
      expect(n.y, `${p.id}.${n.id}`).toBeGreaterThanOrEqual(R + 4);
      expect(n.y, `${p.id}.${n.id}`).toBeLessThanOrEqual(H - R - 4);
    }
  });
});
