import { describe, expect, it } from 'vitest';
import { analyze, wouldCreateCycle } from './graph';
import { Rng, logistic, expit, logit } from './stats';
import { computeTruth, runSimulation } from './simulate';
import { PRESETS } from '../presets';
import type { Dag } from './types';

const preset = (id: string) => structuredClone(PRESETS.find((p) => p.id === id)!);

describe('graph analysis', () => {
  it('confounding: backdoor open until L adjusted; minimal set {L}', () => {
    const { dag } = preset('confounding');
    const none = analyze(dag, [], []);
    expect(none.paths).toHaveLength(2);
    expect(none.valid).toBe(false);
    expect(none.problems.map((p) => p.kind)).toEqual(['open-backdoor']);
    expect(none.minimalSets).toEqual([['L']]);
    expect(analyze(dag, ['L'], []).valid).toBe(true);
  });

  it('groups open back-door paths into one problem that lists each path', () => {
    const { dag } = preset('butterfly');
    const a = analyze(dag, [], []);
    const open = a.paths.filter((p) => !p.causal && p.status.open);
    expect(open.length).toBeGreaterThan(1);
    const bd = a.problems.filter((p) => p.kind === 'open-backdoor');
    expect(bd).toHaveLength(1);
    expect(bd[0].paths).toHaveLength(open.length);
  });

  it('M-bias: empty set is sufficient, adjusting C opens a collider path', () => {
    const { dag } = preset('mbias');
    const a = analyze(dag, [], []);
    expect(a.valid).toBe(true);
    expect(a.minimalSets).toEqual([[]]);
    const c = analyze(dag, ['C'], []);
    expect(c.valid).toBe(false);
    expect(c.problems[0].kind).toBe('collider-opened');
  });

  it('mediator adjustment is flagged as overadjustment', () => {
    const { dag } = preset('mediator');
    const m = analyze(dag, ['M'], []);
    expect(m.valid).toBe(false);
    expect(m.problems.some((p) => p.kind === 'mediator')).toBe(true);
    expect(m.forbidden.has('M') && m.forbidden.has('Y')).toBe(true);
  });

  it('butterfly with unobserved U1, U2: no valid adjustment set', () => {
    const { dag } = preset('butterfly');
    expect(analyze(dag, [], []).minimalSets).toEqual([]);
    expect(analyze(dag, ['C'], []).valid).toBe(false);
    dag.nodes.find((n) => n.id === 'U1')!.unobserved = false;
    expect(analyze(dag, [], []).minimalSets).toEqual([['U1', 'C']]);
  });

  it('selection on a collider of A and Y opens a path under the null', () => {
    const { dag, spec } = preset('selection');
    const s = analyze(dag, spec.adjust, spec.selectOn);
    expect(s.hasCausalPath).toBe(false);
    expect(s.valid).toBe(false);
    expect(s.problems[0].kind).toBe('collider-opened');
  });

  it('conditioning on a descendant of a collider opens the path', () => {
    const dag: Dag = {
      nodes: ['A', 'Y', 'C', 'D', 'L'].map((id) => ({ id, label: id, x: 0, y: 0, kind: 'binary', base: 0.3, noiseSd: 1, unobserved: false })),
      edges: [
        { id: '1', from: 'A', to: 'C', weight: 1 }, { id: '2', from: 'L', to: 'C', weight: 1 },
        { id: '3', from: 'L', to: 'Y', weight: 1 }, { id: '4', from: 'C', to: 'D', weight: 1 },
      ],
      exposure: 'A', outcome: 'Y',
    };
    expect(analyze(dag, [], []).valid).toBe(true);
    const d = analyze(dag, ['D'], []);
    expect(d.valid).toBe(false);
    expect(d.paths[0].status.openedColliders).toEqual([{ collider: 'C', via: 'D' }]);
    expect(analyze(dag, ['D', 'L'], []).valid).toBe(true);
  });

  it('detects cycles', () => {
    const { dag } = preset('mediator');
    expect(wouldCreateCycle(dag, 'Y', 'A')).toBe(true);
    expect(wouldCreateCycle(dag, 'A', 'Y')).toBe(false);
  });
});

describe('statistics', () => {
  it('logistic regression recovers known coefficients', () => {
    const rng = new Rng(1);
    const n = 50_000;
    const x = Float64Array.from({ length: n }, () => rng.normal());
    const y = Float64Array.from(x, (v) => (rng.uniform() < expit(-1 + 0.7 * v) ? 1 : 0));
    const fit = logistic([new Float64Array(n).fill(1), x], y);
    expect(fit.ok).toBe(true);
    expect(fit.coef[0]).toBeCloseTo(-1, 1);
    expect(fit.coef[1]).toBeCloseTo(0.7, 1);
    expect(fit.se[1]).toBeGreaterThan(0.005);
    expect(fit.se[1]).toBeLessThan(0.02);
  });
});

