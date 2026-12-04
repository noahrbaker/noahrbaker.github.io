/**
 * Graphical analysis of a causal DAG: path enumeration, d-separation and the
 * (generalized) adjustment criterion of Shpitser, VanderWeele & Robins (2010)
 * / Perković et al. (2018) for a single exposure and outcome.
 */
import type { Dag } from './types';

export interface GraphIndex {
  ids: string[];
  parents: Map<string, string[]>;
  children: Map<string, string[]>;
}

export function indexGraph(dag: Dag): GraphIndex {
  const parents = new Map<string, string[]>();
  const children = new Map<string, string[]>();
  for (const n of dag.nodes) {
    parents.set(n.id, []);
    children.set(n.id, []);
  }
  for (const e of dag.edges) {
    parents.get(e.to)?.push(e.from);
    children.get(e.from)?.push(e.to);
  }
  return { ids: dag.nodes.map((n) => n.id), parents, children };
}

function reach(start: string, next: Map<string, string[]>): Set<string> {
  const seen = new Set<string>([start]);
  const stack = [start];
  while (stack.length) {
    const v = stack.pop()!;
    for (const w of next.get(v) ?? []) {
      if (!seen.has(w)) {
        seen.add(w);
        stack.push(w);
      }
    }
  }
  return seen;
}

/** Descendants of `id`, including `id` itself. */
export const descendants = (g: GraphIndex, id: string) => reach(id, g.children);
/** Ancestors of `id`, including `id` itself. */
export const ancestors = (g: GraphIndex, id: string) => reach(id, g.parents);

/** Adding from → to creates a cycle iff `from` is reachable from `to`. */
export function wouldCreateCycle(dag: Dag, from: string, to: string): boolean {
  if (from === to) return true;
  return descendants(indexGraph(dag), to).has(from);
}

export function topoOrder(dag: Dag): string[] {
  const g = indexGraph(dag);
  const indeg = new Map(g.ids.map((id) => [id, g.parents.get(id)!.length]));
  const queue = g.ids.filter((id) => indeg.get(id) === 0);
  const out: string[] = [];
  while (queue.length) {
    const v = queue.shift()!;
    out.push(v);
    for (const c of g.children.get(v)!) {
      indeg.set(c, indeg.get(c)! - 1);
      if (indeg.get(c) === 0) queue.push(c);
    }
  }
  if (out.length !== g.ids.length) throw new Error('Graph contains a cycle');
  return out;
}

export interface DagPath {
  nodes: string[];
  /** forward[i] is true when the edge between nodes[i] and nodes[i+1] points nodes[i] → nodes[i+1]. */
  forward: boolean[];
  edgeIds: string[];
}

/** All simple paths between a and y in the skeleton, with edge orientations. */
export function enumeratePaths(
  dag: Dag,
  a: string,
  y: string,
  max = 5000,
): { paths: DagPath[]; truncated: boolean } {
  const adj = new Map<string, { to: string; forward: boolean; edgeId: string }[]>();
  for (const n of dag.nodes) adj.set(n.id, []);
  for (const e of dag.edges) {
    adj.get(e.from)?.push({ to: e.to, forward: true, edgeId: e.id });
    adj.get(e.to)?.push({ to: e.from, forward: false, edgeId: e.id });
  }
  const paths: DagPath[] = [];
  let truncated = false;
  const nodes = [a];
  const forward: boolean[] = [];
  const edgeIds: string[] = [];
  const onPath = new Set([a]);
  const dfs = (v: string) => {
    if (truncated) return;
    if (v === y) {
      paths.push({ nodes: [...nodes], forward: [...forward], edgeIds: [...edgeIds] });
      if (paths.length >= max) truncated = true;
      return;
    }
    for (const step of adj.get(v) ?? []) {
      if (onPath.has(step.to)) continue;
      onPath.add(step.to);
      nodes.push(step.to);
      forward.push(step.forward);
      edgeIds.push(step.edgeId);
      dfs(step.to);
      onPath.delete(step.to);
      nodes.pop();
      forward.pop();
      edgeIds.pop();
    }
  };
  dfs(a);
  return { paths, truncated };
}

