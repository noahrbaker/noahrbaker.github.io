import { describe, expect, it } from 'vitest';
import { boundingFactor, confoundingBounds, eValue, eValueCI } from './sensitivity';
import { Rng } from './stats';
import type { Dag, DagNode } from './types';

describe('E-value', () => {
  it('matches the closed form and is symmetric for protective effects', () => {
    expect(eValue(1)).toBe(1);
    expect(eValue(2)).toBeCloseTo(2 + Math.sqrt(2), 12); // 3.41
    expect(eValue(0.5)).toBeCloseTo(eValue(2), 12);
    expect(eValueCI(0.9, 1.4)).toBe(1);
    expect(eValueCI(1.2, 3)).toBeCloseTo(eValue(1.2), 12);
  });

  it('is the equal-strength confounder whose bounding factor equals the RR', () => {
    for (const rr of [1.1, 1.5, 2, 3.9, 10]) {
      const e = eValue(rr);
      expect(boundingFactor(e, e)).toBeCloseTo(rr, 10);
    }
    // Worked values in Ding & VanderWeele (2016).
    expect(boundingFactor(2, 2)).toBeCloseTo(1.33, 2);
    expect(boundingFactor(2.5, 3.5)).toBeCloseTo(1.75, 2);
    expect(boundingFactor(5.5, 3.1)).toBeCloseTo(2.24, 2);
  });
});

const bnode = (id: string, base: number, unobserved = false): DagNode => ({ id, label: id, x: 0, y: 0, kind: 'binary', base, noiseSd: 1, unobserved });

describe('bounding factor against the causal model', () => {
  it('holds in every stratum of random binary models with unmeasured confounders, and is often close to sharp', () => {
    const rng = new Rng(17);
    let checked = 0, tight = 0;
    for (let t = 0; t < 300; t++) {
      const w = () => (rng.uniform() < 0.5 ? -1 : 1) * 3 * rng.uniform();
      const kU = 1 + Math.floor(rng.uniform() * 2);
      const nodes = [bnode('C', 0.2 + 0.6 * rng.uniform()), ...Array.from({ length: kU }, (_, i) => bnode(`U${i}`, 0.1 + 0.8 * rng.uniform(), true)), bnode('A', 0.1 + 0.8 * rng.uniform()), bnode('Y', 0.02 + 0.5 * rng.uniform())];
      const edges = [{ id: 'ca', from: 'C', to: 'A', weight: w() }, { id: 'cy', from: 'C', to: 'Y', weight: w() }, { id: 'ay', from: 'A', to: 'Y', weight: w() }];
      for (let i = 0; i < kU; i++) {
        edges.push({ id: `ua${i}`, from: `U${i}`, to: 'A', weight: w() }, { id: `uy${i}`, from: `U${i}`, to: 'Y', weight: w() });
        if (rng.uniform() < 0.5) edges.push({ id: `cu${i}`, from: 'C', to: `U${i}`, weight: w() });
      }
      const dag: Dag = { nodes, edges, exposure: 'A', outcome: 'Y' };
      const r = confoundingBounds(dag, { adjust: ['C'], selectOn: [] });
      if ('reason' in r) continue;
      for (const s of r.strata) {
        expect(s.holds).toBe(true);
        checked++;
        if (Math.max(s.biasRatio, 1 / s.biasRatio) > 0.8 * s.bound) tight++;
      }
    }
    expect(checked).toBeGreaterThan(300);
    // A single binary U often comes close to the bound, so the definitions are not loose.
    expect(tight).toBeGreaterThan(10);
  });

  it('explains when there is nothing to bound', () => {
    const dag: Dag = { nodes: [bnode('L', 0.4), bnode('A', 0.3), bnode('Y', 0.1)], edges: [{ id: '1', from: 'L', to: 'A', weight: 1 }, { id: '2', from: 'L', to: 'Y', weight: 1 }, { id: '3', from: 'A', to: 'Y', weight: 1 }], exposure: 'A', outcome: 'Y' };
    expect('reason' in confoundingBounds(dag, { adjust: ['L'], selectOn: [] })).toBe(true);
  });
});
