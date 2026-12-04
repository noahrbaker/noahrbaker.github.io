/**
 * Identification without a sufficient adjustment set.
 *
 * Instrumental variable Z (binary). Conditions (Hernán & Robins 2006; Angrist, Imbens & Rubin
 * 1996): Z causes A (a directed path Z → … → A); Z and A share no open path other than through Z's
 * effect on A (Z ⫫ A once the arrows out of Z are removed), so Z is as good as randomized for A;
 * Z is d-separated from Y once the arrows out of A are removed (no common cause of Z and Y, and no
 * effect of Z on Y except through A); and there are no defiers (monotonicity). The Wald estimand
 * {E[Y|Z=1] − E[Y|Z=0]} / {E[A|Z=1] − E[A|Z=0]} then equals the average effect among compliers
 * (LATE). Pearl's graphical definition (2009, def. 7.4.1) needs only association with A, which is
 * enough in linear models but not for the LATE reading.
 * DAGgl computes the true LATE, the share of compliers and defiers, and the ATE exactly from four
 * coupled counterfactual worlds.
 *
 * Front-door (Pearl 2009, sec. 3.3.2) through a binary M: M intercepts every directed path from A
 * to Y, there is no open back-door path from A to M, and A blocks every back-door path from M to Y.
 * Then E[Y(a)] = Σ_m P(m | a) Σ_a' E[Y | m, a'] P(a').
 */
import { ancestors, descendants, dSeparated, enumeratePaths, indexGraph, topoOrder } from './graph';
import { exactEligible, walk } from './exact';
import { coupledWalk, mediationExact } from './mediation';
import type { Dag } from './types';

export interface Condition { ok: boolean; text: string }

export interface IVResult {
  conditions: Condition[];
  valid: boolean;
  /** Large-sample Wald estimand (RD or MD scale), the true LATE and ATE, shares of compliers and defiers. */
  wald: number; late: number; ate: number; compliers: number; defiers: number;
}

export function instrumentAnalysis(dag: Dag, z: string): IVResult | { reason: string } {
  const a = dag.exposure!, y = dag.outcome!;
  if (dag.nodes.find((n) => n.id === z)?.kind !== 'binary') return { reason: 'The instrument must be binary.' };
  if (!exactEligible(dag)) return { reason: 'The instrument analysis needs every variable to be binary (the outcome may be continuous).' };
  const g = indexGraph(dag);
  const lab = (id: string) => dag.nodes.find((n) => n.id === id)?.label ?? id;
  const notAffected = !descendants(g, a).has(z);
  const causesA = descendants(g, z).has(a);
  const unconfounded = dSeparated(g, z, a, new Set(), (from) => from === z);
  const exclusion = dSeparated(g, z, y, new Set(), (from) => from === a);
  const conditions: Condition[] = [
    { ok: causesA, text: causesA ? `${lab(z)} affects ${lab(a)}.` : `${lab(z)} does not affect ${lab(a)}, so no one's exposure follows it.` },
    { ok: unconfounded, text: unconfounded ? `${lab(z)} and ${lab(a)} share no cause.` : `${lab(z)} and ${lab(a)} are also connected by a path that does not start with an effect of ${lab(z)}, so ${lab(z)} is not as good as randomized.` },
    { ok: exclusion, text: exclusion ? `${lab(z)} affects ${lab(y)} only through ${lab(a)}, and shares no cause with ${lab(y)}.` : `${lab(z)} is connected to ${lab(y)} by a path that does not go through ${lab(a)}: ${openPathText(dag, z, y, a)}.` },
    { ok: notAffected, text: `${lab(z)} is not affected by ${lab(a)}.` },
  ];
  const pos = new Map(topoOrder(dag).map((id, k) => [id, k]));
  // Wald estimand from the observed distribution.
  const s = { p: [0, 0], a: [0, 0], y: [0, 0] };
  walk(dag, new Map(), {
    leaf: (v, p, yv) => { const zv = v[pos.get(z)!]; s.p[zv] += p; s.a[zv] += p * v[pos.get(a)!]; s.y[zv] += p * yv; },
  });
  const wald = (s.y[1] / s.p[1] - s.y[0] / s.p[0]) / (s.a[1] / s.p[1] - s.a[0] / s.p[0]);
  // Worlds: 0 = do(Z=1), 1 = do(Z=0), 2 = do(A=1), 3 = do(A=0).
  const ak = pos.get(a)!, yk = pos.get(y)!;
  let pc = 0, pd = 0, lateNum = 0, y1 = 0, y0 = 0;
  coupledWalk(dag, [new Map([[z, 1]]), new Map([[z, 0]]), new Map([[a, 1]]), new Map([[a, 0]])], (w, p) => {
    const effect = w[2][yk] - w[3][yk];
    y1 += p * w[2][yk]; y0 += p * w[3][yk];
    if (w[0][ak] === 1 && w[1][ak] === 0) { pc += p; lateNum += p * effect; }
    if (w[0][ak] === 0 && w[1][ak] === 1) pd += p;
  });
  conditions.push({ ok: pd < 1e-12, text: pd < 1e-12 ? `No one does the opposite of what ${lab(z)} encourages (no defiers).` : `${(100 * pd).toFixed(1)}% of people are defiers, so the Wald ratio is not the effect in compliers.` });
  return { conditions, valid: conditions.every((c) => c.ok), wald, late: pc > 0 ? lateNum / pc : NaN, ate: y1 - y0, compliers: pc, defiers: pd };
}

