import { effectiveSpec } from './missing';
import { describe, expect, it } from 'vitest';
import { computeTruth, runSimulation } from './simulate';
import { exactEligible } from './exact';
import { PRESETS } from '../presets';
import type { Dag } from './types';

const preset = (id: string) => structuredClone(PRESETS.find((p) => p.id === id)!);

describe('exact truth by enumeration', () => {
  it('matches closed-form answers to many decimals', () => {
    const med = preset('mediator');
    const t = computeTruth(med.dag, med.spec, 1);
    expect(t.method).toBe('exact');
    expect(t.marginal.RD!).toBeCloseTo(0.13, 12);

    // Correct logistic outcome model: the regression's pseudo-true value is the structural log OR.
    const nc = preset('noncollapse');
    expect(computeTruth(nc.dag, { adjust: ['L'], selectOn: [] }, 1).conditional!).toBeCloseTo(Math.log(3), 8);
    const cf = preset('confounding');
    expect(computeTruth(cf.dag, { adjust: ['L'], selectOn: [] }, 1).conditional!).toBeCloseTo(Math.log(1.5), 8);
  });

  it('handles a continuous outcome with binary causes', () => {
    const dag: Dag = {
      nodes: [
        { id: 'L', label: 'L', x: 0, y: 0, kind: 'binary', base: 0.4, noiseSd: 1, unobserved: false },
        { id: 'A', label: 'A', x: 0, y: 0, kind: 'binary', base: 0.2, noiseSd: 1, unobserved: false },
        { id: 'Y', label: 'Y', x: 0, y: 0, kind: 'continuous', base: 2, noiseSd: 1, unobserved: false },
      ],
      edges: [{ id: '1', from: 'L', to: 'A', weight: 1.5 }, { id: '2', from: 'L', to: 'Y', weight: 3 }, { id: '3', from: 'A', to: 'Y', weight: 0.7 }],
      exposure: 'A', outcome: 'Y',
    };
    expect(exactEligible(dag)).toBe(true);
    const t = computeTruth(dag, { adjust: ['L'], selectOn: [] }, 1);
    expect(t.marginal.MD!).toBeCloseTo(0.7, 12);
    expect(t.conditional!).toBeCloseTo(0.7, 10);
    expect(t.mu0).toBeCloseTo(2 + 3 * 0.4, 12);
  });

  it('agrees with the simulated truth within its simulation error, for every eligible preset', () => {
    const cases: [string, string[], string[]][] = PRESETS.filter((p) => exactEligible(p.dag) && p.dag.exposure && p.dag.outcome)
      .map((p) => [p.id, p.spec.adjust, effectiveSpec(p.dag, p.spec).selectOn]);
    expect(cases.length).toBeGreaterThan(10);
    for (const [id, adjust, selectOn] of cases) {
      const { dag } = preset(id);
      const spec = { adjust, selectOn };
      expect(exactEligible(dag)).toBe(true);
      const ex = computeTruth(dag, spec, 4);
      const sim = computeTruth(dag, spec, 4, 400_000, 'simulate');
      for (const k of Object.keys(ex.marginal) as ('RD' | 'RR' | 'OR')[]) {
        expect(Math.abs(ex.marginal[k]! - sim.marginal[k]!)).toBeLessThan(4.5 * sim.se[k]! + 1e-9);
      }
      if (ex.conditional !== null) expect(Math.abs(ex.conditional - sim.conditional!)).toBeLessThan(4.5 * sim.conditionalSe + 1e-12);
    }
  });

  it('selected-population truth and capped shares are exact', () => {
    const { dag } = preset('confounding');
    dag.nodes.push({ id: 'S', label: 'S', x: 0, y: 0, kind: 'binary', base: 0.1, noiseSd: 1, unobserved: false });
    dag.edges.push({ id: 'es', from: 'L', to: 'S', weight: 3 });
    const spec = { adjust: ['L'], selectOn: ['S'] };
    const ex = computeTruth(dag, spec, 1);
    const sim = computeTruth(dag, spec, 1, 400_000, 'simulate');
    expect(Math.abs(ex.selected!.marginal.RD! - sim.selected!.marginal.RD!)).toBeLessThan(4.5 * sim.selectedSe.RD!);
    // P(L = 1 | S = 1) by Bayes' rule; Y's model given L is known, so the selected RD is closed-form.
    const pS1 = (l: number) => 1 / (1 + Math.exp(-(Math.log(0.1 / 0.9) + 3 * l)));
    const pL = (0.4 * pS1(1)) / (0.4 * pS1(1) + 0.6 * pS1(0));
    const r = (a: number, l: number) => 1 / (1 + Math.exp(-(Math.log(0.1 / 0.9) + Math.log(1.5) * a + Math.log(3) * l)));
    expect(ex.selected!.mu1).toBeCloseTo(pL * r(1, 1) + (1 - pL) * r(1, 0), 12);
  });
});

describe('simulated truth uncertainty', () => {
  it('the reported SE matches the seed-to-seed spread of the simulated truth', () => {
    const { dag } = preset('butterfly'); // continuous U1, U2: not eligible for enumeration
    expect(exactEligible(dag)).toBe(false);
    const vals: number[] = [], ses: number[] = [];
    for (let s = 0; s < 30; s++) {
      const t = computeTruth(dag, { adjust: [], selectOn: [] }, s, 50_000);
      vals.push(t.marginal.RD!); ses.push(t.se.RD!);
    }
    const m = vals.reduce((a, b) => a + b, 0) / vals.length;
    const sd = Math.sqrt(vals.reduce((a, b) => a + (b - m) ** 2, 0) / (vals.length - 1));
    const meanSe = ses.reduce((a, b) => a + b, 0) / ses.length;
    expect(sd / meanSe).toBeGreaterThan(0.6);
    expect(sd / meanSe).toBeLessThan(1.5);
  });

  it('the bias SE includes the truth error when the truth is simulated, and equals the MCSE when exact', () => {
    const cfg = { n: 500, reps: 50, seed: 2, estimators: ['crude' as const], truncate: null };
    const b = preset('butterfly');
    const sim = runSimulation(b.dag, b.spec, cfg).metrics[0];
    expect(sim.truthSe).toBeGreaterThan(0);
    expect(sim.biasSe).toBeGreaterThan(sim.mcseBias);
    const c = preset('confounding');
    const ex = runSimulation(c.dag, c.spec, cfg).metrics[0];
    expect(ex.truthSe).toBe(0);
    expect(ex.biasSe).toBeCloseTo(ex.mcseBias, 12);
  });
});
