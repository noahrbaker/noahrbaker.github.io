/**
 * What the adjustment set does beyond validity:
 *  - the optimal adjustment set O (Henckel, Perković & Maathuis 2022; Rotnitzky & Smucler 2020),
 *    the valid set with the smallest asymptotic variance;
 *  - the meaning of every other coefficient in the outcome regression (the "Table 2 fallacy",
 *    Westreich & Greenland 2013), decided with the generalized adjustment criterion for a set of
 *    exposures (Perković et al. 2018).
 */
import { ancestors, descendants, enumeratePaths, indexGraph, isValidAdjustment, forbiddenNodes, pathLabel, type GraphIndex } from './graph';
import type { Dag } from './types';

/** Nodes on proper causal paths from the set X to y, excluding X (cn(X, y)). */
export function causalNodesOfSet(g: GraphIndex, X: Set<string>, y: string): Set<string> {
  // Reachable from X along directed edges without re-entering X.
  const fromX = new Set<string>();
  const stack: string[] = [];
  for (const x of X) for (const c of g.children.get(x) ?? []) if (!X.has(c) && !fromX.has(c)) { fromX.add(c); stack.push(c); }
  while (stack.length) {
    const v = stack.pop()!;
    for (const c of g.children.get(v) ?? []) if (!X.has(c) && !fromX.has(c)) { fromX.add(c); stack.push(c); }
  }
  // Can reach y without passing through X.
  const toY = new Set<string>([y]);
  const st = [y];
  while (st.length) {
    const v = st.pop()!;
    for (const p of g.parents.get(v) ?? []) if (!X.has(p) && !toY.has(p)) { toY.add(p); st.push(p); }
  }
  return new Set([...fromX].filter((v) => toY.has(v)));
}

/** d-separation of the sets X and Y given Z on the moralized ancestral graph, with some edges removed. */
export function dSeparatedSets(g: GraphIndex, X: Set<string>, Y: Set<string>, Z: Set<string>, drop?: (from: string, to: string) => boolean): boolean {
  const parentsOf = (v: string) => (g.parents.get(v) ?? []).filter((p) => !drop?.(p, v));
  const keep = new Set<string>([...X, ...Y, ...Z]);
  const stack = [...keep];
  while (stack.length) {
    const v = stack.pop()!;
    for (const p of parentsOf(v)) if (!keep.has(p)) { keep.add(p); stack.push(p); }
  }
  const adj = new Map<string, Set<string>>([...keep].map((v) => [v, new Set<string>()]));
  const link = (a: string, b: string) => { adj.get(a)!.add(b); adj.get(b)!.add(a); };
  for (const v of keep) {
    const pa = parentsOf(v);
    for (const p of pa) link(p, v);
    for (let i = 0; i < pa.length; i++) for (let j = i + 1; j < pa.length; j++) link(pa[i], pa[j]);
  }
  const seen = new Set(X);
  const todo = [...X];
  while (todo.length) {
    const v = todo.pop()!;
    if (Y.has(v)) return false;
    for (const w of adj.get(v)!) if (!seen.has(w) && !Z.has(w)) { seen.add(w); todo.push(w); }
  }
  return true;
}

/**
 * Generalized adjustment criterion for the joint effect of the set X on y (Perković et al. 2018):
 * W contains no node of forb(X, y) = De(cn(X, y)) ∪ X, and W d-separates X and y once the first
 * edge of every proper causal path from X to y is removed.
 */
export function isValidAdjustmentForSet(g: GraphIndex, X: Set<string>, y: string, W: Set<string>): { valid: boolean; forbidden: string[] } {
  const cn = causalNodesOfSet(g, X, y);
  const forb = new Set<string>(X);
  for (const v of cn) for (const d of descendants(g, v)) forb.add(d);
  const bad = [...W].filter((w) => forb.has(w));
  if (bad.length) return { valid: false, forbidden: bad };
  const ok = dSeparatedSets(g, X, new Set([y]), W, (from, to) => X.has(from) && cn.has(to));
  return { valid: ok, forbidden: [] };
}

export interface OptimalSet {
  /** The optimal set O(A, Y), or null when it is not defined here. */
  set: string[] | null;
  /** Variables of O that are unmeasured; O is then not available to the analyst. */
  unmeasured: string[];
  reason?: string;
}

/**
 * O(A, Y) = pa(cn(A, Y)) \ forb(A, Y). When any valid adjustment set exists, O is valid and has the
 * smallest asymptotic variance among valid sets, for the nonparametric (AIPW-type) estimator and for
 * OLS in linear models (Henckel, Perković & Maathuis 2022; Rotnitzky & Smucler 2020). Not defined
 * here with selection, or when A does not cause Y.
 */
export function optimalSet(dag: Dag, selectOn: string[] = []): OptimalSet {
  const a = dag.exposure, y = dag.outcome;
  if (!a || !y || a === y) return { set: null, unmeasured: [], reason: 'Choose an exposure and an outcome.' };
  if (selectOn.length) return { set: null, unmeasured: [], reason: 'The optimal set assumes an unselected sample.' };
  const g = indexGraph(dag);
  if (!ancestors(g, y).has(a)) return { set: null, unmeasured: [], reason: 'The exposure has no causal path to the outcome, so the optimal set is not defined.' };
  const cn = causalNodesOfSet(g, new Set([a]), y);
  const forb = forbiddenNodes(g, a, y);
  forb.add(a);
  const O = new Set<string>();
  for (const v of cn) for (const p of g.parents.get(v) ?? []) if (!forb.has(p)) O.add(p);
  const order = dag.nodes.map((n) => n.id);
  const set = [...O].sort((u, v) => order.indexOf(u) - order.indexOf(v));
  if (!isValidAdjustment(g, a, y, new Set(set))) {
    return { set: null, unmeasured: [], reason: 'No valid adjustment set exists in this diagram, so neither does an optimal one.' };
  }
  const unmeasured = set.filter((id) => dag.nodes.find((n) => n.id === id)!.unobserved);
  return { set, unmeasured };
}

