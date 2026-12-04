/**
 * Mediation: natural direct and indirect effects through a chosen mediator M.
 *
 * Truth: in the structural model each variable keeps its own exogenous noise in every
 * counterfactual world, so cross-world quantities such as E[Y(1, M(0))] are defined (Pearl 2001).
 * When every variable is binary they are computed exactly by enumerating two coupled worlds:
 * a binary variable is 1{U < p}, so with the same U in both worlds the pair of values is fixed by
 * where U falls among the two worlds' risks. Otherwise they are simulated with common noise.
 *
 * Identification (Pearl 2001; VanderWeele 2015) with pre-exposure covariates C:
 *   (1) C is sufficient for A → Y, (2) C ∪ {A} is sufficient for M → Y, (3) C is sufficient for
 *   A → M, and (4) no mediator-outcome confounder is affected by A. In a DAG, (2) with C free of
 *   descendants of A implies (4); when it fails only because of such a confounder, DAGgl names it.
 *
 * Estimate: the large-sample value of the mediation formula (Pearl 2001; Robins & Greenland 1992)
 *   E[Y(a, M(a*))] = Σ_c P(c) Σ_m E[Y | a, m, c] P(m | a*, c), computed exactly when all are binary.
 */
import { ancestors, descendants, indexGraph, isValidAdjustment, topoOrder } from './graph';
import { isValidAdjustmentForSet } from './covariates';
import { exactEligible, walk } from './exact';
import { clamp01, interactionsOf, priorEvents, rawRisk, scaleOf } from './scales';
import { drawNoise, generate } from './simulate';
import { mean, Rng } from './stats';
import type { Dag } from './types';

export interface MediationValues {
  /** E[Y(1)], E[Y(0)], E[Y(1, M(0))], and E[Y(a, m)] for m = 0, 1 (binary M only). */
  y1: number; y0: number; y10: number;
  cde?: { m0: [number, number]; m1: [number, number] };
}

/** Enumerate two coupled worlds; `fixed[w]` gives each world's interventions (a value, or another world's value of a node). */
export function coupledWalk(dag: Dag, fixed: Map<string, number | { from: number; node: string }>[], leaf: (vals: Float64Array[], p: number) => void) {
  const order = topoOrder(dag);
  const idx = new Map(order.map((id, k) => [id, k]));
  const nodes = order.map((id) => dag.nodes.find((n) => n.id === id)!);
  const inc = order.map((id) => dag.edges.filter((e) => e.to === id).map((e) => ({ k: idx.get(e.from)!, w: e.weight })));
  const ints = nodes.map((n) => interactionsOf(dag, n).map((t) => ({ a: idx.get(t.a)!, b: idx.get(t.b)!, w: t.weight })));
  const prior = nodes.map((n) => priorEvents(dag, n).map((p) => idx.get(p)!));
  const W = fixed.length;
  const vals = Array.from({ length: W }, () => new Float64Array(order.length));
  const rec = (k: number, p: number) => {
    if (p === 0) return;
    if (k === order.length) { leaf(vals, p); return; }
    const node = nodes[k];
    const q: number[] = [];
    const forced: (number | null)[] = [];
    // A value taken from another world is read after that world has set it (see below).
    const fromWorld: ({ from: number; node: string } | null)[] = [];
    for (let w = 0; w < W; w++) {
      const f = fixed[w].get(order[k]);
      fromWorld.push(f !== undefined && typeof f !== 'number' ? f : null);
      if (f !== undefined) { forced.push(typeof f === 'number' ? f : null); q.push(NaN); continue; }
      forced.push(null);
      let lp = 0;
      for (const e of inc[k]) lp += e.w * vals[w][e.k];
      for (const t of ints[k]) lp += t.w * vals[w][t.a] * vals[w][t.b];
      q.push(node.kind === 'binary' ? (prior[k].some((j) => vals[w][j] === 1) ? 1 : clamp01(rawRisk(scaleOf(node), node.base, lp))) : node.base + lp);
    }
    const pull = () => { for (let w = 0; w < W; w++) { const f = fromWorld[w]; if (f) vals[w][k] = vals[f.from][idx.get(f.node)!]; } };
    if (node.kind !== 'binary') {
      // Continuous outcome with no children: only its mean matters.
      for (let w = 0; w < W; w++) if (!fromWorld[w]) vals[w][k] = forced[w] ?? q[w];
      pull();
      rec(k + 1, p);
      return;
    }
    // Split U ∈ [0, 1] at every world's risk; within a segment every world's value is fixed.
    const cuts = [0, 1, ...q.filter((x) => Number.isFinite(x))].sort((x, y) => x - y);
    for (let s = 0; s < cuts.length - 1; s++) {
      const len = cuts[s + 1] - cuts[s];
      if (len <= 0) continue;
      const u = (cuts[s] + cuts[s + 1]) / 2;
      for (let w = 0; w < W; w++) if (!fromWorld[w]) vals[w][k] = forced[w] ?? (u < q[w] ? 1 : 0);
      pull();
      rec(k + 1, p * len);
    }
  };
  rec(0, 1);
}

