/**
 * Effect scales for arrows into a binary variable, and the range checks that keep
 * risk-ratio and risk-difference models valid. The scale is a property of the child,
 * because it defines the child's structural equation:
 *   OR (logistic):     P = expit(logit(base) + Σ w·pa)      w = log odds ratio
 *   RR (log-linear):   P = base · exp(Σ w·pa)               w = log risk ratio
 *   RD (additive):     P = base + Σ w·pa                    w = risk difference
 * OR models always give risks in (0, 1). RR and RD models are valid only when every
 * value the parents can take keeps the risk in [0, 1]; DAGgl checks this from each
 * variable's range, over every combination of the parents' values (so conservatively when
 * the parents are dependent), and refuses to simulate otherwise.
 */
import { expit, logit } from './stats';
import { topoOrder } from './graph';
import type { Dag, DagNode, Interaction, NoiseDist, RiskScale } from './types';

export const scaleOf = (n: DagNode): RiskScale => n.scale ?? 'OR';
export const distOf = (n: DagNode): NoiseDist => n.dist ?? 'normal';

export const SCALE_LABEL: Record<RiskScale, string> = {
  OR: 'Odds ratio',
  RR: 'Risk ratio',
  RD: 'Risk difference',
};

/** Linear predictor (Σ w·pa) → risk. */
export function rawRisk(scale: RiskScale, base: number, lp: number): number {
  // Only the logit needs a baseline strictly inside (0, 1); RR and RD allow 0 and 1 exactly.
  if (scale === 'OR') return expit(logit(Math.min(Math.max(base, 1e-6), 1 - 1e-6)) + lp);
  if (scale === 'RR') return base * Math.exp(lp);
  return base + lp;
}

/** Guards against floating-point error only; valid models never need it. */
export const clamp01 = (p: number) => Math.min(Math.max(p, 0), 1);

/** Weight on `to` scale giving the same risk when the parent is 1 (others 0) as `w` on `from`. */
export function convertWeight(w: number, base: number, from: RiskScale, to: RiskScale): number {
  if (from === to) return w;
  const p0 = Math.min(Math.max(base, 0.001), 0.999);
  const p1 = Math.min(Math.max(rawRisk(from, p0, w), 0.001), 0.999);
  if (to === 'OR') return logit(p1) - logit(p0);
  if (to === 'RR') return Math.log(p1 / p0);
  return p1 - p0;
}

/** A node's interaction terms whose two variables are both still its causes. */
export function interactionsOf(dag: Dag, node: DagNode): Interaction[] {
  if (!node.inter?.length) return [];
  const pa = new Set(dag.edges.filter((e) => e.to === node.id).map((e) => e.from));
  return node.inter.filter((t) => t.a !== t.b && pa.has(t.a) && pa.has(t.b));
}

/** Earlier occurrences of the event `node` records: when any is 1, `node` is 1. */
export function priorEvents(dag: Dag, node: DagNode): string[] {
  if (node.kind !== 'binary') return [];
  return dag.nodes.filter((n) => n.eventOf === node.id && n.kind === 'binary' && dag.edges.some((e) => e.from === n.id && e.to === node.id)).map((n) => n.id);
}

const LINK: Record<RiskScale, (p: number) => number> = { OR: logit, RR: Math.log, RD: (p) => p };

/**
 * Convert every arrow and interaction into a binary node to another scale. Each arrow keeps
 * the risk when its cause is 1 and the others are 0; each interaction keeps the risk when
 * both of its causes are 1 and the others are 0.
 */
export function convertNode(dag: Dag, node: DagNode, to: RiskScale): { edges: Record<string, number>; inter: Interaction[] } {
  const from = scaleOf(node);
  const inc = dag.edges.filter((e) => e.to === node.id);
  const edges: Record<string, number> = {};
  for (const e of inc) edges[e.id] = convertWeight(e.weight, node.base, from, to);
  const wOld = (id: string) => inc.find((e) => e.from === id)?.weight ?? 0;
  const wNew = (id: string) => { const e = inc.find((x) => x.from === id); return e ? edges[e.id] : 0; };
  const p0 = Math.min(Math.max(node.base, 0.001), 0.999);
  const inter = (node.inter ?? []).map((t) => {
    const p11 = Math.min(Math.max(rawRisk(from, p0, wOld(t.a) + wOld(t.b) + t.weight), 0.001), 0.999);
    return { ...t, weight: LINK[to](p11) - LINK[to](p0) - wNew(t.a) - wNew(t.b) };
  });
  return { edges, inter };
}

