import { describe, expect, it } from 'vitest';
import { coefficientMeanings, optimalSet } from './covariates';
import { analyze, topoOrder } from './graph';
import { drawNoise, generate } from './simulate';
import { ols, Rng } from './stats';
import type { Dag, DagNode } from './types';

const cnode = (id: string): DagNode => ({ id, label: id, x: 0, y: 0, kind: 'continuous', base: 0, noiseSd: 1, unobserved: false });

/** Random linear-Gaussian DAG over n nodes in a random causal order, with A before Y. */
function randomLinear(rng: Rng, n: number, p: number): Dag {
  const ids = Array.from({ length: n }, (_, i) => `V${i}`);
  const nodes = ids.map(cnode);
  const edges = [];
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    if (rng.uniform() < p) edges.push({ id: `e${i}_${j}`, from: ids[i], to: ids[j], weight: (rng.uniform() < 0.5 ? -1 : 1) * (0.3 + 0.7 * rng.uniform()) });
  }
  const ai = Math.floor(rng.uniform() * (n - 2));
  const yi = ai + 1 + Math.floor(rng.uniform() * (n - ai - 1));
  return { nodes, edges, exposure: ids[ai], outcome: ids[yi] };
}

/** Total effect of `from` on `to` in a linear SEM, optionally with some variables held fixed (their incoming edges cut). */
function linearEffect(dag: Dag, from: string, to: string, held: string[] = []): number {
  const eff = new Map<string, number>();
  for (const id of topoOrder(dag)) {
    if (id === from) { eff.set(id, 1); continue; }
    if (held.includes(id)) { eff.set(id, 0); continue; }
    let s = 0;
    for (const e of dag.edges) if (e.to === id) s += e.weight * (eff.get(e.from) ?? 0);
    eff.set(id, s);
  }
  return eff.get(to)!;
}

function fit(dag: Dag, covars: string[], N: number, seed: number) {
  const data = generate(dag, drawNoise(dag, N, new Rng(seed)), N);
  const X = [new Float64Array(N).fill(1), data.get(dag.exposure!)!, ...covars.map((z) => data.get(z)!)];
  return ols(X, data.get(dag.outcome!)!);
}

describe('coefficient meanings (Table 2 fallacy)', () => {
  it('classic example: a confounder whose effect runs partly through the exposure', () => {
    const dag: Dag = {
      nodes: ['L', 'A', 'Y'].map(cnode),
      edges: [{ id: '1', from: 'L', to: 'A', weight: 1 }, { id: '2', from: 'L', to: 'Y', weight: 1 }, { id: '3', from: 'A', to: 'Y', weight: 1 }],
      exposure: 'A', outcome: 'Y',
    };
    const [m] = coefficientMeanings(dag, ['L'], []);
    expect(m.kind).toBe('direct');
    expect(m.heldFixed).toEqual(['A']);
  });

  it('M-bias collider and a variable with an unmeasured confounder have no causal meaning', () => {
    const dag: Dag = {
      nodes: ['U1', 'U2', 'C', 'A', 'Y'].map(cnode),
      edges: [
        { id: '1', from: 'U1', to: 'A', weight: 1 }, { id: '2', from: 'U1', to: 'C', weight: 1 },
        { id: '3', from: 'U2', to: 'C', weight: 1 }, { id: '4', from: 'U2', to: 'Y', weight: 1 }, { id: '5', from: 'A', to: 'Y', weight: 1 },
      ],
      exposure: 'A', outcome: 'Y',
    };
    expect(coefficientMeanings(dag, ['C'], [])[0].kind).toBe('none');
  });

  it('every coefficient given a causal meaning matches the linear-SEM effect, across random DAGs', () => {
    const rng = new Rng(4242);
    let checked = 0;
    for (let t = 0; t < 60 && checked < 40; t++) {
      const dag = randomLinear(rng, 6, 0.45);
      const others = dag.nodes.map((n) => n.id).filter((id) => id !== dag.exposure && id !== dag.outcome);
      const adjust = others.filter(() => rng.uniform() < 0.5);
      if (!adjust.length) continue;
      const meanings = coefficientMeanings(dag, adjust, []);
      const f = fit(dag, adjust, 100_000, t + 1);
      meanings.forEach((m, k) => {
        if (m.kind === 'none') return;
        const coef = f.coef[2 + k], se = f.se[2 + k];
        const expected = m.kind === 'zero' ? 0 : linearEffect(dag, m.id, dag.outcome!, m.heldFixed);
        expect(Math.abs(coef - expected)).toBeLessThan(5 * se + 1e-9);
        checked++;
      });
    }
    expect(checked).toBeGreaterThan(20);
  });
});

describe('optimal adjustment set', () => {
  it('adds a precision variable and drops an instrument', () => {
    const dag: Dag = {
      nodes: ['Z', 'C', 'P', 'A', 'Y'].map(cnode),
      edges: [
        { id: '1', from: 'Z', to: 'A', weight: 1 }, { id: '2', from: 'C', to: 'A', weight: 1 }, { id: '3', from: 'C', to: 'Y', weight: 1 },
        { id: '4', from: 'P', to: 'Y', weight: 1 }, { id: '5', from: 'A', to: 'Y', weight: 1 },
      ],
      exposure: 'A', outcome: 'Y',
    };
    expect(optimalSet(dag).set).toEqual(['C', 'P']);
  });

  it('is valid and has the smallest OLS standard error among valid sets, across random linear DAGs', () => {
    const rng = new Rng(99);
    let compared = 0;
    for (let t = 0; t < 80 && compared < 25; t++) {
      const dag = randomLinear(rng, 6, 0.5);
      const o = optimalSet(dag);
      if (!o.set) continue;
      const an = analyze(dag, o.set, []);
      expect(an.valid).toBe(true);
      const sets = analyze(dag, [], []).minimalSets.filter((s) => s.join() !== o.set!.join());
      if (!sets.length) continue;
      const seO = fit(dag, o.set, 50_000, 7).se[1];
      for (const s of sets) {
        const seS = fit(dag, s, 50_000, 7).se[1];
        expect(seO).toBeLessThan(seS * 1.03);
      }
      compared++;
    }
    expect(compared).toBeGreaterThan(10);
  });
});
