import { describe, expect, it } from 'vitest';
import { modelCheck } from './modelcheck';
import { computeTruth, runSimulation } from './simulate';
import { PRESETS } from '../presets';
import type { Dag } from './types';

const preset = (id: string) => structuredClone(PRESETS.find((p) => p.id === id)!);
const cfg = { seed: 3, truncate: null, modelForm: 'main' as const };

/** L confounds A and Y; Y on the risk-difference scale with two causes. */
function rdOutcome(): Dag {
  return {
    nodes: [
      { id: 'L', label: 'L', x: 0, y: 0, kind: 'binary', base: 0.4, noiseSd: 1, unobserved: false },
      { id: 'A', label: 'A', x: 0, y: 0, kind: 'binary', base: 0.2, noiseSd: 1, unobserved: false },
      { id: 'Y', label: 'Y', x: 0, y: 0, kind: 'binary', base: 0.1, noiseSd: 1, unobserved: false, scale: 'RD' },
    ],
    edges: [
      { id: '1', from: 'L', to: 'A', weight: Math.log(4) },
      { id: '2', from: 'L', to: 'Y', weight: 0.4 },
      { id: '3', from: 'A', to: 'Y', weight: 0.1 },
    ],
    exposure: 'A', outcome: 'Y',
  };
}

describe('model specification check', () => {
  it('correctly specified models: every adjusted estimator converges to the truth', () => {
    const { dag } = preset('confounding');
    const spec = { adjust: ['L'], selectOn: [] };
    const c = modelCheck(dag, spec, cfg);
    const t = computeTruth(dag, spec, 1);
    expect(c.method).toBe('exact');
    expect(c.outcome.correct).toBe(true);
    expect(c.ps.correct).toBe(true);
    for (const e of ['gcomp', 'iptw', 'aipw'] as const) expect(c.limits[e]!.RD!).toBeCloseTo(t.marginal.RD!, 10);
    expect(c.limits.regression!.OR!).toBeCloseTo(t.conditional!, 8);
    expect(c.standardized!.RD!).toBeCloseTo(t.marginal.RD!, 12);
  });

  it('a risk-difference outcome misspecifies the logistic outcome model; AIPW stays consistent', () => {
    const dag = rdOutcome();
    const spec = { adjust: ['L'], selectOn: [] };
    const c = modelCheck(dag, spec, cfg);
    const t = computeTruth(dag, spec, 1);
    expect(t.marginal.RD!).toBeCloseTo(0.1, 12);
    expect(c.outcome.correct).toBe(false);
    expect(c.outcome.why.join(' ')).toMatch(/risk differences/);
    expect(c.ps.correct).toBe(true);
    // IPTW (correct PS) and AIPW (doubly robust) converge to the truth; g-comp does not.
    expect(c.limits.iptw!.RD!).toBeCloseTo(0.1, 10);
    expect(c.limits.aipw!.RD!).toBeCloseTo(0.1, 10);
    expect(Math.abs(c.limits.gcomp!.RD! - 0.1)).toBeGreaterThan(1e-3);
    // The simulated g-comp estimates center on the predicted limit, not on the truth.
    const r = runSimulation(dag, spec, { n: 2000, reps: 400, seed: 9, estimators: ['gcomp'], truncate: null });
    const g = r.metrics.find((m) => m.estimator === 'gcomp' && m.scale === 'RD')!;
    expect(Math.abs(g.mean - c.limits.gcomp!.RD!)).toBeLessThan(3.5 * g.mcseBias);
    // Saturated models remove the model-form bias.
    const s = modelCheck(dag, spec, { ...cfg, modelForm: 'saturated' });
    expect(s.form).toBe('saturated');
    expect(s.limits.gcomp!.RD!).toBeCloseTo(0.1, 12);
  });

  it('a misspecified propensity model biases IPTW but not AIPW when the outcome model is right', () => {
    const dag = rdOutcome();
    // Two binary causes of A on the risk-ratio scale: a main-effects logistic PS is wrong.
    dag.nodes.push({ id: 'K', label: 'K', x: 0, y: 0, kind: 'binary', base: 0.5, noiseSd: 1, unobserved: false });
    dag.edges.push({ id: '4', from: 'K', to: 'A', weight: Math.log(1.8) });
    const A = dag.nodes.find((n) => n.id === 'A')!;
    A.scale = 'RR';
    dag.edges.find((e) => e.id === '1')!.weight = Math.log(2);
    const Y = dag.nodes.find((n) => n.id === 'Y')!;
    Y.scale = 'OR';
    dag.edges.find((e) => e.id === '2')!.weight = Math.log(3);
    dag.edges.find((e) => e.id === '3')!.weight = Math.log(1.5);
    const spec = { adjust: ['L', 'K'], selectOn: [] };
    const c = modelCheck(dag, spec, cfg);
    const t = computeTruth(dag, spec, 1);
    expect(c.ps.correct).toBe(false);
    expect(c.outcome.correct).toBe(true);
    expect(c.limits.gcomp!.RD!).toBeCloseTo(t.marginal.RD!, 10);
    expect(c.limits.aipw!.RD!).toBeCloseTo(t.marginal.RD!, 10);
    expect(Math.abs(c.limits.iptw!.RD! - t.marginal.RD!)).toBeGreaterThan(1e-5);
    const r = runSimulation(dag, spec, { n: 2000, reps: 400, seed: 4, estimators: ['iptw'], truncate: null });
    const w = r.metrics.find((m) => m.estimator === 'iptw' && m.scale === 'RD')!;
    expect(Math.abs(w.mean - c.limits.iptw!.RD!)).toBeLessThan(3.5 * w.mcseBias);
  });

  it('simulated path: large-sample limits agree with the truth when the models are right', () => {
    const { dag, spec } = preset('positivity'); // continuous L, logistic A and Y
    const c = modelCheck(dag, spec, cfg);
    const t = computeTruth(dag, spec, 1);
    expect(c.method).toBe('simulated');
    expect(c.outcome.why).toEqual([]);
    for (const e of ['gcomp', 'aipw'] as const) {
      expect(Math.abs(c.limits[e]!.RD! - t.marginal.RD!)).toBeLessThan(4 * Math.hypot(c.limitSe[e]!.RD!, t.se.RD!));
    }
  });
});

