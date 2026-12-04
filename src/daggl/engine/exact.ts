/**
 * Exact truth by enumeration. When every variable is binary (the outcome may be
 * continuous if it has no children), the structural model defines a finite joint
 * distribution: walk every combination of values in causal order, multiplying the
 * probability of each value given its parents. Sums over that tree give the true
 * marginal effect, the regression's pseudo-true coefficient and the selected-population
 * effect, with no simulation error.
 */
import { topoOrder } from './graph';
import { clamp01, interactionsOf, priorEvents, rawRisk, scaleOf } from './scales';
import type { AnalysisSpec, Dag } from './types';

/** Largest number of binary variables enumerated (2^18 ≈ 262,000 combinations). */
export const EXACT_MAX_BINARY = 18;

/** Why the joint distribution can or cannot be enumerated, in words. */
export function exactReason(dag: Dag): string {
  const y = dag.outcome;
  const nonBinary = dag.nodes.filter((n) => n.kind !== 'binary');
  const bad = nonBinary.find((n) => n.id !== y || dag.edges.some((e) => e.from === n.id));
  if (bad) return `${bad.label} is continuous${bad.id === y ? ' and has effects of its own' : ''}, so the combinations of values cannot be listed`;
  const nb = dag.nodes.length - nonBinary.length;
  if (nb > EXACT_MAX_BINARY) return `there are ${nb} binary variables, more than the ${EXACT_MAX_BINARY} that can be listed quickly`;
  return nonBinary.length ? 'every variable except the outcome is binary, so every combination of values can be listed' : 'every variable is binary, so every combination of values can be listed';
}

export function exactEligible(dag: Dag): boolean {
  const y = dag.outcome;
  const nonBinary = dag.nodes.filter((n) => n.kind !== 'binary');
  const okOutcome = nonBinary.every((n) => n.id === y && !dag.edges.some((e) => e.from === n.id));
  return okOutcome && dag.nodes.length - nonBinary.length <= EXACT_MAX_BINARY;
}

interface Walk {
  /** Called for each complete combination with its probability and the outcome's mean. */
  leaf: (vals: Float64Array, p: number, yMean: number) => void;
}

/** A fixed value, or a rule computed from the values already set (by node id). */
export type WalkFix = number | ((get: (id: string) => number) => number);

/** Enumerate every combination of values; `fixed` sets intervened nodes. */
export function walk(dag: Dag, fixed: Map<string, WalkFix>, w: Walk) {
  const { order, idx } = indexOf(dag);
  const nodes = order.map((id) => dag.nodes.find((n) => n.id === id)!);
  const inc = order.map((id) => dag.edges.filter((e) => e.to === id).map((e) => ({ k: idx.get(e.from)!, w: e.weight })));
  const ints = nodes.map((n) => interactionsOf(dag, n).map((t) => ({ a: idx.get(t.a)!, b: idx.get(t.b)!, w: t.weight })));
  const prior = nodes.map((n) => priorEvents(dag, n).map((p) => idx.get(p)!));
  const yK = idx.get(dag.outcome!)!;
  const vals = new Float64Array(order.length);
  const get = (id: string) => vals[idx.get(id)!];
  const rec = (k: number, p: number) => {
    if (p === 0) return;
    if (k === order.length) { w.leaf(vals, p, vals[yK]); return; }
    const node = nodes[k];
    let lp = 0;
    for (const e of inc[k]) lp += e.w * vals[e.k];
    for (const t of ints[k]) lp += t.w * vals[t.a] * vals[t.b];
    const f = fixed.get(order[k]);
    if (f !== undefined) { vals[k] = typeof f === 'number' ? f : f(get); rec(k + 1, p); return; }
    if (node.kind !== 'binary') {
      // Continuous outcome with no children: only its mean matters.
      vals[k] = node.base + lp;
      rec(k + 1, p);
      return;
    }
    const q = prior[k].some((j) => vals[j] === 1) ? 1 : clamp01(rawRisk(scaleOf(node), node.base, lp));
    vals[k] = 1; rec(k + 1, p * q);
    vals[k] = 0; rec(k + 1, p * (1 - q));
  };
  rec(0, 1);
}

/** Causal order of the nodes and each node's position in it. */
function indexOf(dag: Dag) {
  const order = topoOrder(dag);
  return { order, idx: new Map(order.map((id, k) => [id, k])) };
}

/** A modifier must be a binary variable that A does not affect (so it is the same in both worlds). */
export function modifierOk(dag: Dag, spec: AnalysisSpec, descA: Set<string>): boolean {
  const m = spec.modifier;
  if (!m || m === dag.exposure || m === dag.outcome || descA.has(m)) return false;
  return dag.nodes.find((n) => n.id === m)?.kind === 'binary';
}

export interface ExactTruth {
  mu1: number;
  mu0: number;
  conditional: number | null;
  selected: { mu1: number; mu0: number } | null;
  /** Mean outcome under each intervention within modifier = 0 and modifier = 1. */
  byModifier: { mu1: number; mu0: number; p: number }[] | null;
}