// ---- noise distributions (all standardized to mean 0, SD 1) ----

export const DIST_LABEL: Record<NoiseDist, string> = {
  normal: 'Normal',
  uniform: 'Uniform',
  skewed: 'Right-skewed',
  heavy: 'Heavy-tailed',
};

export const DIST_HINT: Record<NoiseDist, string> = {
  normal: 'Bell-shaped, with no upper or lower limit.',
  uniform: 'Flat between mean − 1.73 SD and mean + 1.73 SD, so it has hard limits.',
  skewed: 'Shifted exponential: no value below mean − 1 SD, a long right tail (skewness 2).',
  heavy: 'Student t with 5 degrees of freedom: more extreme values than a normal.',
};

const SQ3 = Math.sqrt(3);
/** Support of the standardized noise. */
export const DIST_SUPPORT: Record<NoiseDist, [number, number]> = {
  normal: [-Infinity, Infinity],
  uniform: [-SQ3, SQ3],
  skewed: [-1, Infinity],
  heavy: [-Infinity, Infinity],
};

/** Density of the standardized noise, for the Inspector's shape preview. */
export function distDensity(d: NoiseDist, x: number): number {
  if (d === 'normal') return Math.exp(-x * x / 2) / Math.sqrt(2 * Math.PI);
  if (d === 'uniform') return Math.abs(x) <= SQ3 ? 1 / (2 * SQ3) : 0;
  if (d === 'skewed') return x >= -1 ? Math.exp(-(x + 1)) : 0;
  // t5 scaled to SD 1: X = T·sqrt(3/5).
  const s = Math.sqrt(3 / 5), t = x / s, nu = 5;
  const c = 8 / (3 * Math.PI * Math.sqrt(5)); // Γ(3)/(sqrt(5π)Γ(5/2))
  return (c * Math.pow(1 + (t * t) / nu, -(nu + 1) / 2)) / s;
}

// ---- ranges ----

export type Range = [number, number];

const mulRange = (w: number, [lo, hi]: Range): Range => {
  if (w === 0) return [0, 0];
  return w > 0 ? [w * lo, w * hi] : [w * hi, w * lo];
};

/** Every value each variable can take, from its causes' ranges and its own noise. */
export function nodeRanges(dag: Dag): Map<string, Range> {
  const out = new Map<string, Range>();
  for (const id of topoOrder(dag)) {
    const n = dag.nodes.find((x) => x.id === id)!;
    if (n.kind === 'binary') { out.set(id, [0, 1]); continue; }
    let [lo, hi] = [n.base, n.base];
    const [l0, h0] = lpRange(dag, n, out);
    lo += l0; hi += h0;
    const [a, b] = mulRange(n.noiseSd, DIST_SUPPORT[distOf(n)]);
    out.set(id, [lo + a, hi + b]);
  }
  return out;
}

/** Range of Σ w·pa for a node, optionally with one arrow's weight replaced. */
function lpRange(dag: Dag, node: DagNode, ranges: Map<string, Range>, override?: { id: string; w: number }): Range {
  const inc = dag.edges.filter((x) => x.to === node.id);
  const ints = interactionsOf(dag, node);
  // All causes binary: enumerate every combination, which is exact even with interactions.
  if (inc.length <= 12 && inc.every((e) => dag.nodes.find((n) => n.id === e.from)!.kind === 'binary')) {
    const w = inc.map((e) => (override && override.id === e.id ? override.w : e.weight));
    const pos = new Map(inc.map((e, k) => [e.from, k]));
    let lo = Infinity, hi = -Infinity;
    for (let m = 0; m < 1 << inc.length; m++) {
      let lp = 0;
      for (let k = 0; k < inc.length; k++) if (m & (1 << k)) lp += w[k];
      for (const t of ints) if (m & (1 << pos.get(t.a)!) && m & (1 << pos.get(t.b)!)) lp += t.weight;
      lo = Math.min(lo, lp); hi = Math.max(hi, lp);
    }
    return [lo, hi];
  }
  let lo = 0, hi = 0;
  for (const e of dag.edges.filter((x) => x.to === node.id)) {
    const w = override && override.id === e.id ? override.w : e.weight;
    const [a, b] = mulRange(w, ranges.get(e.from)!);
    lo += a; hi += b;
  }
  // Interaction terms: the product of two ranges spans its four corners. Treating the terms
  // as independent gives a range that can be wider than the attainable one, never narrower.
  for (const t of interactionsOf(dag, node)) {
    const [a1, b1] = ranges.get(t.a)!, [a2, b2] = ranges.get(t.b)!;
    const corners = [a1 * a2, a1 * b2, b1 * a2, b1 * b2].map((v) => (Number.isNaN(v) ? 0 : v));
    const [a, b] = mulRange(t.weight, [Math.min(...corners), Math.max(...corners)]);
    lo += a; hi += b;
  }
  return [lo, hi];
}