/** Exact enumeration is used when it stays small: binary variables, at most 14 of them. */
export const mediationExact = (dag: Dag) => exactEligible(dag) && dag.nodes.filter((n) => n.kind === 'binary').length <= 14;

export function mediationTruth(dag: Dag, m: string, seed = 1, N = 400_000): MediationValues & { method: 'exact' | 'simulated'; se?: { nde: number; nie: number } } {
  const a = dag.exposure!, y = dag.outcome!;
  const mBinary = dag.nodes.find((n) => n.id === m)!.kind === 'binary';
  const yK = topoOrder(dag).indexOf(y);
  if (mediationExact(dag)) {
    const mean1 = (fx: Map<string, number>) => { let s = 0; walk(dag, fx, { leaf: (_v, p, yv) => { s += p * yv; } }); return s; };
    let y10 = 0;
    coupledWalk(dag, [new Map([[a, 0]]), new Map<string, number | { from: number; node: string }>([[a, 1], [m, { from: 0, node: m }]])], (vals, p) => { y10 += p * vals[1][yK]; });
    const cde = mBinary
      ? { m0: [mean1(new Map([[a, 0], [m, 0]])), mean1(new Map([[a, 1], [m, 0]]))] as [number, number], m1: [mean1(new Map([[a, 0], [m, 1]])), mean1(new Map([[a, 1], [m, 1]]))] as [number, number] }
      : undefined;
    return { method: 'exact', y1: mean1(new Map([[a, 1]])), y0: mean1(new Map([[a, 0]])), y10, cde };
  }
  const noise = drawNoise(dag, N, new Rng((seed * 48271 + 11) >>> 0));
  const w0 = generate(dag, noise, N, new Map([[a, 0]]));
  const Y0 = w0.get(y)!;
  const Y1 = generate(dag, noise, N, new Map([[a, 1]])).get(y)!;
  const Y10 = generate(dag, noise, N, new Map<string, number | Float64Array>([[a, 1], [m, w0.get(m)!]])).get(y)!;
  const se = (f: (i: number) => number) => { let s = 0, s2 = 0; for (let i = 0; i < N; i++) { const v = f(i); s += v; s2 += v * v; } const mu = s / N; return Math.sqrt(Math.max(0, s2 / N - mu * mu) / N); };
  const cde = mBinary
    ? {
        m0: [mean(generate(dag, noise, N, new Map([[a, 0], [m, 0]])).get(y)!), mean(generate(dag, noise, N, new Map([[a, 1], [m, 0]])).get(y)!)] as [number, number],
        m1: [mean(generate(dag, noise, N, new Map([[a, 0], [m, 1]])).get(y)!), mean(generate(dag, noise, N, new Map([[a, 1], [m, 1]])).get(y)!)] as [number, number],
      }
    : undefined;
  return { method: 'simulated', y1: mean(Y1), y0: mean(Y0), y10: mean(Y10), cde, se: { nde: se((i) => Y10[i] - Y0[i]), nie: se((i) => Y1[i] - Y10[i]) } };
}

export interface MediationCondition { ok: boolean; text: string }

export interface MediationCheck {
  conditions: MediationCondition[];
  identified: boolean;
  /** Mediator-outcome confounders affected by the exposure (recanting witnesses). */
  exposureInduced: string[];
}

