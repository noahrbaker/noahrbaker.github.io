/**
 * Prevalence of a binary variable in the natural population, P(X = 1), and the
 * baseline risk that gives a chosen prevalence. Exact by enumeration when the variable's
 * causes (all its ancestors) are binary; otherwise a fixed-seed Monte Carlo average,
 * which is monotone in the baseline risk, so the search still converges.
 */
import { ancestors, indexGraph } from './graph';
import { walk, EXACT_MAX_BINARY } from './exact';
import { drawNoise, generate } from './simulate';
import { baseInterval } from './scales';
import { Rng } from './stats';
import type { Dag } from './types';

const MC_N = 40_000;

function subDag(dag: Dag, id: string): Dag {
  const keep = ancestors(indexGraph(dag), id);
  keep.add(id);
  return {
    nodes: dag.nodes.filter((n) => keep.has(n.id)).map((n) => ({ ...n })),
    edges: dag.edges.filter((e) => keep.has(e.from) && keep.has(e.to)),
    exposure: null,
    outcome: id,
  };
}

export interface Prevalence { value: number; exact: boolean }

export function prevalence(dag: Dag, id: string): Prevalence {
  const sub = subDag(dag, id);
  const exact = sub.nodes.every((n) => n.kind === 'binary') && sub.nodes.length <= EXACT_MAX_BINARY;
  if (exact) {
    let m = 0;
    walk(sub, new Map(), { leaf: (_v, p, y) => { m += p * y; } });
    return { value: m, exact: true };
  }
  const noise = drawNoise(sub, MC_N, new Rng(0x9e3779b9));
  const x = generate(sub, noise, MC_N).get(id)!;
  let s = 0;
  for (let i = 0; i < MC_N; i++) s += x[i];
  return { value: s / MC_N, exact: false };
}

/**
 * Baseline risk that gives prevalence `target`, searched within the bases that keep the
 * node's arrows valid. Returns the closest achievable base and its prevalence.
 */
export function solveBase(dag: Dag, id: string, target: number): { base: number; prevalence: number } {
  const sub = subDag(dag, id);
  const node = sub.nodes.find((n) => n.id === id)!;
  const [a, b] = baseInterval(sub, node);
  const at = (base: number) => { node.base = base; return prevalence(sub, id).value; };
  const pa = at(a), pb = at(b);
  if (target <= pa) return { base: a, prevalence: pa };
  if (target >= pb) return { base: b, prevalence: pb };
  let lo = a, hi = b;
  for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (at(m) < target) lo = m; else hi = m; }
  const base = Math.round(((lo + hi) / 2) * 1e4) / 1e4;
  return { base, prevalence: at(base) };
}