export function exactTruth(dag: Dag, spec: AnalysisSpec, descA: Set<string>): ExactTruth {
  const a = dag.exposure!;
  const yBinary = dag.nodes.find((n) => n.id === dag.outcome)!.kind === 'binary';
  const { idx } = indexOf(dag);

  // Mean outcome under each intervention, and within the selected population.
  const mu = [0, 0];
  const sel = [0, 0], selY = [0, 0];
  const useSel = spec.selectOn.length > 0 && spec.selectOn.every((s) => !descA.has(s));
  const mod = modifierOk(dag, spec, descA) ? idx.get(spec.modifier!)! : -1;
  const mp = [[0, 0], [0, 0]], my = [[0, 0], [0, 0]]; // [a][m]
  for (const av of [0, 1]) {
    walk(dag, new Map([[a, av]]), {
      leaf: (vals, p, y) => {
        mu[av] += p * y;
        if (useSel && spec.selectOn.every((s) => vals[idx.get(s)!] === 1)) { sel[av] += p; selY[av] += p * y; }
        if (mod >= 0) { const m = vals[mod]; mp[av][m] += p; my[av][m] += p * y; }
      },
    });
  }
  const byModifier = mod >= 0 && mp[1][0] > 0 && mp[1][1] > 0
    ? [0, 1].map((m) => ({ mu1: my[1][m] / mp[1][m], mu0: my[0][m] / mp[0][m], p: mp[1][m] }))
    : null;

  // Pseudo-true regression coefficient in a randomized trial (A ~ Bernoulli(1/2)). When the
  // sample is selected on variables the exposure does not affect, the trial is run in the
  // selected population, where the regression is fitted. Selection on a descendant of the exposure
  // (as in a case-control study) keeps the source-population coefficient: it is the quantity that
  // outcome-dependent sampling preserves.
  let conditional: number | null = null;
  const selPre = spec.selectOn.length > 0 && spec.selectOn.every((s) => !descA.has(s));
  if (spec.adjust.every((z) => !descA.has(z))) {
    const cells = new Map<string, { x: number[]; y: number; w: number }>();
    for (const av of [0, 1]) {
      walk(dag, new Map([[a, av]]), {
        leaf: (vals, p, y) => {
          if (selPre && !spec.selectOn.every((sv) => vals[idx.get(sv)!] === 1)) return;
          const x = [1, av, ...spec.adjust.map((z) => vals[idx.get(z)!])];
          if (yBinary) {
            for (const yy of [0, 1]) {
              const wgt = 0.5 * p * (yy === 1 ? y : 1 - y);
              if (wgt <= 0) continue;
              const key = `${x.join()}|${yy}`;
              const c = cells.get(key);
              if (c) c.w += wgt; else cells.set(key, { x, y: yy, w: wgt });
            }
          } else {
            // Least squares only needs E[Y | x] and the weight of each x.
            const key = x.join();
            const c = cells.get(key);
            if (c) { c.y = (c.y * c.w + y * 0.5 * p) / (c.w + 0.5 * p); c.w += 0.5 * p; } else cells.set(key, { x, y, w: 0.5 * p });
          }
        },
      });
    }
    const coef = yBinary ? weightedLogistic([...cells.values()]) : weightedLS([...cells.values()]);
    if (coef) conditional = coef[1];
  }

  return {
    mu1: mu[1], mu0: mu[0], conditional, byModifier,
    selected: useSel && sel[0] > 0 && sel[1] > 0 ? { mu1: selY[1] / sel[1], mu0: selY[0] / sel[0] } : null,
  };
}

export type Cell = { x: number[]; y: number; w: number };

function solve(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-14) return null;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((r, i) => r[n] / M[i][i]);
}

export function weightedLS(cells: Cell[]): number[] | null {
  const p = cells[0].x.length;
  const XtX = Array.from({ length: p }, () => new Array(p).fill(0));
  const Xty = new Array(p).fill(0);
  for (const c of cells) for (let j = 0; j < p; j++) {
    Xty[j] += c.w * c.x[j] * c.y;
    for (let k = 0; k < p; k++) XtX[j][k] += c.w * c.x[j] * c.x[k];
  }
  return solve(XtX, Xty);
}

/** Newton-Raphson for a logistic model fitted to weighted cells (population pseudo-true value). */
export function weightedLogistic(cells: Cell[]): number[] | null {
  const p = cells[0].x.length;
  let b = new Array(p).fill(0);
  for (let it = 0; it < 100; it++) {
    const H = Array.from({ length: p }, () => new Array(p).fill(0));
    const g = new Array(p).fill(0);
    for (const c of cells) {
      let eta = 0;
      for (let j = 0; j < p; j++) eta += b[j] * c.x[j];
      const m = 1 / (1 + Math.exp(-eta));
      for (let j = 0; j < p; j++) {
        g[j] += c.w * (c.y - m) * c.x[j];
        for (let k = 0; k < p; k++) H[j][k] += c.w * m * (1 - m) * c.x[j] * c.x[k];
      }
    }
    const step = solve(H, g);
    if (!step) return null;
    b = b.map((v, j) => v + step[j]);
    if (Math.max(...step.map(Math.abs)) < 1e-12) break;
  }
  return b.every((v) => Number.isFinite(v) && Math.abs(v) < 25) ? b : null;
}
