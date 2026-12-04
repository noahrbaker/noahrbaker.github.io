import { describe, expect, it } from 'vitest';
import { computeTruth } from './simulate';
import { arrowFix, baseFix, convertWeight, enforceScales, invalidNodes, nodeRanges, rawRisk, validity } from './scales';
import { prevalence, solveBase } from './prevalence';
import { drawNoise } from './simulate';
import { Rng } from './stats';
import { PRESETS } from '../presets';
import type { Dag } from './types';

const preset = (id: string) => structuredClone(PRESETS.find((p) => p.id === id)!);

describe('risk scales', () => {
  it('mediator (RR into M, RD into Y): truth matches the analytic total risk difference', () => {
    const { dag, spec } = preset('mediator');
    const t = computeTruth(dag, spec, 3);
    // P(M | A) = 0.2 * 3^A; P(Y | A, M) = 0.1 + 0.2 M + 0.05 A.
    const mu = (a: number) => 0.1 + 0.05 * a + 0.2 * 0.2 * 3 ** a;
    expect(t.mu1).toBeCloseTo(mu(1), 2);
    expect(t.mu0).toBeCloseTo(mu(0), 2);
    expect(t.marginal.RD!).toBeCloseTo(0.13, 2);
  });

  it('confounding (RR into A): exposure prevalence follows the risk-ratio model', () => {
    const { dag } = preset('confounding');
    const t = computeTruth(dag, { adjust: [], selectOn: [] }, 1);
    // The outcome model is unchanged, so the analytic marginal risks still hold.
    const r = (a: number, l: number) => rawRisk('OR', 0.1, Math.log(1.5) * a + Math.log(3) * l);
    expect(t.mu1).toBeCloseTo(0.6 * r(1, 0) + 0.4 * r(1, 1), 2);
  });

  it('RD and RR are collapsible: switching Y to RD makes the marginal RD equal the arrow', () => {
    const { dag } = preset('noncollapse');
    const y = dag.nodes.find((n) => n.id === 'Y')!;
    for (const e of dag.edges.filter((x) => x.to === 'Y')) e.weight = convertWeight(e.weight, y.base, 'OR', 'RD');
    y.scale = 'RD';
    const rdA = dag.edges.find((e) => e.from === 'A')!.weight;
    const t = computeTruth(dag, { adjust: ['L'], selectOn: [] }, 5);
    expect(t.marginal.RD!).toBeCloseTo(rdA, 2);

    y.scale = 'RR';
    const d2: Dag = structuredClone(dag);
    d2.edges = [{ id: 'a', from: 'A', to: 'Y', weight: Math.log(2) }, { id: 'l', from: 'L', to: 'Y', weight: Math.log(1.5) }];
    const t2 = computeTruth(d2, { adjust: ['L'], selectOn: [] }, 5);
    expect(Math.exp(t2.marginal.RR!)).toBeCloseTo(2, 1);
  });

  it('weight conversion keeps the risk at baseline and is reversible', () => {
    for (const [from, to] of [['OR', 'RR'], ['OR', 'RD'], ['RR', 'RD'], ['RD', 'OR']] as const) {
      const w = from === 'RD' ? 0.15 : Math.log(2.5);
      const v = convertWeight(w, 0.2, from, to);
      expect(rawRisk(to, 0.2, v)).toBeCloseTo(rawRisk(from, 0.2, w), 10);
      expect(convertWeight(v, 0.2, to, from)).toBeCloseTo(w, 10);
    }
  });

  it('flags risk-ratio models whose risks leave [0, 1], and offers exact fixes', () => {
    const dag: Dag = {
      nodes: [
        { id: 'A', label: 'A', x: 0, y: 0, kind: 'binary', base: 0.5, noiseSd: 1, unobserved: false },
        { id: 'L', label: 'L', x: 0, y: 0, kind: 'binary', base: 0.5, noiseSd: 1, unobserved: false },
        { id: 'Y', label: 'Y', x: 0, y: 0, kind: 'binary', base: 0.4, noiseSd: 1, unobserved: false, scale: 'RR' },
      ],
      edges: [{ id: '1', from: 'A', to: 'Y', weight: Math.log(2) }, { id: '2', from: 'L', to: 'Y', weight: Math.log(2) }],
      exposure: 'A', outcome: 'Y',
    };
    const y = dag.nodes[2];
    const v = validity(dag, y);
    expect(v.ok).toBe(false);
    expect(v.risk[1]).toBeCloseTo(1.6, 10);
    expect(invalidNodes(dag).map((n) => n.id)).toEqual(['Y']);
    expect(() => computeTruth(dag, { adjust: [], selectOn: [] }, 1)).not.toThrow();
    // Largest RR for A -> Y with L -> Y at 2: 0.4 * RR * 2 <= 1, so RR <= 1.25.
    expect(Math.exp(arrowFix(dag, y, '1')!)).toBeCloseTo(1.25, 10);
    // Largest baseline: base * 4 <= 1.
    expect(baseFix(dag, y)).toBe(0.25);
    for (const fix of [() => { dag.edges[0].weight = arrowFix(dag, y, '1')!; }, () => { y.base = baseFix(dag, y)!; }]) {
      const saved = structuredClone(dag);
      fix();
      expect(validity(dag, y).ok).toBe(true);
      Object.assign(dag, saved); y.base = saved.nodes[2].base;
    }
    y.scale = 'OR';
    expect(validity(dag, y).ok).toBe(true);
  });

  it('a continuous cause with no limit forces odds ratios; a uniform one allows a risk ratio', () => {
    const { dag } = preset('confounding');
    const L = dag.nodes.find((n) => n.id === 'L')!;
    const A = dag.nodes.find((n) => n.id === 'A')!;
    Object.assign(L, { kind: 'continuous', base: 0, noiseSd: 1 });
    expect(validity(dag, A).unbounded).toBe(true);
    const w = dag.edges.find((e) => e.from === 'L' && e.to === 'A')!.weight;
    expect(enforceScales(dag)).toEqual(['A']);
    expect(A.scale).toBe('OR');
    expect(dag.edges.find((e) => e.from === 'L' && e.to === 'A')!.weight).toBeCloseTo(convertWeight(w, 0.2, 'RR', 'OR'), 12);

    A.scale = 'RR';
    L.dist = 'uniform';
    expect(nodeRanges(dag).get('L')![1]).toBeCloseTo(Math.sqrt(3), 12);
    // 0.2 * 3^1.732 = 1.34 > 1: bounded but invalid, and fixable.
    const v = validity(dag, A);
    expect(v.unbounded).toBe(false);
    expect(v.ok).toBe(false);
    expect(enforceScales(dag)).toEqual([]);
    const fix = arrowFix(dag, A, dag.edges.find((e) => e.from === 'L' && e.to === 'A')!.id)!;
    expect(0.2 * Math.exp(fix * Math.sqrt(3))).toBeLessThanOrEqual(1);
    expect(0.2 * Math.exp((Math.log(Math.exp(fix) + 0.01)) * Math.sqrt(3))).toBeGreaterThan(1);
  });

  it('noise shapes are standardized to mean 0 and SD 1', () => {
    for (const dist of ['normal', 'uniform', 'skewed', 'heavy'] as const) {
      const dag: Dag = { nodes: [{ id: 'X', label: 'X', x: 0, y: 0, kind: 'continuous', base: 0, noiseSd: 1, unobserved: false, dist }], edges: [], exposure: null, outcome: null };
      const e = drawNoise(dag, 200_000, new Rng(7)).get('X')!;
      let m = 0, v = 0, sk = 0;
      for (const x of e) m += x;
      m /= e.length;
      for (const x of e) { v += (x - m) ** 2; sk += (x - m) ** 3; }
      v /= e.length; sk = sk / e.length / v ** 1.5;
      expect(Math.abs(m)).toBeLessThan(0.01);
      expect(Math.sqrt(v)).toBeCloseTo(1, 1);
      if (dist === 'skewed') expect(sk).toBeCloseTo(2, 0);
      if (dist === 'uniform') expect(e.reduce((a, b) => Math.max(a, b), -Infinity)).toBeLessThanOrEqual(Math.sqrt(3));
    }
  });

  it('prevalence is exact for binary causes and solving for it recovers the baseline risk', () => {
    const { dag } = preset('confounding');
    // P(A = 1) = 0.4 * 0.6 + 0.6 * 0.2 with RR 3 for L.
    expect(prevalence(dag, 'A')).toEqual({ value: expect.closeTo(0.36, 12), exact: true });
    const r = solveBase(dag, 'A', 0.27);
    expect(r.base).toBeCloseTo(0.27 / 1.8, 3);
    expect(r.prevalence).toBeCloseTo(0.27, 3);
    // RR 3 into A caps the baseline at 1/3, so prevalence cannot exceed 0.4 * 1 + 0.6 / 3 = 0.6.
    const hi = solveBase(dag, 'A', 0.9);
    expect(hi.prevalence).toBeLessThanOrEqual(0.6 + 1e-9);
    expect(hi.prevalence).toBeGreaterThan(0.59);
  });
});
