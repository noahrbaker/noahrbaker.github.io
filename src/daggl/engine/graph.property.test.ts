/**
 * Property-based check of the path-tracing graph engine against an independent
 * implementation: d-separation via the moralized ancestral graph (Lauritzen et al. 1990)
 * and the constructive back-door characterization of the adjustment criterion
 * (Z ∩ forb = ∅ and A ⫫ Y | Z in the proper back-door graph; Perković et al. 2018).
 */
import { describe, expect, it } from 'vitest';
import { analyze } from './graph';
import { Rng } from './stats';
import type { Dag } from './types';

type G = { nodes: string[]; edges: [string, string][] };

function anc(g: G, set: Set<string>): Set<string> {
  const out = new Set(set);
  const stack = [...set];
  while (stack.length) {
    const v = stack.pop()!;
    for (const [f, t] of g.edges) if (t === v && !out.has(f)) { out.add(f); stack.push(f); }
  }
  return out;
}
function desc(g: G, v: string): Set<string> {
  const out = new Set([v]);
  const stack = [v];
  while (stack.length) {
    const u = stack.pop()!;
    for (const [f, t] of g.edges) if (f === u && !out.has(t)) { out.add(t); stack.push(t); }
  }
  return out;
}

/** true iff x ⫫ y | z (d-separated), via moralization of the ancestral graph. */
export function dsep(g: G, x: string, y: string, z: Set<string>): boolean {
  const keep = anc(g, new Set([x, y, ...z]));
  const adj = new Map<string, Set<string>>([...keep].map((v) => [v, new Set()]));
  const link = (a: string, b: string) => { adj.get(a)!.add(b); adj.get(b)!.add(a); };
  for (const v of keep) {
    const pa = g.edges.filter(([f, t]) => t === v && keep.has(f)).map(([f]) => f);
    for (const p of pa) link(p, v);
    for (let i = 0; i < pa.length; i++) for (let j = i + 1; j < pa.length; j++) link(pa[i], pa[j]);
  }
  const seen = new Set([x]);
  const stack = [x];
  while (stack.length) {
    const v = stack.pop()!;
    if (v === y) return false;
    for (const w of adj.get(v)!) if (!seen.has(w) && !z.has(w)) { seen.add(w); stack.push(w); }
  }
  return true;
}

function independentValid(g: G, a: string, y: string, cond: Set<string>): boolean {
  const anY = anc(g, new Set([y]));
  const onCausal = [...desc(g, a)].filter((v) => v !== a && anY.has(v));
  const forb = new Set(onCausal.flatMap((v) => [...desc(g, v)]));
  for (const v of cond) if (forb.has(v)) return false;
  const pbd: G = { nodes: g.nodes, edges: g.edges.filter(([f, t]) => !(f === a && onCausal.includes(t))) };
  return dsep(pbd, a, y, cond);
}

function randomCase(rng: Rng) {
  const n = 3 + Math.floor(rng.uniform() * 6);
  const p = 0.2 + rng.uniform() * 0.45;
  const nodes = Array.from({ length: n }, (_, i) => `V${i}`);
  const edges: [string, string][] = [];
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (rng.uniform() < p) edges.push([nodes[i], nodes[j]]);
  // random labeling so exposure is not always earliest in the order
  const pick = () => nodes[Math.floor(rng.uniform() * n)];
  const a = pick();
  let y = pick();
  while (y === a) y = pick();
  const others = nodes.filter((v) => v !== a && v !== y);
  const unobserved = new Set(others.filter(() => rng.uniform() < 0.2));
  const selectOn = rng.uniform() < 0.25 ? others.filter(() => rng.uniform() < 0.25).slice(0, 1) : [];
  const adjust = others.filter((v) => !unobserved.has(v) && !selectOn.includes(v) && rng.uniform() < 0.35);
  const dag: Dag = {
    nodes: nodes.map((id) => ({ id, label: id, x: 0, y: 0, kind: 'binary', base: 0.3, noiseSd: 1, unobserved: unobserved.has(id) })),
    edges: edges.map(([from, to], k) => ({ id: `e${k}`, from, to, weight: 1 })),
    exposure: a, outcome: y,
  };
  return { g: { nodes, edges }, dag, a, y, adjust, selectOn, unobserved, others };
}

function* subsets<T>(xs: T[]): Generator<T[]> {
  for (let m = 0; m < 1 << xs.length; m++) yield xs.filter((_, i) => m & (1 << i));
}

describe('graph engine vs independent d-separation (random DAGs)', () => {
  const rng = new Rng(20261123);
  const cases = Array.from({ length: 4000 }, () => randomCase(rng));

  it('A and Y are d-connected iff at least one path is reported open', () => {
    for (const c of cases) {
      const res = analyze(c.dag, c.adjust, c.selectOn);
      const anyOpen = res.paths.some((p) => p.status.open);
      expect(anyOpen, JSON.stringify(c)).toBe(!dsep(c.g, c.a, c.y, new Set([...c.adjust, ...c.selectOn])));
    }
  });

  it('a path is causal iff it is directed A → … → Y; causal paths exist iff A is an ancestor of Y', () => {
    for (const c of cases) {
      const res = analyze(c.dag, [], []);
      expect(res.hasCausalPath).toBe(anc(c.g, new Set([c.y])).has(c.a));
      for (const p of res.paths) {
        const directed = p.nodes.every((v, i) => i === 0 || c.g.edges.some(([f, t]) => f === p.nodes[i - 1] && t === v));
        expect(p.causal).toBe(directed);
      }
    }
  });

  it('the validity verdict matches the constructive back-door criterion', () => {
    for (const c of cases) {
      const res = analyze(c.dag, c.adjust, c.selectOn);
      expect(res.valid, JSON.stringify(c)).toBe(independentValid(c.g, c.a, c.y, new Set([...c.adjust, ...c.selectOn])));
    }
  });

  it('minimal sufficient sets are exactly the minimal valid sets (brute force)', () => {
    for (const c of cases) {
      const cand = c.others.filter((v) => !c.unobserved.has(v) && !c.selectOn.includes(v));
      const valid = [...subsets(cand)].filter((s) => independentValid(c.g, c.a, c.y, new Set([...s, ...c.selectOn])));
      const minimal = valid.filter((s) => !valid.some((t) => t.length < s.length && t.every((v) => s.includes(v))));
      const got = analyze(c.dag, [], c.selectOn).minimalSets;
      const norm = (xs: string[][]) => xs.map((s) => [...s].sort().join(',')).sort();
      expect(norm(got), JSON.stringify(c)).toEqual(norm(minimal));
    }
  });
});