export const isCausalPath = (p: DagPath) => p.forward.every(Boolean);

/** Internal node i is a collider when both adjacent edges point into it. */
export function isColliderAt(p: DagPath, i: number): boolean {
  return p.forward[i - 1] && !p.forward[i];
}

export interface PathStatus {
  open: boolean;
  /** Conditioned non-colliders that block the path. */
  blockedBy: string[];
  /** Colliders not conditioned on (nor any descendant); they block the path. */
  closedColliders: string[];
  /** Colliders opened because they (or a descendant) are conditioned on. */
  openedColliders: { collider: string; via: string }[];
}

export function pathStatus(g: GraphIndex, p: DagPath, cond: Set<string>): PathStatus {
  const blockedBy: string[] = [];
  const closedColliders: string[] = [];
  const openedColliders: { collider: string; via: string }[] = [];
  for (let i = 1; i < p.nodes.length - 1; i++) {
    const v = p.nodes[i];
    if (isColliderAt(p, i)) {
      if (cond.has(v)) {
        openedColliders.push({ collider: v, via: v });
      } else {
        const d = [...descendants(g, v)].find((w) => cond.has(w));
        if (d) openedColliders.push({ collider: v, via: d });
        else closedColliders.push(v);
      }
    } else if (cond.has(v)) {
      blockedBy.push(v);
    }
  }
  return { open: blockedBy.length === 0 && closedColliders.length === 0, blockedBy, closedColliders, openedColliders };
}

/**
 * Nodes on proper causal paths from a to y (excluding a): De(a) ∩ An(y) \ {a}.
 */
export function causalPathNodes(g: GraphIndex, a: string, y: string): Set<string> {
  const anY = ancestors(g, y);
  const out = new Set([...descendants(g, a)].filter((v) => v !== a && anY.has(v)));
  return out;
}

/**
 * Forbidden set of the adjustment criterion: descendants of every node (other
 * than the exposure) that lies on a causal path from exposure to outcome.
 */
export function forbiddenNodes(g: GraphIndex, a: string, y: string): Set<string> {
  const forb = new Set<string>();
  for (const v of causalPathNodes(g, a, y)) for (const d of descendants(g, v)) forb.add(d);
  forb.delete(a);
  return forb;
}

/**
 * d-separation of x and y given z, via the moralized ancestral graph
 * (Lauritzen, Dawid, Larsen & Leimer 1990). Exact and polynomial; it does not
 * depend on enumerating paths, so it is used for every verdict.
 */
export function dSeparated(g: GraphIndex, x: string, y: string, z: Set<string>, dropEdge?: (from: string, to: string) => boolean): boolean {
  const parentsOf = (v: string) => (g.parents.get(v) ?? []).filter((p) => !dropEdge?.(p, v));
  const keep = new Set<string>([x, y, ...z]);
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
  const seen = new Set([x]);
  const todo = [x];
  while (todo.length) {
    const v = todo.pop()!;
    if (v === y) return false;
    for (const w of adj.get(v)!) if (!seen.has(w) && !z.has(w)) { seen.add(w); todo.push(w); }
  }
  return true;
}

/**
 * Generalized adjustment criterion (Shpitser et al. 2010; Perković et al. 2018), in its
 * constructive back-door form: cond avoids forb(a, y) and d-separates a and y in the proper
 * back-door graph (the graph without the first edge of every causal path from a to y).
 */
export function isValidAdjustment(g: GraphIndex, a: string, y: string, cond: Set<string>, forb?: Set<string>): boolean {
  const f = forb ?? forbiddenNodes(g, a, y);
  for (const v of cond) if (f.has(v)) return false;
  const onCausal = causalPathNodes(g, a, y);
  return dSeparated(g, a, y, cond, (from, to) => from === a && onCausal.has(to));
}

