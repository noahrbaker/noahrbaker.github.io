import { describe, expect, it } from 'vitest';
import { runTV, tvLimits, tvSetup, tvTruth, type TVSetup } from './timevarying';
import type { AnalysisSpec, Dag, DagNode } from './types';

const b = (id: string, base: number, o: Partial<DagNode> = {}): DagNode => ({ id, label: id, x: 0, y: 0, kind: 'binary', base, noiseSd: 1, unobserved: false, ...o });
const e = (from: string, to: string, weight: number) => ({ id: `${from}${to}`, from, to, weight });
const ln = Math.log;

/** Robins' classic structure: L1 is affected by A0, confounds A1, and shares an unmeasured cause U with Y. */
function classic(effect = true): Dag {
  return {
    nodes: [b('U', 0.5, { unobserved: true }), b('A0', 0.4), b('L1', 0.3), b('A1', 0.3), b('Y', 0.1)],
    edges: [e('A0', 'L1', 1.2), e('U', 'L1', 1.5), e('L1', 'A1', 1.5), e('U', 'Y', 1.5), e('A0', 'A1', 0.5),
      ...(effect ? [e('A0', 'Y', 0.4), e('A1', 'Y', 0.6)] : [])],
    exposure: 'A0', outcome: 'Y',
  };
}
const spec: AnalysisSpec = { adjust: ['L1'], selectOn: [], laterExposures: ['A1'] };
const S = (d: Dag, sp: AnalysisSpec = spec) => { const s = tvSetup(d, sp); if ('reason' in s) throw new Error(s.reason); return s as TVSetup; };
const exactEq = (d: Dag, sp: AnalysisSpec, ests: ('gformula' | 'ipw' | 'ltmle')[], form: Parameters<typeof tvLimits>[2] = 'saturated') => {
  const s = S(d, sp), t = tvTruth(d, s, 1), lim = tvLimits(d, s, form, 1);
  expect(lim.method).toBe('exact');
  for (const est of ests) for (const k of ['RD', 'RR', 'OR'] as const) expect(lim.est.out[est].theta[k]).toBeCloseTo(t.marginal[k]!, 9);
  return { s, t, lim };
};

