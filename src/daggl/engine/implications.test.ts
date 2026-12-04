import { describe, expect, it } from 'vitest';
import { impliedIndependencies, normCdf, parseCsv, testImplication } from './implications';
import { drawNoise, generate } from './simulate';
import { dSeparated, indexGraph } from './graph';
import { Rng } from './stats';
import { PRESETS } from '../presets';

describe('testable implications', () => {
  it('normal CDF', () => {
    expect(normCdf(0)).toBeCloseTo(0.5, 7);
    expect(normCdf(1.959964)).toBeCloseTo(0.975, 6);
    expect(normCdf(-2.575829)).toBeCloseTo(0.005, 6);
  });

  it('M-bias: implies U-free independencies among measured variables, all true by d-separation', () => {
    const p = PRESETS.find((x) => x.id === 'mbias')!;
    const { list } = impliedIndependencies(p.dag);
    const g = indexGraph(p.dag);
    for (const imp of list) expect(dSeparated(g, imp.x, imp.y, new Set(imp.given))).toBe(true);
    // With U1, U2 unmeasured: C ⫫ ? none among {C, A, Y} except none; A and C are dependent via U1.
    expect(list.every((i) => ![i.x, i.y, ...i.given].some((v) => v === 'U1' || v === 'U2'))).toBe(true);
  });

  it('data simulated from the model pass at about the nominal rate; data from a different model fail', () => {
    const ps: number[] = [];
    for (const id of ['precision', 'table2', 'butterfly', 'evalue']) {
      const p = PRESETS.find((x) => x.id === id)!;
      const { list } = impliedIndependencies(p.dag);
      for (let s = 0; s < 40; s++) {
        const d = generate(p.dag, drawNoise(p.dag, 2000, new Rng(100 + s)), 2000);
        for (const imp of list) { const t = testImplication(d, imp); if (t.ok) ps.push(t.p); }
      }
    }
    expect(ps.length).toBeGreaterThan(150);
    const rej = ps.filter((x) => x < 0.05).length / ps.length;
    expect(rej).toBeLessThan(0.09);
    // Data where Z also affects Y violate "Z ⫫ Y | A, C" in the precision diagram.
    const p = structuredClone(PRESETS.find((x) => x.id === 'precision')!);
    const { list } = impliedIndependencies(p.dag);
    p.dag.edges.push({ id: 'zy', from: 'Z', to: 'Y', weight: 1.5 });
    const d = generate(p.dag, drawNoise(p.dag, 3000, new Rng(1)), 3000);
    const zy = list.find((i) => (i.x === 'Z' && i.y === 'Y') || (i.x === 'Y' && i.y === 'Z'))!;
    expect(testImplication(d, zy).p).toBeLessThan(0.001);
  });

  it('parses CSV', () => {
    const r = parseCsv('A,Y\n1,0\n0,1\n1,\n');
    expect(r.rows).toBe(3);
    expect(r.bad).toEqual(['Y']);
  });
  it('finds separating sets larger than three variables', () => {
    const bn = (id: string, o: object = {}) => ({ id, label: id, x: 0, y: 0, kind: 'binary' as const, base: 0.3, noiseSd: 1, unobserved: false, ...o });
    const ps = ['p1', 'p2', 'p3', 'p4'];
    const dag = { nodes: [bn('u'), ...ps.map((x) => bn(x)), bn('L', { unobserved: true }), bn('v')],
      edges: [...ps.flatMap((x) => [{ id: `u${x}`, from: 'u', to: x, weight: 1 }, { id: `${x}v`, from: x, to: 'v', weight: 1 }]), { id: 'Lv', from: 'L', to: 'v', weight: 1 }], exposure: 'u', outcome: 'v' };
    const r = impliedIndependencies(dag);
    expect(r.untestable).toEqual([]);
    expect(r.list.find((i) => i.x === 'u' && i.y === 'v')!.given).toEqual(ps);
  });
});