const riskOf = (scale: RiskScale, base: number, [lo, hi]: Range): Range => [rawRisk(scale, base, lo), rawRisk(scale, base, hi)];
const EPS = 1e-9;
const inUnit = ([lo, hi]: Range) => lo >= -EPS && hi <= 1 + EPS;

export interface Validity {
  /** Lowest and highest risk the model can produce. */
  risk: Range;
  ok: boolean;
  /** The range is unlimited, so no RR or RD weights other than 0 can be valid. */
  unbounded: boolean;
}

export function validity(dag: Dag, node: DagNode, ranges = nodeRanges(dag), scale = scaleOf(node)): Validity {
  if (node.kind !== 'binary' || scale === 'OR') return { risk: [0, 1], ok: true, unbounded: false };
  const lp = lpRange(dag, node, ranges);
  const risk = riskOf(scale, node.base, lp);
  const unbounded = scale === 'RR' ? !Number.isFinite(lp[1]) : !Number.isFinite(lp[0]) || !Number.isFinite(lp[1]);
  return { risk, ok: inUnit(risk), unbounded };
}

/** Binary nodes whose RR or RD model gives risks outside [0, 1]. */
export function invalidNodes(dag: Dag): DagNode[] {
  const ranges = nodeRanges(dag);
  return dag.nodes.filter((n) => !validity(dag, n, ranges).ok);
}

/**
 * Switch to OR any RR/RD node whose causes have no limit (no valid weights exist),
 * converting its arrows. Mutates `dag`; returns the labels switched.
 */
export function enforceScales(dag: Dag): string[] {
  const ranges = nodeRanges(dag);
  const switched: string[] = [];
  for (const n of dag.nodes) {
    if (n.kind !== 'binary' || scaleOf(n) === 'OR') continue;
    if (!validity(dag, n, ranges).unbounded) continue;
    const c = convertNode(dag, n, 'OR');
    for (const e of dag.edges) if (c.edges[e.id] !== undefined) e.weight = c.edges[e.id];
    if (n.inter) n.inter = c.inter;
    n.scale = 'OR';
    switched.push(n.label);
  }
  return switched;
}

/** Would this scale have any valid weights, given the causes' ranges? */
export function scaleAvailable(dag: Dag, node: DagNode, scale: RiskScale): boolean {
  if (scale === 'OR') return true;
  return !validity(dag, node, nodeRanges(dag), scale).unbounded;
}

// ---- fixes ----

/** Round toward zero effect at the precision the Inspector shows, so the fix stays valid. */
function roundWeight(w: number, scale: RiskScale): number {
  if (scale === 'RD') return Math.trunc(w * 1000) / 1000;
  const r = Math.exp(w);
  return Math.log(w > 0 ? Math.floor(r * 100) / 100 : Math.ceil(r * 100) / 100);
}

/**
 * The strongest value of one arrow (same direction, others unchanged) that keeps every
 * risk in [0, 1], or null when no nonzero value works.
 */
export function arrowFix(dag: Dag, node: DagNode, edgeId: string, ranges = nodeRanges(dag)): number | null {
  const e = dag.edges.find((x) => x.id === edgeId)!;
  const scale = scaleOf(node);
  const ok = (w: number) => {
    const lp = lpRange(dag, node, ranges, { id: edgeId, w });
    return Number.isFinite(lp[0]) || scale === 'RR' ? inUnit(riskOf(scale, node.base, lp)) : false;
  };
  if (ok(e.weight) || !ok(0)) return null;
  let lo = 0, hi = 1;
  for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (ok(e.weight * m)) lo = m; else hi = m; }
  const w = roundWeight(e.weight * lo, scale);
  return Math.abs(w) > 1e-9 && ok(w) ? w : null;
}