export function mediationConditions(dag: Dag, m: string, C: string[]): MediationCheck {
  const a = dag.exposure!, y = dag.outcome!;
  const g = indexGraph(dag);
  const lab = (id: string) => dag.nodes.find((n) => n.id === id)?.label ?? id;
  const L = (ids: string[]) => (ids.length ? `{${ids.map(lab).join(', ')}}` : 'no variables');
  const deA = descendants(g, a);
  const post = C.filter((c) => deA.has(c));
  const Cs = new Set(C);
  const c1 = post.length === 0 && isValidAdjustment(g, a, y, Cs);
  const c3 = post.length === 0 && isValidAdjustment(g, a, m, Cs);
  const c2 = post.length === 0 && isValidAdjustmentForSet(g, new Set([m]), y, new Set([...C, a])).valid;
  // Exposure-induced mediator-outcome confounders: descendants of A, not M, that are ancestors of
  // M and of Y by a path avoiding M, and whose addition (with C and A) makes M → Y sufficient.
  const anM = ancestors(g, m);
  const exposureInduced = !c2
    ? dag.nodes.map((n) => n.id).filter((l) => l !== a && l !== m && l !== y && deA.has(l) && anM.has(l) && isValidAdjustmentForSet(g, new Set([m]), y, new Set([...C, a, l])).valid)
    : [];
  const conditions: MediationCondition[] = [
    { ok: post.length === 0, text: post.length ? `${L(post)} ${post.length > 1 ? 'are' : 'is'} affected by ${lab(a)}; the covariates must be pre-exposure.` : `The covariates ${L(C)} are not affected by ${lab(a)}.` },
    { ok: c1, text: `${L(C)} is sufficient for the effect of ${lab(a)} on ${lab(y)}.` },
    { ok: c3, text: `${L(C)} is sufficient for the effect of ${lab(a)} on ${lab(m)}.` },
    { ok: c2, text: `${L([...C, a])} is sufficient for the effect of ${lab(m)} on ${lab(y)} (no unblocked mediator-outcome confounding).` },
  ];
  if (exposureInduced.length) {
    conditions.push({ ok: false, text: `${L(exposureInduced)} confounds ${lab(m)} and ${lab(y)} and is itself affected by ${lab(a)}. Adjusting for it would block part of the effect, and not adjusting leaves confounding: the mediation formula does not identify the natural effects, even if it is measured. If it is measured, interventional analogues of these effects are still identified [@vanderweele2014decomp].` });
  }
  return { conditions, identified: conditions.every((c) => c.ok), exposureInduced };
}

export interface MediationEstimate {
  /** Mediation-formula values of E[Y(1)], E[Y(0)], E[Y(1, M(0))]. */
  y1: number; y0: number; y10: number;
  /** Contrast of A in a model that also adjusts for M, standardized over (C, M). */
  adjustedForM: number;
}

/** Large-sample value of the mediation formula with covariates C (every variable binary). */
export function mediationFormula(dag: Dag, m: string, C: string[]): MediationEstimate | null {
  if (!exactEligible(dag) || dag.nodes.find((n) => n.id === m)!.kind !== 'binary') return null;
  const a = dag.exposure!;
  const pos = new Map(topoOrder(dag).map((id, k) => [id, k]));
  // cells[c][a][m] = { p, py }
  const cells = new Map<string, { p: number[][]; py: number[][] }>();
  walk(dag, new Map(), {
    leaf: (v, p, yv) => {
      const key = C.map((c) => v[pos.get(c)!]).join();
      const cell = cells.get(key) ?? { p: [[0, 0], [0, 0]], py: [[0, 0], [0, 0]] };
      const av = v[pos.get(a)!], mv = v[pos.get(m)!];
      cell.p[av][mv] += p; cell.py[av][mv] += p * yv;
      cells.set(key, cell);
    },
  });
  let y1 = 0, y0 = 0, y10 = 0, adj = 0;
  for (const c of cells.values()) {
    const pc = c.p[0][0] + c.p[0][1] + c.p[1][0] + c.p[1][1];
    if (pc < 1e-15) continue;
    if ([0, 1].some((av) => [0, 1].some((mv) => c.p[av][mv] < 1e-15))) return null;
    const pm = (av: number, mv: number) => c.p[av][mv] / (c.p[av][0] + c.p[av][1]);
    const ey = (av: number, mv: number) => c.py[av][mv] / c.p[av][mv];
    y1 += pc * (ey(1, 0) * pm(1, 0) + ey(1, 1) * pm(1, 1));
    y0 += pc * (ey(0, 0) * pm(0, 0) + ey(0, 1) * pm(0, 1));
    y10 += pc * (ey(1, 0) * pm(0, 0) + ey(1, 1) * pm(0, 1));
    for (const mv of [0, 1]) adj += (c.p[0][mv] + c.p[1][mv]) * (ey(1, mv) - ey(0, mv));
  }
  return { y1, y0, y10, adjustedForM: adj };
}
