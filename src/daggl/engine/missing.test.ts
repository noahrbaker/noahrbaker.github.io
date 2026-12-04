import { describe, expect, it } from 'vitest';
import { effectiveSpec, mechanism, activeMissing, observationCovariates } from './missing';
import { observationWeights, runSimulation } from './simulate';
import { analyze } from './graph';
import type { Dag, DagNode } from './types';

const b = (id: string, base: number, o: Partial<DagNode> = {}): DagNode => ({ id, label: id, x: 0, y: 0, kind: 'binary', base, noiseSd: 1, unobserved: false, ...o });
const ln = Math.log;

/** Randomized A; L affects Y; whether Y is recorded depends on A and L (MAR). */
function missingOutcome(): Dag {
  return {
    nodes: [b('L', 0.5), b('A', 0.5), b('Y', 0.15), b('RY', 0.8, { missingOf: 'Y' })],
    edges: [
      { id: '1', from: 'L', to: 'Y', weight: ln(4) }, { id: '2', from: 'A', to: 'Y', weight: ln(2) },
      { id: '3', from: 'A', to: 'RY', weight: ln(0.2) }, { id: '4', from: 'L', to: 'RY', weight: ln(0.2) },
    ],
    exposure: 'A', outcome: 'Y',
  };
}

describe('missing data', () => {
  it('classifies MCAR, MAR and MNAR from the indicator\'s causes', () => {
    const d = missingOutcome();
    expect(mechanism(d, d.nodes[3]).kind).toBe('MAR');
    d.edges = d.edges.filter((e) => e.to !== 'RY');
    expect(mechanism(d, d.nodes[3]).kind).toBe('MCAR');
    d.edges.push({ id: '5', from: 'Y', to: 'RY', weight: 1 });
    expect(mechanism(d, d.nodes[3]).kind).toBe('MNAR');
  });

  it('complete cases are a selected sample; the graph flags the opened path A → R ← L → Y', () => {
    const d = missingOutcome();
    const spec = effectiveSpec(d, { adjust: [], selectOn: [] });
    expect(spec.selectOn).toEqual(['RY']);
    expect(activeMissing(d, { adjust: [], selectOn: [] }).map((n) => n.id)).toEqual(['RY']);
    expect(analyze(d, spec.adjust, spec.selectOn).valid).toBe(false);
  });

  it('under MAR, complete-case analysis is biased and IPCW is not; under MNAR, IPCW stays biased', () => {
    const run = (d: Dag) => runSimulation(d, effectiveSpec(d, { adjust: [], selectOn: [] }), { n: 2000, reps: 300, seed: 9, estimators: ['crude', 'ipcw'], truncate: null, bootstrap: 0 });
    const r = run(missingOutcome());
    const m = (e: string) => r.metrics.find((x) => x.estimator === e && x.scale === 'RD')!;
    expect(Math.abs(m('crude').bias)).toBeGreaterThan(6 * m('crude').biasSe);
    expect(Math.abs(m('ipcw').bias)).toBeLessThan(3.5 * m('ipcw').biasSe);
    expect(m('ipcw').coverage!).toBeGreaterThan(0.9);
    const mnar = missingOutcome();
    mnar.edges.push({ id: '6', from: 'Y', to: 'RY', weight: ln(0.2) });
    const r2 = run(mnar);
    const m2 = r2.metrics.find((x) => x.estimator === 'ipcw' && x.scale === 'RD')!;
    expect(Math.abs(m2.bias)).toBeGreaterThan(6 * m2.biasSe);
  });
  it('an unmeasured cause of R_X unrelated to anything else gives MCAR; one that also causes X gives MNAR', () => {
    const bn = (id: string, o: object = {}) => ({ id, label: id, x: 0, y: 0, kind: 'binary' as const, base: 0.3, noiseSd: 1, unobserved: false, ...o });
    const dag = { nodes: [bn('A'), bn('X'), bn('U', { unobserved: true }), bn('R', { missingOf: 'X' })], edges: [{ id: '1', from: 'U', to: 'R', weight: 1 }, { id: '2', from: 'A', to: 'X', weight: 1 }], exposure: 'A', outcome: 'X' };
    expect(mechanism(dag, dag.nodes[3]).kind).toBe('MCAR');
    dag.edges.push({ id: '3', from: 'U', to: 'X', weight: 1 });
    expect(mechanism(dag, dag.nodes[3]).kind).toBe('MNAR');
    dag.edges = [{ id: '1', from: 'A', to: 'R', weight: 1 }, { id: '2', from: 'A', to: 'X', weight: 1 }];
    expect(mechanism(dag, dag.nodes[3]).kind).toBe('MAR');
  });
  it('an unrecorded cause of R linked to Y through a recorded C: MAR given C, and IPCW must weight on C', () => {
    // A randomized; U (unmeasured) causes C and whether Y is recorded; C affects Y.
    const d: Dag = {
      nodes: [b('U', 0.5, { unobserved: true }), b('C', 0.3), b('A', 0.5), b('Y', 0.2), b('RY', 0.6, { missingOf: 'Y' })],
      edges: [{ id: '1', from: 'U', to: 'C', weight: 3 }, { id: '2', from: 'U', to: 'RY', weight: -2.5 }, { id: '3', from: 'C', to: 'Y', weight: 2.5 }, { id: '4', from: 'A', to: 'Y', weight: 1 }],
      exposure: 'A', outcome: 'Y',
    };
    const m = mechanism(d, d.nodes[4]);
    expect(m.kind).toBe('MAR');
    expect(m.why).toBe('Given C, which is recorded for everyone, whether Y is recorded does not depend on Y.');
    const spec = effectiveSpec(d, { adjust: [], selectOn: [] });
    expect(observationCovariates(d, spec)).toEqual({ W: ['C'], sufficient: true });
    for (const modelForm of ['main', 'saturated'] as const) {
      const r = runSimulation(d, spec, { n: 4000, reps: 200, seed: 1, estimators: ['crude', 'ipcw'], truncate: null, modelForm });
      const M = (e: string) => r.metrics.find((x) => x.estimator === e && x.scale === 'RD')!;
      expect(Math.abs(M('crude').bias)).toBeGreaterThan(5 * M('crude').biasSe);
      expect(Math.abs(M('ipcw').bias)).toBeLessThan(3.5 * M('ipcw').biasSe);
    }
    // With C unmeasured as well, no recorded set suffices.
    d.nodes[1].unobserved = true;
    expect(observationCovariates(d, spec)!.sufficient).toBe(false);
  });
  it('when the model of being a complete case cannot be fitted, IPCW fails instead of using equal weights', () => {
    // C completely determines whether Y is recorded (everyone with C = 1 is recorded, nobody with
    // C = 0 is), so the logistic model has no finite fit.
    const d: Dag = {
      nodes: [b('C', 0.5), b('A', 0.5), b('Y', 0.3), b('RY', 0.5, { missingOf: 'Y' })],
      edges: [{ id: '1', from: 'C', to: 'RY', weight: 1 }, { id: '2', from: 'C', to: 'Y', weight: 1 }, { id: '3', from: 'A', to: 'Y', weight: 1 }],
      exposure: 'A', outcome: 'Y',
    };
    const spec = effectiveSpec(d, { adjust: [], selectOn: [] });
    const n = 200, C = Float64Array.from({ length: n }, (_, i) => i % 2), data = new Map([['C', C], ['A', Float64Array.from({ length: n }, (_, i) => (i >> 1) % 2)], ['Y', new Float64Array(n)], ['RY', Float64Array.from(C)]]);
    expect(observationWeights(d, spec, data, 'main')).toBeNull();
  });
});
