import { describe, expect, it } from 'vitest';
import { compareSets, pathBias } from './diagnostics';
import { runSimulation } from './simulate';
import { PRESETS } from '../presets';

const P = (id: string) => structuredClone(PRESETS.find((p) => p.id === id)!);

describe('adjustment-set comparison', () => {
  it('the efficiency-bound SE matches the empirical SE of AIPW with saturated models', () => {
    const p = P('confounding');
    const spec = { adjust: ['L'], selectOn: [] };
    const cmp = compareSets(p.dag, spec, [{ set: ['L'], tags: [] }], { seed: 1, modelForm: 'saturated', n: 1000 });
    expect(cmp.method).toBe('exact');
    const r = runSimulation(p.dag, spec, { n: 1000, reps: 1000, seed: 3, estimators: ['aipw'], truncate: null, bootstrap: 0, modelForm: 'saturated' });
    for (const s of ['RD', 'RR', 'OR'] as const) {
      const emp = r.metrics.find((m) => m.scale === s)!.empSE;
      // The SD of 1000 estimates has a relative SE of about 2.2%.
      expect(Math.abs(emp / cmp.rows[0].se![s]! - 1)).toBeLessThan(0.08);
    }
  });

  it('a prognostic covariate improves precision and an instrument costs precision', () => {
    const p = P('noncollapse');
    const cmp = compareSets(p.dag, { adjust: [], selectOn: [] }, [{ set: [], tags: [] }, { set: ['L'], tags: [] }], { seed: 1, modelForm: 'saturated', n: 1000 });
    expect(cmp.rows[1].se!.RD!).toBeLessThan(cmp.rows[0].se!.RD!);
    expect(Math.abs(cmp.rows[0].bias!.RD!)).toBeLessThan(1e-12);
    expect(Math.abs(cmp.rows[1].bias!.RD!)).toBeLessThan(1e-12);
    // Make L an instrument instead (L → A, no L → Y).
    const q = P('noncollapse');
    q.dag.edges = q.dag.edges.filter((e) => e.from !== 'L');
    q.dag.edges.push({ id: 'zA', from: 'L', to: 'A', weight: 2 });
    const c2 = compareSets(q.dag, { adjust: [], selectOn: [] }, [{ set: [], tags: [] }, { set: ['L'], tags: [] }], { seed: 1, modelForm: 'saturated', n: 1000 });
    expect(c2.rows[1].se!.RD!).toBeGreaterThan(c2.rows[0].se!.RD!);
  });
});

describe('bias by path', () => {
  it('a single back-door path carries all the bias, and closing it leaves none', () => {
    const p = P('confounding');
    const pb = pathBias(p.dag, { adjust: [], selectOn: [] }, { seed: 1, modelForm: 'main' });
    expect(pb.method).toBe('exact');
    expect(pb.rows.map((r) => r.kind)).toEqual(['all', 'path', 'none']);
    expect(pb.rows[1].bias!.RD).toBeCloseTo(pb.rows[0].bias!.RD!, 12);
    expect(Math.abs(pb.rows[2].bias!.RD!)).toBeLessThan(1e-12);
  });

  it('with a valid adjustment set no path is open and no bias remains', () => {
    const p = P('confounding');
    const pb = pathBias(p.dag, { adjust: ['L'], selectOn: [] }, { seed: 1, modelForm: 'main' });
    expect(pb.rows.map((r) => r.kind)).toEqual(['all', 'none']);
    expect(Math.abs(pb.rows[0].bias!.RD!)).toBeLessThan(1e-12);
  });

  it('overadjustment bias is not carried by any non-causal path', () => {
    const p = P('mediator');
    const pb = pathBias(p.dag, { adjust: ['M'], selectOn: [] }, { seed: 1, modelForm: 'main' });
    expect(pb.rows.map((r) => r.kind)).toEqual(['all', 'none']);
    expect(pb.rows[0].bias!.RD).toBeCloseTo(-0.08, 10);
    expect(pb.rows[1].bias!.RD).toBeCloseTo(-0.08, 10);
  });

  it('butterfly: lists both paths when adjusting for C, from a simulated population', () => {
    const p = P('butterfly');
    const pb = pathBias(p.dag, { adjust: ['C'], selectOn: [] }, { seed: 1, modelForm: 'main' });
    expect(pb.method).toBe('simulated');
    const paths = pb.rows.filter((r) => r.kind === 'path');
    expect(paths.length).toBeGreaterThan(0);
    for (const r of pb.rows) expect(r.bias).not.toBeNull();
    // With no non-causal arrow left, only simulation error and model form remain.
    const none = pb.rows.find((r) => r.kind === 'none')!;
    expect(Math.abs(none.bias!.RD!)).toBeLessThan(4 * none.biasSe!.RD! + 0.003);
  });
  it('a path row keeps the arrow to an adjusted proxy, so it is not larger than the total bias', () => {
    const bn = (id: string, base: number, o: object = {}) => ({ id, label: id, x: 0, y: 0, kind: 'binary' as const, base, noiseSd: 1, unobserved: false, ...o });
    const dag = {
      nodes: [bn('C', 0.4, { unobserved: true }), bn('P', 0.2), bn('A', 0.3), bn('Y', 0.1)],
      edges: [{ id: 'ca', from: 'C', to: 'A', weight: 1.5 }, { id: 'cy', from: 'C', to: 'Y', weight: 1.5 }, { id: 'cp', from: 'C', to: 'P', weight: 3 }, { id: 'ay', from: 'A', to: 'Y', weight: 0.5 }],
      exposure: 'A', outcome: 'Y',
    };
    const r = pathBias(dag, { adjust: ['P'], selectOn: [] }, { seed: 1, modelForm: 'main' });
    const all = r.rows.find((x) => x.kind === 'all')!, one = r.rows.find((x) => x.kind === 'path')!;
    expect(one.bias!.RD).toBeCloseTo(all.bias!.RD!, 10);
  });
});