function openPathText(dag: Dag, from: string, to: string, a: string): string {
  const lab = (id: string) => dag.nodes.find((n) => n.id === id)?.label ?? id;
  for (const p of enumeratePaths(dag, from, to, 200).paths) {
    // Skip paths that use an arrow out of A, and paths blocked by a collider.
    const outOfA = p.forward.some((f, i) => (f ? p.nodes[i] === a : p.nodes[i + 1] === a));
    const collider = p.forward.some((f, i) => i > 0 && p.forward[i - 1] && !f);
    if (!outOfA && !collider) return p.nodes.map(lab).reduce((s, v, i) => (i === 0 ? v : `${s}${p.forward[i - 1] ? ' → ' : ' ← '}${v}`), '');
  }
  return 'see the diagram';
}

export interface FrontDoorResult {
  conditions: Condition[];
  valid: boolean;
  /** Front-door estimand of E[Y(1)], E[Y(0)], and the truth. */
  est: { y1: number; y0: number } | null;
  truth: { y1: number; y0: number };
}

export function frontDoorAnalysis(dag: Dag, m: string): FrontDoorResult | { reason: string } {
  const a = dag.exposure!, y = dag.outcome!;
  if (dag.nodes.find((n) => n.id === m)?.kind !== 'binary') return { reason: 'The front-door variable must be binary.' };
  if (!exactEligible(dag)) return { reason: 'The front-door analysis needs every variable to be binary (the outcome may be continuous).' };
  const g = indexGraph(dag);
  const lab = (id: string) => dag.nodes.find((n) => n.id === id)?.label ?? id;
  // (i) every directed path A → Y passes through M: no directed path once M is removed.
  const anY = ancestors(g, y);
  const reachNoM = (() => {
    const seen = new Set([a]); const st = [a];
    while (st.length) { const v = st.pop()!; for (const c of g.children.get(v) ?? []) if (c !== m && !seen.has(c)) { seen.add(c); st.push(c); } }
    return seen.has(y);
  })();
  const c1 = anY.has(m) && descendants(g, a).has(m) && !reachNoM;
  // (ii) no open back-door path A ← … → M: A ⫫ M with arrows out of A removed.
  const c2 = dSeparated(g, a, m, new Set(), (from) => from === a);
  // (iii) A blocks every back-door path from M to Y: M ⫫ Y | A with arrows out of M removed.
  const c3 = dSeparated(g, m, y, new Set([a]), (from) => from === m);
  const conditions: Condition[] = [
    { ok: c1, text: `Every causal path from ${lab(a)} to ${lab(y)} passes through ${lab(m)}.` },
    { ok: c2, text: `No back-door path from ${lab(a)} to ${lab(m)} is open.` },
    { ok: c3, text: `${lab(a)} blocks every back-door path from ${lab(m)} to ${lab(y)}.` },
  ];
  const pos = new Map(topoOrder(dag).map((id, k) => [id, k]));
  const cell = [[{ p: 0, py: 0 }, { p: 0, py: 0 }], [{ p: 0, py: 0 }, { p: 0, py: 0 }]]; // [a][m]
  walk(dag, new Map(), { leaf: (v, p, yv) => { const c = cell[v[pos.get(a)!]][v[pos.get(m)!]]; c.p += p; c.py += p * yv; } });
  const pa = [cell[0][0].p + cell[0][1].p, cell[1][0].p + cell[1][1].p];
  let est: FrontDoorResult['est'] = null;
  if ([0, 1].every((av) => [0, 1].every((mv) => cell[av][mv].p > 1e-15))) {
    const ey = (mv: number) => [0, 1].reduce((s, a2) => s + (cell[a2][mv].py / cell[a2][mv].p) * pa[a2], 0);
    const ya = (av: number) => [0, 1].reduce((s, mv) => s + (cell[av][mv].p / pa[av]) * ey(mv), 0);
    est = { y1: ya(1), y0: ya(0) };
  }
  const mean1 = (av: number) => { let s = 0; walk(dag, new Map([[a, av]]), { leaf: (_v, p, yv) => { s += p * yv; } }); return s; };
  return { conditions, valid: conditions.every((c) => c.ok), est, truth: { y1: mean1(1), y0: mean1(0) } };
}

/**
 * Every measured binary variable that meets the graphical conditions for an instrument or a
 * front-door variable, with its exact analysis. Empty when the model is too large to enumerate.
 */
export function identificationScan(dag: Dag): { iv: (IVResult & { z: string })[]; fd: (FrontDoorResult & { m: string })[] } {
  const out = { iv: [] as (IVResult & { z: string })[], fd: [] as (FrontDoorResult & { m: string })[] };
  const a = dag.exposure, y = dag.outcome;
  if (!a || !y || !mediationExact(dag)) return out;
  const g = indexGraph(dag);
  const descA = descendants(g, a);
  for (const n of dag.nodes) {
    if (n.id === a || n.id === y || n.unobserved || n.kind !== 'binary' || n.missingOf) continue;
    if (!descA.has(n.id) && descendants(g, n.id).has(a) && dSeparated(g, n.id, y, new Set(), (from) => from === a)) {
      const r = instrumentAnalysis(dag, n.id);
      if (!('reason' in r)) out.iv.push({ ...r, z: n.id });
    }
    if (descA.has(n.id)) {
      const r = frontDoorAnalysis(dag, n.id);
      if (!('reason' in r) && r.valid) out.fd.push({ ...r, m: n.id });
    }
  }
  return out;
}
