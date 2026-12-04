/**
 * Linear Gaussian SEMs: population OLS coefficients from the covariance matrix.
 * Checks coefficientMeanings (Table 2) and optimalSet (smallest asymptotic variance among valid sets).
 */
import { coefficientMeanings, optimalSet } from '../../src/daggl/engine/covariates';
import { analyze, descendants, indexGraph } from '../../src/daggl/engine/graph';
import type { Dag, DagNode } from '../../src/daggl/engine/types';
import { rng } from './gen';

const r = rng(+(process.argv[2] ?? 1));
function inv(M: number[][]): number[][] {
  const n = M.length, A = M.map((row, i) => [...row, ...row.map((_, j) => (i === j ? 1 : 0))]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let i = c + 1; i < n; i++) if (Math.abs(A[i][c]) > Math.abs(A[p][c])) p = i;
    [A[c], A[p]] = [A[p], A[c]];
    const d = A[c][c]; for (let k = 0; k < 2 * n; k++) A[c][k] /= d;
    for (let i = 0; i < n; i++) if (i !== c) { const f = A[i][c]; for (let k = 0; k < 2 * n; k++) A[i][k] -= f * A[c][k]; }
  }
  return A.map((row) => row.slice(n));
}
const mm = (A: number[][], B: number[][]) => A.map((row) => B[0].map((_, j) => row.reduce((s, v, k) => s + v * B[k][j], 0)));
const tr = (A: number[][]) => A[0].map((_, j) => A.map((row) => row[j]));

let checks = 0, fails = 0, optChecks = 0, optFails = 0; const ex: string[] = [];
for (let it = 0; it < 1500; it++) {
  const nU = Math.floor(r() * 2), nL = 2 + Math.floor(r() * 4);
  const ids = [...Array.from({ length: nU }, (_, i) => `U${i}`), ...Array.from({ length: nL }, (_, i) => `L${i}`), 'A', ...(r() < 0.5 ? ['M'] : []), 'Y', ...(r() < 0.3 ? ['D'] : [])];
  const nodes: DagNode[] = ids.map((id) => ({ id, label: id, x: 0, y: 0, kind: 'continuous', base: 0, noiseSd: 0.5 + r(), unobserved: id.startsWith('U') }));
  const edges: Dag['edges'] = [];
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) if (r() < (ids[i] === 'A' && ids[j] === 'Y' ? 0.8 : 0.4)) edges.push({ id: `${ids[i]}>${ids[j]}`, from: ids[i], to: ids[j], weight: (r() - 0.5) * 2 });
  const dag: Dag = { nodes, edges, exposure: 'A', outcome: 'Y' };
  const n = ids.length, ix = new Map(ids.map((id, k) => [id, k]));
  const B = ids.map(() => ids.map(() => 0));
  for (const e of edges) B[ix.get(e.to)!][ix.get(e.from)!] = e.weight;
  const IB = inv(ids.map((_, i) => ids.map((_, j) => (i === j ? 1 : 0) - B[i][j])));
  const Om = ids.map((_, i) => ids.map((_, j) => (i === j ? nodes[i].noiseSd ** 2 : 0)));
  const S = mm(mm(IB, Om), tr(IB));
  const ols = (X: string[], y: string) => { const xi = X.map((x) => ix.get(x)!); const Sxx = xi.map((a) => xi.map((b) => S[a][b])); const Sxy = xi.map((a) => [S[a][ix.get(y)!]]); return { b: mm(inv(Sxx), Sxy).map((v) => v[0]), resid: S[ix.get(y)!][ix.get(y)!] - xi.reduce((s, a, k) => s + Sxy[k][0] * mm(inv(Sxx), Sxy)[k][0], 0) }; };
  // Sum of path products from z to y, avoiding nodes in `avoid`.
  const paths = (z: string, y: string, avoid: Set<string>): number => {
    if (z === y) return 1;
    return edges.filter((e) => e.from === z && !avoid.has(e.to)).reduce((s, e) => s + e.weight * paths(e.to, y, avoid), 0);
  };
  // ---- Table 2 ----
  const measured = ids.filter((x) => !x.startsWith('U') && x !== 'A' && x !== 'Y');
  const adjust = measured.filter(() => r() < 0.5);
  const fit = ols(['A', ...adjust], 'Y');
  for (const m of coefficientMeanings(dag, adjust, [])) {
    const coef = fit.b[1 + adjust.indexOf(m.id)];
    let expect: number | null = null;
    if (m.kind === 'total') expect = paths(m.id, 'Y', new Set());
    if (m.kind === 'direct') expect = paths(m.id, 'Y', new Set(m.heldFixed));
    if (m.kind === 'zero') expect = 0;
    if (expect === null) continue;
    checks++;
    if (Math.abs(coef - expect) > 1e-8) { fails++; if (ex.length < 4) ex.push(`${m.kind} ${m.id} coef ${coef} expected ${expect} | ${edges.map((e) => e.id).join(' ')} | adjust ${adjust}`); }
  }
  // ---- Optimal set ----
  const o = optimalSet(dag);
  if (o.set) {
    const g = indexGraph(dag), deA = descendants(g, 'A');
    const cand = ids.filter((x) => x !== 'A' && x !== 'Y' && !deA.has(x));
    const varOf = (W: string[]) => { const f = ols(['A', ...W], 'Y'); const fa = W.length ? ols(W, 'A') : { resid: S[ix.get('A')!][ix.get('A')!] }; return f.resid / fa.resid; };
    const vo = varOf(o.set);
    const truth = paths('A', 'Y', new Set());
    optChecks++;
    if (Math.abs(ols(['A', ...o.set], 'Y').b[0] - truth) > 1e-8) { optFails++; ex.push(`optimal set not unbiased ${o.set}`); }
    for (let mask = 0; mask < 1 << cand.length; mask++) {
      const W = cand.filter((_, k) => mask & (1 << k));
      if (!analyze(dag, W, []).valid) continue;
      optChecks++;
      if (Math.abs(ols(['A', ...W], 'Y').b[0] - truth) > 1e-8) { optFails++; if (ex.length < 6) ex.push(`valid set biased ${W}`); }
      if (varOf(W) < vo * (1 - 1e-9)) { optFails++; if (ex.length < 6) ex.push(`set ${W} has variance ${varOf(W)} < optimal ${o.set} ${vo} | ${edges.map((e) => e.id).join(' ')}`); }
    }
  }
}
console.log({ table2: { checks, fails }, optimal: { optChecks, optFails } }); ex.forEach((e) => console.log(e));
