import { describe, expect, it } from 'vitest';
import { mediationConditions, mediationFormula, mediationTruth } from './mediation';
import type { Dag, DagNode } from './types';

const b = (id: string, base: number, o: Partial<DagNode> = {}): DagNode => ({ id, label: id, x: 0, y: 0, kind: 'binary', base, noiseSd: 1, unobserved: false, ...o });
const e = (from: string, to: string, weight: number) => ({ id: `${from}${to}`, from, to, weight });

/** C confounds A–Y; A → M → Y with an A×M interaction on the additive scale. */
function additive(theta: number): Dag {
  return {
    nodes: [b('C', 0.4), b('A', 0.3), b('M', 0.2, { scale: 'RD' }), b('Y', 0.1, { scale: 'RD', inter: [{ a: 'A', b: 'M', weight: theta }] })],
    edges: [e('C', 'A', 1), e('C', 'Y', 0.1), e('A', 'M', 0.4), e('M', 'Y', 0.2), e('A', 'Y', 0.1)],
    exposure: 'A', outcome: 'Y',
  };
}

describe('mediation truth', () => {
  it('matches the additive closed form, with and without an exposure–mediator interaction', () => {
    for (const theta of [0, 0.15]) {
      const t = mediationTruth(additive(theta), 'M');
      expect(t.method).toBe('exact');
      // M(0) = 1 with probability 0.2, M(1) with 0.6.
      expect(t.y10 - t.y0).toBeCloseTo(0.1 + theta * 0.2, 12); // NDE
      expect(t.y1 - t.y10).toBeCloseTo((0.2 + theta) * 0.4, 12); // NIE
      expect(t.cde!.m1[1] - t.cde!.m1[0]).toBeCloseTo(0.1 + theta, 12);
      expect(t.cde!.m0[1] - t.cde!.m0[0]).toBeCloseTo(0.1, 12);
    }
  });

  it('exact cross-world enumeration agrees with simulation using common noise, including an exposure-induced confounder', () => {
    const dag: Dag = {
      nodes: [b('A', 0.4), b('L', 0.3), b('M', 0.2), b('Y', 0.1)],
      edges: [e('A', 'L', 1.2), e('A', 'M', 0.8), e('L', 'M', 1.5), e('L', 'Y', 1), e('M', 'Y', 1.2), e('A', 'Y', 0.5)],
      exposure: 'A', outcome: 'Y',
    };
    dag.nodes[3].inter = [{ a: 'A', b: 'M', weight: -0.6 }];
    const ex = mediationTruth(dag, 'M');
    // Force simulation by adding a continuous variable that affects nothing.
    const sim = mediationTruth({ ...dag, nodes: [...dag.nodes, { ...b('X', 0), kind: 'continuous' }] }, 'M', 3, 400_000);
    expect(sim.method).toBe('simulated');
    expect(Math.abs((sim.y10 - sim.y0) - (ex.y10 - ex.y0))).toBeLessThan(4 * sim.se!.nde);
    expect(Math.abs((sim.y1 - sim.y10) - (ex.y1 - ex.y10))).toBeLessThan(4 * sim.se!.nie);
  });
});

describe('identification and the mediation formula', () => {
  it('recovers the natural effects exactly when the conditions hold', () => {
    const dag = additive(0.15);
    dag.nodes[2].scale = 'OR';
    dag.nodes[3].scale = 'OR';
    dag.edges = [e('C', 'A', 1), e('C', 'M', 0.7), e('C', 'Y', 1), e('A', 'M', 1.5), e('M', 'Y', 1), e('A', 'Y', 0.5)];
    const chk = mediationConditions(dag, 'M', ['C']);
    expect(chk.identified).toBe(true);
    const t = mediationTruth(dag, 'M'), f = mediationFormula(dag, 'M', ['C'])!;
    expect(f.y10).toBeCloseTo(t.y10, 12);
    expect(f.y1).toBeCloseTo(t.y1, 12);
    expect(f.y0).toBeCloseTo(t.y0, 12);
    // Without C it is not identified and the formula is biased.
    expect(mediationConditions(dag, 'M', []).identified).toBe(false);
    expect(Math.abs(mediationFormula(dag, 'M', [])!.y10 - t.y10)).toBeGreaterThan(0.005);
  });

  it('names an exposure-induced mediator–outcome confounder (recanting witness)', () => {
    const dag: Dag = {
      nodes: [b('A', 0.4), b('L', 0.3), b('M', 0.2), b('Y', 0.1)],
      edges: [e('A', 'L', 1.2), e('A', 'M', 0.8), e('L', 'M', 1.5), e('L', 'Y', 1), e('M', 'Y', 1.2), e('A', 'Y', 0.5)],
      exposure: 'A', outcome: 'Y',
    };
    const chk = mediationConditions(dag, 'M', []);
    expect(chk.identified).toBe(false);
    expect(chk.exposureInduced).toEqual(['L']);
    // The formula is biased for the natural direct effect.
    const t = mediationTruth(dag, 'M'), f = mediationFormula(dag, 'M', [])!;
    expect(Math.abs((f.y10 - f.y0) - (t.y10 - t.y0))).toBeGreaterThan(0.005);
  });

  it('an unmeasured mediator–outcome confounder biases the "adjust for M" direct effect even with A randomized', () => {
    const dag: Dag = {
      nodes: [b('A', 0.5), b('U', 0.4, { unobserved: true }), b('M', 0.2), b('Y', 0.1)],
      edges: [e('A', 'M', 1.5), e('U', 'M', 2), e('U', 'Y', 2), e('M', 'Y', 1), e('A', 'Y', 0)],
      exposure: 'A', outcome: 'Y',
    };
    const chk = mediationConditions(dag, 'M', []);
    expect(chk.conditions[3].ok).toBe(false);
    expect(chk.conditions[1].ok).toBe(true);
    const t = mediationTruth(dag, 'M');
    expect(t.cde!.m0[1] - t.cde!.m0[0]).toBeCloseTo(0, 12); // no direct effect
    expect(Math.abs(mediationFormula(dag, 'M', [])!.adjustedForM)).toBeGreaterThan(0.01);
  });
});