/** The baseline risk closest to the current one that keeps every risk in [0, 1], or null. */
export function baseFix(dag: Dag, node: DagNode, ranges = nodeRanges(dag)): number | null {
  const scale = scaleOf(node);
  const [lo, hi] = lpRange(dag, node, ranges);
  let a: number, b: number;
  if (scale === 'RR') { if (!Number.isFinite(hi)) return null; a = 0.001; b = Math.exp(-hi); }
  else if (scale === 'RD') { if (!Number.isFinite(lo) || !Number.isFinite(hi)) return null; a = Math.max(-lo, 0.001); b = Math.min(1 - hi, 0.999); }
  else return null;
  a = Math.ceil(a * 1000) / 1000; b = Math.floor(b * 1000) / 1000;
  if (a > b) return null;
  return Math.min(Math.max(node.base, a), b);
}

/** Valid baseline risks for this node's arrows, as [lo, hi]. */
export function baseInterval(dag: Dag, node: DagNode, ranges = nodeRanges(dag)): Range {
  const scale = scaleOf(node);
  if (scale === 'OR') return [0.001, 0.999];
  const [lo, hi] = lpRange(dag, node, ranges);
  if (scale === 'RR') return [0.001, Math.min(0.999, Number.isFinite(hi) ? Math.exp(-hi) : 0.999)];
  return [Math.max(0.001, -lo), Math.min(0.999, 1 - hi)];
}

// ---- housekeeping after edits ----

/**
 * Drop interactions whose variables are no longer causes of the node, and measurement
 * links that no longer hold (the measured variable must be the node's only cause and of
 * the same type). Mutates `dag`; returns messages for anything removed.
 */
/**
 * A variable name every export can carry: no quotes or backslashes (DAGitty cannot write a
 * backslash, and they would break Python strings), whitespace as underscores, never empty.
 */
export function cleanLabel(s: string): string {
  return s.replace(/["\\]/g, '').replace(/\s+/g, '_');
}

/** Remove quotes and backslashes from every label (spaces are kept) and make them unique, appending "_" to repeats. */
export function uniqueLabels(dag: Dag): void {
  const seen = new Set<string>();
  for (const n of dag.nodes) {
    let l = (typeof n.label === 'string' ? n.label : '').replace(/["\\]/g, '').trim() || n.id.replace(/["\\\s]/g, '') || 'V';
    while (seen.has(l)) l += '_';
    seen.add(l);
    n.label = l;
  }
}

export function tidyDag(dag: Dag): string[] {
  const msgs: string[] = [];
  uniqueLabels(dag);
  for (const n of dag.nodes) {
    if (n.inter?.length) {
      const keep = interactionsOf(dag, n);
      if (keep.length !== n.inter.length) n.inter = keep;
    }
    if (n.measures) {
      const src = dag.nodes.find((x) => x.id === n.measures);
      const inc = dag.edges.filter((e) => e.to === n.id);
      if (!src || inc.length !== 1 || inc[0].from !== src.id || src.kind !== n.kind) {
        msgs.push(`${n.label} is no longer treated as a measurement${src ? ` of ${src.label}` : ''}: it must have ${src?.label ?? 'that variable'} as its only cause, with the same type.`);
        delete n.measures;
      } else if (n.kind === 'binary' && n.scale !== 'RD') {
        // Se and Sp are read off an additive model: base = 1 − Sp, weight = Se + Sp − 1.
        n.scale = 'RD';
      }
    }
  }
  for (const n of dag.nodes) {
    if (!n.eventOf) continue;
    const c = dag.nodes.find((x) => x.id === n.eventOf);
    if (!c || n.kind !== 'binary' || c.kind !== 'binary' || !dag.edges.some((e) => e.from === n.id && e.to === c.id)) {
      msgs.push(`${n.label} is no longer an earlier occurrence of ${c?.label ?? 'another event'}: both must be binary, with an arrow from ${n.label} to it.`);
      delete n.eventOf;
    }
  }
  for (const n of dag.nodes) {
    if (!n.missingOf) continue;
    const src = dag.nodes.find((x) => x.id === n.missingOf);
    if (!src || n.kind !== 'binary' || dag.edges.some((e) => e.from === n.id)) {
      msgs.push(`${n.label} no longer records whether ${src?.label ?? 'a variable'} is missing: an observation indicator must be binary, with no arrows out of it.`);
      delete n.missingOf;
    }
  }
  return msgs;
}

/** Sensitivity and specificity of a binary measurement node. */
export function seSp(dag: Dag, node: DagNode): { se: number; sp: number } {
  const e = dag.edges.find((x) => x.to === node.id)!;
  return { sp: 1 - node.base, se: node.base + (e?.weight ?? 0) };
}