export type CoefKind = 'total' | 'direct' | 'zero' | 'none';

export interface CoefMeaning {
  id: string;
  kind: CoefKind;
  /** Adjusted variables the coefficient holds fixed as mediators of this variable's effect. */
  heldFixed: string[];
  text: string;
  /** Open non-causal paths, or forbidden variables, that leave the coefficient without a causal meaning. */
  problems: string[];
}

/**
 * What the coefficient of each adjustment variable z estimates in the regression of Y on A and the
 * adjustment set. W is everything else in the model (A, the other covariates, and selection).
 *   - total:  W is a valid adjustment set for the effect of z on Y.
 *   - direct: the variables of W on causal paths from z (for example A) are held fixed; the rest of
 *             W is a valid adjustment set for the joint effect of z and those variables, so the
 *             coefficient is a controlled direct effect of z through the paths that avoid them.
 *   - zero:   as above, but no causal path avoids them, or z does not affect Y at all.
 *   - none:   no causal interpretation.
 */
export function coefficientMeanings(dag: Dag, adjust: string[], selectOn: string[]): CoefMeaning[] {
  const a = dag.exposure, y = dag.outcome;
  if (!a || !y) return [];
  const g = indexGraph(dag);
  const lab = (id: string) => dag.nodes.find((n) => n.id === id)?.label ?? id;
  const list = (ids: string[]) => ids.map(lab).join(ids.length > 2 ? ', ' : ' and ').replace(/, ([^,]*)$/, ', and $1');
  const yDesc = descendants(g, y);
  return adjust.map((z): CoefMeaning => {
    const W = new Set([a, ...adjust.filter((v) => v !== z), ...selectOn]);
    if (yDesc.has(z)) {
      return { id: z, kind: 'none', heldFixed: [], problems: [], text: `${lab(z)} is affected by ${lab(y)}, so its coefficient mixes the effect of ${lab(y)} on ${lab(z)} with any other association. It has no causal interpretation as an effect on ${lab(y)}.` };
    }
    const anY = ancestors(g, y);
    const deZ = descendants(g, z);
    const held = [...W].filter((w) => w !== z && deZ.has(w) && anY.has(w));
    const X = new Set([z, ...held]);
    const rest = new Set([...W].filter((w) => !X.has(w)));
    const crit = isValidAdjustmentForSet(g, X, y, rest);
    if (crit.valid) {
      // Does any causal path from z reach y without passing through the held variables?
      const reaches = causalNodesOfSet(g, X, y);
      const direct = (g.children.get(z) ?? []).some((c) => c === y || (reaches.has(c)));
      if (!held.length) {
        if (!anY.has(z)) return { id: z, kind: 'zero', heldFixed: [], problems: [], text: `${lab(z)} does not affect ${lab(y)} in this diagram, and the model blocks every other path, so its coefficient estimates zero.` };
        return { id: z, kind: 'total', heldFixed: [], problems: [], text: `The total effect of ${lab(z)} on ${lab(y)}, conditional on the other variables in the model.` };
      }
      if (!direct) return { id: z, kind: 'zero', heldFixed: held, problems: [], text: `Every effect of ${lab(z)} on ${lab(y)} passes through ${list(held)}, which the model holds fixed, so its coefficient estimates zero, not the effect of ${lab(z)}.` };
      return { id: z, kind: 'direct', heldFixed: held, problems: [], text: `A controlled direct effect of ${lab(z)}: its effect through the paths that avoid ${list(held)}, with ${held.length > 1 ? 'those' : 'that variable'} held fixed. It is not the total effect of ${lab(z)}, because the model conditions on ${list(held)}, which lie${held.length > 1 ? '' : 's'} on its causal paths.` };
    }
    // Explain the failure: forbidden variables, or open non-causal paths from z.
    const problems: string[] = [];
    if (crit.forbidden.length) {
      problems.push(`${list(crit.forbidden)} ${crit.forbidden.length > 1 ? 'are descendants' : 'is a descendant'} of a variable on a causal path from ${lab(z)} or from a variable held fixed, so conditioning on ${crit.forbidden.length > 1 ? 'them' : 'it'} distorts the effect.`);
    } else {
      const { paths } = enumeratePaths(dag, z, y, 500);
      const cond = new Set([...rest, ...held]);
      for (const p of paths) {
        if (p.forward.every(Boolean)) continue;
        let open = true;
        for (let i = 1; i < p.nodes.length - 1 && open; i++) {
          const v = p.nodes[i];
          const collider = p.forward[i - 1] && !p.forward[i];
          if (collider) open = [...descendants(g, v)].some((d) => cond.has(d));
          else open = !cond.has(v);
        }
        if (open) problems.push(pathLabel(p, lab));
        if (problems.length >= 4) break;
      }
    }
    const why = crit.forbidden.length ? problems[0] : problems.length
      ? `A non-causal path from ${lab(z)} to ${lab(y)} stays open given the other variables in the model, for example ${problems[0]}.`
      : `The other variables in the model do not block every non-causal path from ${lab(z)} to ${lab(y)}.`;
    return { id: z, kind: 'none', heldFixed: held, problems, text: `No causal interpretation. ${why}` };
  });
}
