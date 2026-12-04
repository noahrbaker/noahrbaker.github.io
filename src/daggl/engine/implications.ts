/**
 * Testable implications of a diagram: conditional independencies among measured variables
 * (the local Markov property; Pearl 2009, ch. 1; Textor et al. 2016). For every pair of
 * non-adjacent measured variables u, v with v not an ancestor of u, u ⫫ v | pa(v). When pa(v)
 * contains an unmeasured variable, a small measured separating set is searched for instead
 * (every set up to size 3, then the measured ancestors of the pair, pruned); if none exists, the
 * pair implies no testable independence.
 *
 * Each implication is tested by regressing the later variable on the earlier one and the
 * conditioning set (logistic for binary, linear otherwise) and taking the Wald test of the
 * earlier variable's coefficient. When the conditioning set is binary it enters as one indicator
 * per stratum, so the null model is exact; otherwise as main effects, which can reject a true
 * independence if the relation with the conditioning set is not linear or logistic. Either way
 * the test looks only at the linear or logistic part of the dependence on x.
 */
import { ancestors, dSeparated, indexGraph, topoOrder } from './graph';
import { logistic, ols } from './stats';
import type { Dag } from './types';

export interface Implication { x: string; y: string; given: string[] }

export function impliedIndependencies(dag: Dag, maxSearch = 3): { list: Implication[]; untestable: [string, string][] } {
  const g = indexGraph(dag);
  const order = topoOrder(dag);
  const pos = new Map(order.map((id, k) => [id, k]));
  const observed = dag.nodes.filter((n) => !n.unobserved).map((n) => n.id).sort((a, b) => pos.get(a)! - pos.get(b)!);
  const adj = new Set(dag.edges.flatMap((e) => [`${e.from}|${e.to}`, `${e.to}|${e.from}`]));
  const list: Implication[] = [], untestable: [string, string][] = [];
  for (let i = 0; i < observed.length; i++) for (let j = i + 1; j < observed.length; j++) {
    const u = observed[i], v = observed[j]; // u is not a descendant of v
    if (adj.has(`${u}|${v}`)) continue;
    const pa = (g.parents.get(v) ?? []).filter((p) => p !== u);
    let given: string[] | null = null;
    if (pa.every((p) => !dag.nodes.find((n) => n.id === p)!.unobserved)) given = pa;
    else {
      // Smallest set of measured ancestors of u or v that separates them.
      const anc = new Set([...ancestors(g, u), ...ancestors(g, v)]);
      const cand = observed.filter((w) => w !== u && w !== v && anc.has(w));
      const search = (k: number, start: number, acc: string[]): string[] | null => {
        if (acc.length === k) return dSeparated(g, u, v, new Set(acc)) ? [...acc] : null;
        for (let s = start; s < cand.length; s++) { const r = search(k, s + 1, [...acc, cand[s]]); if (r) return r; }
        return null;
      };
      for (let k = 0; k <= Math.min(maxSearch, cand.length) && !given; k++) given = search(k, 0, []);
      // If any measured set separates u and v, the measured ancestors of {u, v} do. Start there and
      // drop variables while the separation holds.
      if (!given && cand.length > maxSearch && dSeparated(g, u, v, new Set(cand))) {
        let keep: string[] = [...cand];
        for (const w of cand) { const trial = keep.filter((x) => x !== w); if (dSeparated(g, u, v, new Set(trial))) keep = trial; }
        given = keep;
      }
    }
    if (given && dSeparated(g, u, v, new Set(given))) list.push({ x: u, y: v, given: given.sort((a, b) => pos.get(a)! - pos.get(b)!) });
    else untestable.push([u, v]);
  }
  return { list, untestable };
}

/** Standard normal CDF (Abramowitz & Stegun 7.1.26, error below 1.5e-7). */
export function normCdf(z: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

export interface ImplicationTest extends Implication {
  estimate: number;
  z: number;
  p: number;
  method: 'logistic' | 'linear';
  ok: boolean;
}

export function testImplication(data: Map<string, Float64Array>, imp: Implication): ImplicationTest {
  const yv = data.get(imp.y)!, xv = data.get(imp.x)!;
  const n = yv.length;
  const binary = yv.every((v) => v === 0 || v === 1);
  const Z = imp.given.map((z) => data.get(z)!);
  // Binary conditioning set: one indicator per stratum, so the null model is exactly right.
  const saturated = Z.length > 0 && Z.length <= 6 && Z.every((c) => c.every((v) => v === 0 || v === 1));
  let X: Float64Array[];
  if (saturated) {
    const key = Float64Array.from({ length: n }, (_, i) => Z.reduce((k, c, j) => k + (c[i] << j), 0));
    const levels = [...new Set(key)];
    X = [xv, ...levels.map((l) => Float64Array.from(key, (k) => (k === l ? 1 : 0)))];
  } else X = [new Float64Array(n).fill(1), xv, ...Z];
  const ix = saturated ? 0 : 1;
  const fit = binary ? logistic(X, yv) : ols(X, yv);
  const method = binary ? 'logistic' : 'linear';
  if (!fit.ok || !Number.isFinite(fit.se[ix]) || fit.se[ix] === 0) return { ...imp, estimate: NaN, z: NaN, p: NaN, method, ok: false };
  const z = fit.coef[ix] / fit.se[ix];
  return { ...imp, estimate: fit.coef[ix], z, p: 2 * (1 - normCdf(Math.abs(z))), method, ok: true };
}

/** Parse a CSV with a header row of variable names; returns numeric columns. */
export function parseCsv(text: string): { columns: Map<string, Float64Array>; rows: number; bad: string[] } {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length);
  const split = (l: string) => l.split(',').map((c) => c.trim().replace(/^"(.*)"$/, '$1'));
  const head = split(lines[0] ?? '');
  const body = lines.slice(1).map(split);
  const columns = new Map<string, Float64Array>();
  const bad: string[] = [];
  head.forEach((h, k) => {
    const v = Float64Array.from(body, (r) => (r[k] === '' || r[k] === undefined ? NaN : Number(r[k])));
    if (v.some((x) => !Number.isFinite(x))) bad.push(h);
    columns.set(h, v);
  });
  return { columns, rows: body.length, bad };
}
