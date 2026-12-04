/**
 * Sensitivity analysis for unmeasured confounding on the risk ratio scale, checked against the
 * causal model.
 *
 * Bounding factor (Ding & VanderWeele 2016): within a stratum C = c, if C and U together suffice
 * to control confounding, then observed RR / true RR ≤ B = RR_EU·RR_UD / (RR_EU + RR_UD − 1), where
 *   RR_EU = max over u of P(U = u | A = 1, c) / P(U = u | A = 0, c)
 *   RR_UD = max over a of [max over u of P(Y | a, u, c) / min over u of P(Y | a, u, c)].
 * When the bias is downward, exposure levels are swapped (RR_EU uses P(u | 0, c) / P(u | 1, c)).
 * The E-value (VanderWeele & Ding 2017) is the common value of RR_EU = RR_UD at which B equals
 * the observed RR: E = RR + sqrt(RR(RR − 1)) for RR ≥ 1, applied to 1/RR when RR < 1.
 */
import { analyze, descendants, indexGraph, topoOrder } from './graph';
import { exactEligible, walk } from './exact';
import type { AnalysisSpec, Dag } from './types';

/** E-value for a risk ratio. */
export function eValue(rr: number): number {
  if (!Number.isFinite(rr) || rr <= 0) return NaN;
  const r = rr < 1 ? 1 / rr : rr;
  return r + Math.sqrt(r * (r - 1));
}

/** E-value for the confidence limit closest to the null; 1 when the interval contains 1. */
export function eValueCI(lo: number, hi: number): number {
  if (lo <= 1 && hi >= 1) return 1;
  return eValue(lo > 1 ? lo : hi);
}

export const boundingFactor = (rrEU: number, rrUD: number) =>
  !Number.isFinite(rrEU) || !Number.isFinite(rrUD) ? Infinity : (rrEU * rrUD) / (rrEU + rrUD - 1);

export interface StratumBound {
  /** Values of the adjustment variables in this stratum. */
  c: Record<string, number>;
  share: number;
  observed: number;
  truth: number;
  /** observed / truth. */
  biasRatio: number;
  rrEU: number;
  rrUD: number;
  bound: number;
  /** The bound holds: max(biasRatio, 1/biasRatio) ≤ B. */
  holds: boolean;
  /** E-value of the observed RR, and of the bias itself (what it would take to move observed to truth). */
  eObserved: number;
  eBias: number;
}

export interface Sensitivity {
  /** Unmeasured variables treated jointly as U. */
  U: string[];
  strata: StratumBound[];
}

/**
 * Exact stratum-specific check of the bounding factor. Requires every variable binary, a binary
 * outcome, no selection, and that the adjustment set plus the unmeasured non-descendants of the
 * exposure be sufficient (the bias is then due to unmeasured confounding only).
 */
export function confoundingBounds(dag: Dag, spec: AnalysisSpec): Sensitivity | { reason: string } {
  const a = dag.exposure!, y = dag.outcome!;
  if (dag.nodes.find((n) => n.id === y)!.kind !== 'binary') return { reason: 'The risk ratio bound needs a binary outcome.' };
  if (!exactEligible(dag) || dag.nodes.some((n) => n.kind !== 'binary')) return { reason: 'The exact check needs every variable to be binary.' };
  if (spec.selectOn.length) return { reason: 'The bound concerns confounding; this analysis also restricts the sample.' };
  const g = indexGraph(dag);
  const deA = descendants(g, a);
  const U = dag.nodes.filter((n) => n.unobserved && !deA.has(n.id) && n.id !== y).map((n) => n.id);
  if (!analyze(dag, spec.adjust, []).valid && !analyze(dag, [...spec.adjust, ...U], []).valid) {
    return { reason: 'Even with the unmeasured variables added, the adjustment set is not sufficient, so the bias is not from unmeasured confounding alone.' };
  }
  if (!U.length) return { reason: 'No unmeasured variable could confound this analysis.' };
  if (analyze(dag, spec.adjust, []).valid) return { reason: 'The adjustment set is sufficient, so there is no unmeasured confounding to bound.' };
  const pos = new Map(topoOrder(dag).map((id, k) => [id, k]));
  type Cell = { p: [number, number]; py: [number, number] };
  const strata = new Map<string, { c: number[]; u: Map<string, Cell> }>();
  walk(dag, new Map(), {
    leaf: (vals, p, yv) => {
      const c = spec.adjust.map((z) => vals[pos.get(z)!]);
      const ck = c.join();
      const uk = U.map((u) => vals[pos.get(u)!]).join();
      const s = strata.get(ck) ?? { c, u: new Map<string, Cell>() };
      const cell = s.u.get(uk) ?? { p: [0, 0], py: [0, 0] };
      const av = vals[pos.get(a)!];
      cell.p[av] += p; cell.py[av] += p * yv;
      s.u.set(uk, cell);
      strata.set(ck, s);
    },
  });
  let total = 0;
  for (const s of strata.values()) for (const c of s.u.values()) total += c.p[0] + c.p[1];
  const out: StratumBound[] = [];
  for (const s of strata.values()) {
    const cells = [...s.u.values()].filter((c) => c.p[0] + c.p[1] > 1e-15);
    if (cells.some((c) => c.p[0] < 1e-15 || c.p[1] < 1e-15)) continue; // risks undefined in some (a, u, c)
    const pc = cells.reduce((t, c) => t + c.p[0] + c.p[1], 0);
    const pa = [cells.reduce((t, c) => t + c.p[0], 0), cells.reduce((t, c) => t + c.p[1], 0)];
    const m = (c: Cell, av: 0 | 1) => c.py[av] / c.p[av];
    const observed = (cells.reduce((t, c) => t + c.py[1], 0) / pa[1]) / (cells.reduce((t, c) => t + c.py[0], 0) / pa[0]);
    const truth = cells.reduce((t, c) => t + ((c.p[0] + c.p[1]) / pc) * m(c, 1), 0) / cells.reduce((t, c) => t + ((c.p[0] + c.p[1]) / pc) * m(c, 0), 0);
    const biasRatio = observed / truth;
    const up = biasRatio >= 1;
    const rrEU = Math.max(...cells.map((c) => (up ? (c.p[1] / pa[1]) / (c.p[0] / pa[0]) : (c.p[0] / pa[0]) / (c.p[1] / pa[1]))));
    const rrUD = Math.max(...([0, 1] as const).map((av) => {
      const r = cells.map((c) => m(c, av));
      return Math.max(...r) / Math.min(...r);
    }));
    const bound = boundingFactor(rrEU, rrUD);
    const dev = up ? biasRatio : 1 / biasRatio;
    out.push({
      c: Object.fromEntries(spec.adjust.map((z, k) => [z, s.c[k]])),
      share: pc / total, observed, truth, biasRatio, rrEU, rrUD, bound,
      holds: dev <= bound * (1 + 1e-9), eObserved: eValue(observed), eBias: eValue(biasRatio),
    });
  }
  out.sort((x, y) => y.share - x.share);
  return { U, strata: out };
}