describe('sustained treatment strategies', () => {
  it('history and the sequential back-door criterion', () => {
    const s = S(classic());
    expect(s.exposures).toEqual(['A0', 'A1']);
    expect(s.steps.map((x) => x.history)).toEqual([[], ['A0', 'L1']]);
    expect(s.identified).toEqual([true, true]);
    expect(s.names).toEqual(['always treat', 'never treat']);
    expect(S(classic(), { ...spec, adjust: [] }).identified).toEqual([true, false]);
    const d = classic();
    d.edges.push(e('U', 'A1', 1));
    expect(S(d).identified).toEqual([true, false]);
  });

  it('saturated g-formula, IPW and LTMLE equal the truth exactly; conventional adjustment does not', () => {
    for (const eff of [true, false]) {
      const { t, lim } = exactEq(classic(eff), spec, ['gformula', 'ipw', 'ltmle']);
      if (!eff) expect(t.marginal.RD).toBeCloseTo(0, 12);
      expect(Math.abs(lim.est.out.conventional.theta.RD! - t.marginal.RD!)).toBeGreaterThan(0.01);
      expect(Math.abs(lim.est.out.crude.theta.RD! - t.marginal.RD!)).toBeGreaterThan(0.01);
    }
  });

  it('g-formula is biased when the criterion fails', () => {
    const d = classic();
    d.edges.push(e('U', 'A1', 1));
    const s = S(d), t = tvTruth(d, s, 1), lim = tvLimits(d, s, 'saturated', 1);
    expect(Math.abs(lim.est.out.gformula.theta.RD! - t.marginal.RD!)).toBeGreaterThan(0.005);
  });

  it('dynamic and mixed strategies: exact truth equals simulated truth and the g-methods recover it', () => {
    const sp: AnalysisSpec = { ...spec, adjust: [], strategies: [{ A0: '1', A1: 'if:L1' }, { A0: '0', A1: 'ifnot:A0' }] };
    const { s, t } = exactEq(classic(), sp, ['gformula', 'ipw', 'ltmle']);
    expect(s.covariates).toEqual(['L1']); // a rule's variable joins the history
    expect(s.names).toEqual(['A0 = 1, A1 = 1 if L1 = 1', 'A0 = 0, A1 = 1 if A0 = 0']);
    // Strategy 2 is "never treat at 0, then treat at 1": its mean equals E[Y(0, 1)].
    const st = S(classic(), { ...spec, strategies: [{ A0: '0', A1: '1' }, { A0: '0', A1: '0' }] });
    const t01 = tvTruth(classic(), st, 1);
    expect(t.mu0).toBeCloseTo(t01.mu1, 12);
    // Simulated truth with a continuous bystander that forces simulation.
    const d2 = classic();
    d2.nodes.push({ id: 'C', label: 'C', x: 0, y: 0, kind: 'continuous', base: 0, noiseSd: 1, unobserved: false });
    d2.edges.push(e('C', 'A0', 0));
    const sim = tvTruth(d2, S(d2, sp), 1, 400_000);
    expect(sim.method).toBe('simulated');
    expect(Math.abs(sim.mu1 - t.mu1)).toBeLessThan(0.004);
    expect(Math.abs(sim.marginal.RD! - t.marginal.RD!)).toBeLessThan(4 * sim.se.RD!);
    // A rule on a variable the exposure affects is refused.
    expect('reason' in tvSetup(classic(), { ...spec, strategies: [{ A0: 'if:L1' }, {}] })).toBe(true);
  });

  it('a rule may read a variable that does not cause the exposure', () => {
    // L0 does not cause A0, so the causal order alone may reach A0 before L0.
    const d: Dag = {
      nodes: [b('U', 0.5, { unobserved: true }), b('A0', 0.5), b('L0', 0.4), b('A1', 0.4), b('Y', 0.3)],
      edges: [e('U', 'L0', 1), e('L0', 'Y', 1), e('A0', 'Y', 1), e('A1', 'Y', 1)], exposure: 'A0', outcome: 'Y',
    };
    const sp: AnalysisSpec = { adjust: [], selectOn: [], laterExposures: ['A1'], strategies: [{ A0: 'if:L0', A1: '0' }, { A0: '0', A1: '0' }] };
    const { t } = exactEq(d, sp, ['gformula', 'ipw', 'ltmle']);
    // E[Y(g)] − E[Y(0, 0)] = P(L0 = 1) · (effect of A0 among L0 = 1), which is positive.
    expect(t.mu1).toBeGreaterThan(t.mu0 + 0.05);
    const d2 = structuredClone(d);
    d2.nodes.push({ id: 'C', label: 'C', x: 0, y: 0, kind: 'continuous', base: 0, noiseSd: 1, unobserved: false });
    d2.edges.push(e('C', 'A1', 0));
    const sim = tvTruth(d2, S(d2, sp), 1, 400_000);
    expect(sim.method).toBe('simulated');
    expect(Math.abs(sim.mu1 - t.mu1)).toBeLessThan(0.004);
  });

  it('a dynamic rule on a variable confounded with an earlier exposure is not identified', () => {
    // U → A0 and U → L1, and A1 follows L1 under the strategy, so U reaches Y(g) through L1.
    const d: Dag = {
      nodes: [b('U', 0.5, { unobserved: true }), b('A0', 0.4), b('L1', 0.3), b('A1', 0.3), b('Y', 0.1)],
      edges: [e('U', 'A0', 2), e('U', 'L1', 2), e('A0', 'L1', 0.5), e('L1', 'A1', 1), e('A1', 'Y', 1.2), e('A0', 'Y', 0.4)],
      exposure: 'A0', outcome: 'Y',
    };
    const stat = S(d, { adjust: [], selectOn: [], laterExposures: ['A1'] });
    expect(stat.identified).toEqual([true, true]);
    const sp: AnalysisSpec = { adjust: [], selectOn: [], laterExposures: ['A1'], strategies: [{ A0: '1', A1: 'if:L1' }, { A0: '0', A1: 'if:L1' }] };
    const s = S(d, sp), t = tvTruth(d, s, 1), lim = tvLimits(d, s, 'saturated', 1);
    expect(s.identified).toEqual([false, true]);
    expect(Math.abs(lim.est.out.gformula.theta.RD! - t.marginal.RD!)).toBeGreaterThan(0.02);
  });

  it('exposures the diagram does not order keep the chosen order, and histories are nested', () => {
    // A2 is not affected by A1; L2 is. L2 must not enter the history before A1.
    const d: Dag = {
      nodes: [b('A0', 0.5), b('L1', 0.4), b('A1', 0.4), b('L2', 0.5), b('A2', 0.5), b('Y', 0.3)],
      edges: [e('A0', 'L1', 0.5), e('L1', 'A1', 0.4), e('A0', 'A2', 0.3), e('A1', 'L2', 1.3), e('L2', 'Y', -0.7), e('A2', 'Y', -1.1), e('A0', 'Y', -0.5)],
      exposure: 'A0', outcome: 'Y',
    };
    const sp: AnalysisSpec = { adjust: ['L1', 'L2'], selectOn: [], laterExposures: ['A1', 'A2'], strategies: [{ A0: '1', A1: 'ifnot:L1', A2: '0' }, { A0: '1', A1: '0', A2: 'ifnot:L2' }] };
    const { s } = exactEq(d, sp, ['gformula', 'ipw', 'ltmle']);
    expect(s.exposures).toEqual(['A0', 'A1', 'A2']);
    expect(s.steps.map((x) => x.history)).toEqual([[], ['A0', 'L1'], ['A0', 'A1', 'L1', 'L2']]);
    const rev: AnalysisSpec = { ...sp, laterExposures: ['A2', 'A1'], strategies: [{ A0: '1', A1: '1', A2: '0' }, { A0: '0', A1: '0', A2: '1' }] };
    const r = exactEq(d, rev, ['gformula', 'ipw', 'ltmle']).s;
    expect(r.exposures).toEqual(['A0', 'A2', 'A1']);
    expect(r.steps.map((x) => x.history)).toEqual([[], ['A0', 'L1'], ['A0', 'A2', 'L1']]);
    // A rule cannot read a variable that a later exposure affects.
    expect('reason' in tvSetup(d, { ...sp, laterExposures: ['A2', 'A1'] })).toBe(true);
  });

  it('LTMLE is sequentially doubly robust: exact when either the outcome or the exposure models are right', () => {
    // A1 on the risk-difference scale: a main-effects logistic exposure model is wrong.
    // Y on the risk-difference scale: main-effects logistic outcome models are wrong.
    // (Risks 0.1, 0.6, 0.2, 0.7 by A0, L1 are not additive on the logit scale.)
    const d = classic();
    d.nodes[3] = b('A1', 0.1, { scale: 'RD' });
    d.nodes[4] = b('Y', 0.1, { scale: 'RD' });
    const w: Record<string, number> = { L1A1: 0.5, A0A1: 0.1, UY: 0.3, A0Y: -0.05, A1Y: -0.04 };
    d.edges = d.edges.map((x) => (x.id in w ? { ...x, weight: w[x.id] } : x));
    const s = S(d), t = tvTruth(d, s, 1);
    const qWrong = tvLimits(d, s, { q: 'main', g: 'saturated' }, 1).est.out;
    const gWrong = tvLimits(d, s, { q: 'saturated', g: 'main' }, 1).est.out;
    const both = tvLimits(d, s, 'main', 1).est.out;
    expect(qWrong.ltmle.theta.RD).toBeCloseTo(t.marginal.RD!, 9);
    expect(gWrong.ltmle.theta.RD).toBeCloseTo(t.marginal.RD!, 9);
    expect(Math.abs(gWrong.ipw.theta.RD! - t.marginal.RD!)).toBeGreaterThan(1e-3);
    expect(Math.abs(both.gformula.theta.RD! - t.marginal.RD!)).toBeGreaterThan(1e-3);
    expect(Math.abs(both.ltmle.theta.RD! - t.marginal.RD!)).toBeGreaterThan(1e-5);
    expect(qWrong.ipw.theta.RD).toBeCloseTo(t.marginal.RD!, 9);
  });

  it('loss to follow-up that depends on the history is handled by treating it as one more time', () => {
    const d = classic();
    d.nodes.push(b('R', 0.85, { missingOf: 'Y' }));
    d.edges.push(e('L1', 'R', -1.5), e('A1', 'R', -1));
    const sp: AnalysisSpec = { ...spec, selectOn: ['R'] };
    const { s, t, lim } = exactEq(d, sp, ['gformula', 'ipw', 'ltmle']);
    expect(s.censor).toBe('R');
    expect(s.identified).toEqual([true, true, true]);
    // The truth does not depend on whether Y is recorded.
    expect(t.marginal.RD).toBeCloseTo(tvTruth(classic(), S(classic()), 1).marginal.RD!, 12);
    // Without the censoring step, followers with a recorded outcome are a biased subset.
    expect(Math.abs(lim.est.out.crude.theta.RD! - t.marginal.RD!)).toBeGreaterThan(0.01);
    // Loss to follow-up that depends on U is not ignorable.
    d.edges.push(e('U', 'R', -1));
    expect(S(d, sp).identified).toEqual([true, true, false]);
  });

  it('an earlier event ends follow-up: exact under generation and enumeration, recovered by g-methods', () => {
    const d = classic();
    d.nodes.push(b('D1', 0.08, { eventOf: 'Y' }));
    d.edges.push(e('A0', 'D1', ln(0.6)), e('U', 'D1', ln(3)), e('D1', 'Y', 0), e('D1', 'A1', -3), e('D1', 'L1', 0));
    const sp: AnalysisSpec = { ...spec };
    const { s, t } = exactEq(d, sp, ['gformula', 'ipw', 'ltmle']);
    expect(s.events).toEqual(['D1']);
    expect(s.steps[1].eventsBefore).toEqual(['D1']);
    // Y = 1 whenever D1 = 1, in the simulated data too.
    const d2 = structuredClone(d);
    d2.nodes.push({ id: 'C', label: 'C', x: 0, y: 0, kind: 'continuous', base: 0, noiseSd: 1, unobserved: false });
    d2.edges.push(e('C', 'A0', 0));
    const sim = tvTruth(d2, S(d2, sp), 1, 400_000);
    expect(Math.abs(sim.mu1 - t.mu1)).toBeLessThan(0.004);
    expect(Math.abs(sim.mu0 - t.mu0)).toBeLessThan(0.004);
    // Under "never treat" the risk is at least P(D1 = 1 | A0 = 0) = 0.08 · (0.5 + 0.5·odds) > 0.08.
    expect(t.mu0).toBeGreaterThan(0.08);
  });

  it('Monte Carlo: IPW and LTMLE cover at about 95%, the bootstrap gives the g-formula about 95%', () => {
    const d = classic();
    const r = runTV(d, spec, { n: 800, reps: 300, seed: 5, truncate: null, modelForm: 'saturated', bootstrap: 0 });
    const M = (est: string) => r.metrics.find((m) => m.estimator === est && m.scale === 'RD')!;
    for (const est of ['ipw', 'ltmle', 'gformula']) expect(Math.abs(M(est).bias)).toBeLessThan(3.5 * M(est).biasSe);
    expect(Math.abs(M('conventional').bias)).toBeGreaterThan(5 * M('conventional').biasSe);
    for (const est of ['ipw', 'ltmle']) expect(Math.abs(M(est).coverage! - 0.95)).toBeLessThan(0.035);
    expect(M('gformula').coverage).toBeNull();
    const rb = runTV(d, spec, { n: 500, reps: 120, seed: 9, truncate: null, modelForm: 'main', bootstrap: 100 });
    const g = rb.metrics.find((m) => m.estimator === 'gformula' && m.scale === 'RD')!;
    expect(g.nWithSe).toBe(g.nOk);
    expect(Math.abs(g.coverage! - 0.95)).toBeLessThan(0.06);
  }, 120_000);
});