export interface AnnotatedPath extends DagPath {
  causal: boolean;
  status: PathStatus;
}

export interface Problem {
  kind: 'open-backdoor' | 'collider-opened' | 'mediator' | 'descendant' | 'selection';
  nodes: string[];
  message: string;
  /** Paths this problem applies to, as display text. */
  paths?: string[];
  cite: string[];
}

export interface Analysis {
  ready: boolean;
  paths: AnnotatedPath[];
  truncated: boolean;
  forbidden: Set<string>;
  valid: boolean;
  problems: Problem[];
  minimalSets: string[][];
  minimalSetsTruncated: boolean;
  hasCausalPath: boolean;
  /** Exact: exposure and outcome are d-connected given the conditioning set. */
  dConnected: boolean;
  /**
   * Present when the sample is restricted on selection nodes.
   * outcomeIndependent: Y ⫫ S | A ∪ Z for every selection node (Bareinboim, Tian & Pearl 2014),
   * so conditional effects given Z are the same in the sample and in the source population.
   * preExposure: no selection node is a descendant of A, so the selected population is well defined.
   */
  selection: { outcomeIndependent: boolean; preExposure: boolean; oddsRatioPreserved: boolean } | null;
}

export function analyze(dag: Dag, adjust: string[], selectOn: string[]): Analysis {
  const empty: Analysis = {
    ready: false, paths: [], truncated: false, forbidden: new Set(), valid: false,
    problems: [], minimalSets: [], minimalSetsTruncated: false, hasCausalPath: false, dConnected: false, selection: null,
  };
  const a = dag.exposure;
  const y = dag.outcome;
  if (!a || !y || a === y) return empty;
  const label = (id: string) => dag.nodes.find((n) => n.id === id)?.label ?? id;
  const g = indexGraph(dag);
  const { paths, truncated } = enumeratePaths(dag, a, y);
  const forb = forbiddenNodes(g, a, y);
  const cond = new Set([...adjust, ...selectOn]);
  const annotated = paths.map((p) => ({ ...p, causal: isCausalPath(p), status: pathStatus(g, p, cond) }));

  const problems: Problem[] = [];
  const causalNodes = causalPathNodes(g, a, y);
  const yDesc = descendants(g, y);
  for (const v of cond) {
    if (!forb.has(v)) continue;
    const isSel = selectOn.includes(v);
    if (causalNodes.has(v)) {
      problems.push({
        kind: 'mediator', nodes: [v],
        message: `${label(v)} lies on a causal path from ${label(a)} to ${label(y)}; ${isSel ? 'selecting' : 'adjusting'} on it blocks part of the total effect (overadjustment).`,
        cite: ['schisterman2009', 'hernan2020'],
      });
    } else if (yDesc.has(v)) {
      problems.push({
        kind: isSel ? 'selection' : 'descendant', nodes: [v],
        message: `${label(v)} is a descendant of the outcome ${label(y)}; conditioning on it generally biases the effect estimate.`,
        cite: isSel ? ['hernan2004'] : ['cinelli2022', 'hernan2020'],
      });
    } else {
      problems.push({
        kind: isSel ? 'selection' : 'descendant', nodes: [v],
        message: `${label(v)} is a descendant of a node on a causal path; conditioning on it violates the adjustment criterion.`,
        cite: ['shpitser2010', 'perkovic2018'],
      });
    }
  }
  // One problem per mechanism, listing every path it affects (rather than repeating the citation per path).
  const backdoor: string[][] = [];
  const backdoorTxt: string[] = [];
  const byCollider = new Map<string, { nodes: Set<string>; paths: string[] }>();
  for (const p of annotated) {
    if (p.causal || !p.status.open) continue;
    const txt = pathLabel(p, label);
    if (p.status.openedColliders.length) {
      const c = p.status.openedColliders
        .map((o) => (o.collider === o.via ? label(o.collider) : `${label(o.collider)} (via its descendant ${label(o.via)})`))
        .join(' and ');
      const g0 = byCollider.get(c) ?? { nodes: new Set<string>(), paths: [] };
      p.nodes.forEach((v) => g0.nodes.add(v));
      g0.paths.push(txt);
      byCollider.set(c, g0);
    } else {
      backdoor.push(p.nodes);
      backdoorTxt.push(txt);
    }
  }
  for (const [c, g0] of byCollider) {
    const k = g0.paths.length;
    problems.push({
      kind: 'collider-opened', nodes: [...g0.nodes], paths: g0.paths,
      message: k === 1
        ? `Conditioning on the collider ${c} opens a non-causal path.`
        : `Conditioning on the collider ${c} opens ${k} non-causal paths.`,
      cite: ['greenland2003', 'hernan2004', 'cole2010'],
    });
  }
  if (backdoorTxt.length) {
    const k = backdoorTxt.length;
    problems.push({
      kind: 'open-backdoor', nodes: [...new Set(backdoor.flat())], paths: backdoorTxt,
      message: k === 1
        ? 'A non-causal path is open (unblocked confounding).'
        : `${k} non-causal paths are open (unblocked confounding).`,
      cite: ['greenland1999dag', 'pearl2009'],
    });
  }

  // Minimal sufficient adjustment sets among observed, permitted covariates.
  const sel = new Set(selectOn);
  const candidates = dag.nodes
    .filter((n) => n.id !== a && n.id !== y && !n.unobserved && !forb.has(n.id) && !sel.has(n.id))
    .map((n) => n.id);
  const maxSize = candidates.length <= 16 ? candidates.length : 4;
  const minimalSets: string[][] = [];
  const isSuperset = (s: string[]) => minimalSets.some((m) => m.every((x) => s.includes(x)));
  const combos = function* (k: number, start = 0, acc: string[] = []): Generator<string[]> {
    if (acc.length === k) { yield acc; return; }
    for (let i = start; i < candidates.length; i++) yield* combos(k, i + 1, [...acc, candidates[i]]);
  };
  let stoppedEarly = false;
  for (let k = 0; k <= maxSize; k++) {
    if (minimalSets.length > 50) { stoppedEarly = k <= maxSize; break; }
    for (const s of combos(k)) {
      if (isSuperset(s)) continue;
      if (isValidAdjustment(g, a, y, new Set([...s, ...selectOn]), forb)) minimalSets.push(s);
    }
  }

  return {
    ready: true,
    paths: annotated,
    truncated,
    forbidden: forb,
    valid: isValidAdjustment(g, a, y, cond, forb),
    problems,
    minimalSets,
    minimalSetsTruncated: maxSize < candidates.length || stoppedEarly,
    hasCausalPath: ancestors(g, y).has(a),
    dConnected: !dSeparated(g, a, y, cond),
    selection: selectOn.length
      ? {
          outcomeIndependent: selectOn.every((sv) => dSeparated(g, y, sv, new Set([a, ...adjust]))),
          preExposure: selectOn.every((sv) => !descendants(g, a).has(sv)),
          // Outcome-dependent sampling: if every selection node is independent of A given Y and
          // the adjustment set, the conditional odds ratio is the same in the sample (Didelez,
          // Kreiner & Keiding 2010).
          oddsRatioPreserved: selectOn.every((sv) => dSeparated(g, a, sv, new Set([y, ...adjust]))) && isValidAdjustment(g, a, y, new Set(adjust), forb),
        }
      : null,
  };
}

export function pathLabel(p: DagPath, label: (id: string) => string): string {
  let s = label(p.nodes[0]);
  for (let i = 0; i < p.forward.length; i++) s += (p.forward[i] ? ' → ' : ' ← ') + label(p.nodes[i + 1]);
  return s;
}