import { computeTruth as ct2 } from './simulate';
import { modelCheck as mc2 } from './modelcheck';
describe('regression target under selection', () => {
  it('is the trial coefficient in the selected population, matching the regression limit', () => {
    const bn = (id: string, base: number, o: object = {}) => ({ id, label: id, x: 0, y: 0, kind: 'binary' as const, base, noiseSd: 1, unobserved: false, ...o });
    const dag = {
      nodes: [bn('S', 0.4), bn('A', 0.5), bn('Y', 0.2, { inter: [{ a: 'A', b: 'S', weight: 1.2 }] }), bn('Sel', 0.2)],
      edges: [{ id: '1', from: 'S', to: 'Y', weight: 0.8 }, { id: '2', from: 'A', to: 'Y', weight: 0.3 }, { id: '3', from: 'S', to: 'Sel', weight: 2 }],
      exposure: 'A', outcome: 'Y',
    };
    const spec = { adjust: ['S'], selectOn: ['Sel'] };
    const ex = ct2(dag, spec, 1);
    const sim = ct2(dag, spec, 1, 400000, 'simulate');
    const lim = mc2(dag, spec, { modelForm: 'main', truncate: null, seed: 1 }).limits.regression!.OR!;
    expect(ex.conditional!).toBeCloseTo(lim, 8);
    expect(Math.abs(sim.conditional! - ex.conditional!)).toBeLessThan(4 * sim.conditionalSe);
  });
});