describe('simulation', () => {
  it('Monte Carlo truth matches the analytic marginal risks (confounding preset)', () => {
    const { dag, spec } = preset('confounding');
    const t = computeTruth(dag, spec, 42);
    const r = (a: number, l: number) => expit(logit(0.1) + Math.log(1.5) * a + Math.log(3) * l);
    expect(t.mu1).toBeCloseTo(0.6 * r(1, 0) + 0.4 * r(1, 1), 2);
    expect(t.mu0).toBeCloseTo(0.6 * r(0, 0) + 0.4 * r(0, 1), 2);
  });

  it('non-collapsibility: conditional target equals the structural OR, marginal OR is smaller', () => {
    const { dag } = preset('noncollapse');
    const t = computeTruth(dag, { adjust: ['L'], selectOn: [] }, 7);
    expect(t.conditional!).toBeCloseTo(Math.log(3), 1);
    expect(t.marginal.OR!).toBeLessThan(Math.log(3) - 0.1);
  });

  it('adjusted estimators are unbiased with nominal coverage; crude is biased', () => {
    const { dag } = preset('confounding');
    const res = runSimulation(dag, { adjust: ['L'], selectOn: [] }, {
      n: 2000, reps: 200, seed: 11, estimators: ['crude', 'regression', 'gcomp', 'iptw', 'aipw'], truncate: null,
    });
    const m = (e: string, s: string) => res.metrics.find((x) => x.estimator === e && x.scale === s)!;
    for (const e of ['gcomp', 'iptw', 'aipw']) {
      expect(Math.abs(m(e, 'RD').bias)).toBeLessThan(4 * m(e, 'RD').mcseBias + 0.002);
    }
    expect(Math.abs(m('regression', 'OR').bias)).toBeLessThan(4 * m('regression', 'OR').mcseBias + 0.01);
    expect(m('crude', 'RD').bias).toBeGreaterThan(10 * m('crude', 'RD').mcseBias);
    expect(m('aipw', 'RD').coverage!).toBeGreaterThan(0.9);
    expect(m('aipw', 'RD').coverage!).toBeLessThan(0.99);
    expect(m('regression', 'OR').coverage!).toBeGreaterThan(0.9);
  });

  it('selection under the null induces bias', () => {
    const { dag, spec } = preset('selection');
    const res = runSimulation(dag, spec, { n: 2000, reps: 50, seed: 3, estimators: ['crude'], truncate: null });
    const rd = res.metrics.find((x) => x.scale === 'RD')!;
    expect(res.truth.marginal.RD!).toBeCloseTo(0, 2);
    expect(Math.abs(rd.bias)).toBeGreaterThan(10 * rd.mcseBias);
    expect(res.meanAnalyzedN).toBeLessThan(2000);
  });

  it('selection on a pre-exposure variable: graph-valid, unbiased for the selected-population effect', () => {
    const { dag } = preset('confounding');
    dag.nodes.push({ id: 'S', label: 'S', x: 0, y: 0, kind: 'binary', base: 0.1, noiseSd: 1, unobserved: false });
    dag.edges.push({ id: 'es', from: 'L', to: 'S', weight: 3 });
    const spec = { adjust: ['L'], selectOn: ['S'] };
    const g = analyze(dag, spec.adjust, spec.selectOn);
    expect(g.valid).toBe(true);
    expect(g.selection).toMatchObject({ outcomeIndependent: true, preExposure: true });
    const res = runSimulation(dag, spec, { n: 3000, reps: 150, seed: 1, estimators: ['gcomp', 'aipw'], truncate: null });
    expect(res.truth.selected).not.toBeNull();
    for (const m of res.metrics.filter((x) => x.scale === 'RD')) {
      const vsSelected = m.mean - res.truth.selected!.marginal.RD!;
      expect(Math.abs(vsSelected)).toBeLessThan(4 * m.mcseBias + 0.002);
      expect(Math.abs(m.bias)).toBeGreaterThan(4 * m.mcseBias); // differs from the source-population effect
    }
  });

  it('selection on a descendant of the exposure has no well-defined selected-population effect', () => {
    const { dag, spec } = preset('selection');
    expect(analyze(dag, spec.adjust, spec.selectOn).selection).toMatchObject({ outcomeIndependent: false, preExposure: false });
    expect(computeTruth(dag, spec, 1).selected).toBeNull();
  });
});

