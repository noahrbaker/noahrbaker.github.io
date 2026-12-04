import type { Dag, DagNode, RiskScale } from '../../src/daggl/engine/types';
import { invalidNodes, tidyDag } from '../../src/daggl/engine/scales';

export function rng(seed: number) {
  let st = (seed * 2654435761) >>> 0;
  return () => { st = (st + 0x6d2b79f5) >>> 0; let t = st; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export interface GenOpts { scales?: boolean; inter?: boolean; contY?: boolean; contL?: boolean; mediator?: boolean; select?: boolean; missing?: boolean; measures?: boolean }

/** A random DAG in causal order: U*, L*, A, (M), Y, (S), (R). Returns null if risks leave [0, 1]. */
export function randomDag(r: () => number, o: GenOpts = {}): Dag | null {
  const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  const nodes: DagNode[] = [];
  const add = (id: string, x: Partial<DagNode> = {}) => {
    const n: DagNode = { id, label: id, x: 0, y: 0, kind: 'binary', base: 0.15 + 0.6 * r(), noiseSd: 1, unobserved: false, ...x };
    if (n.kind === 'binary' && o.scales && !n.measures) n.scale = pick<RiskScale>(['OR', 'OR', 'RR', 'RD']);
    if (n.kind === 'continuous') { n.base = (r() - 0.5) * 2; n.noiseSd = 0.5 + r(); n.dist = pick(['normal', 'uniform', 'skewed', 'heavy']); }
    nodes.push(n); return n;
  };
  const nU = Math.floor(r() * 3), nL = 2 + Math.floor(r() * 3);
  for (let i = 0; i < nU; i++) add(`U${i}`, { unobserved: true });
  for (let i = 0; i < nL; i++) add(`L${i}`, o.contL && r() < 0.3 ? { kind: 'continuous' } : {});
  add('A');
  if (o.mediator) add('M');
  add('Y', o.contY && r() < 0.4 ? { kind: 'continuous' } : {});
  const order = nodes.map((n) => n.id);
  const edges: Dag['edges'] = [];
  const w = (to: DagNode) => {
    if (to.kind === 'continuous') return (r() - 0.5) * 2;
    const s = to.scale ?? 'OR';
    return s === 'OR' ? (r() - 0.5) * 3 : s === 'RR' ? (r() - 0.5) * 1.2 : (r() - 0.5) * 0.3;
  };
  for (let i = 0; i < order.length; i++) for (let j = i + 1; j < order.length; j++) {
    const t = nodes[j];
    const p = order[i] === 'A' && t.id === 'Y' ? 0.8 : order[i] === 'A' && t.id === 'M' ? 0.9 : order[i] === 'M' && t.id === 'Y' ? 0.9 : 0.4;
    if (r() < p) edges.push({ id: `${order[i]}>${t.id}`, from: order[i], to: t.id, weight: w(t) });
  }
  if (o.select && r() < 0.8) {
    const s = add('S', { base: 0.3 + 0.5 * r(), scale: 'OR' });
    for (const f of order) if (r() < 0.3) edges.push({ id: `${f}>S`, from: f, to: 'S', weight: (r() - 0.5) * 3 });
    void s;
  }
  if (o.missing && r() < 0.8) {
    const target = pick(['A', 'Y', ...order.filter((x) => x.startsWith('L'))]);
    add(`R_${target}`, { missingOf: target, base: 0.5 + 0.4 * r(), scale: 'OR' });
    for (const f of order) if (r() < 0.3) edges.push({ id: `${f}>R`, from: f, to: `R_${target}`, weight: (r() - 0.5) * 3 });
  }
  if (o.measures && r() < 0.5) {
    const src = pick(order.filter((x) => x.startsWith('L') && nodes.find((n) => n.id === x)!.kind === 'binary'));
    if (src) {
      const se = 0.6 + 0.35 * r(), sp = 0.6 + 0.35 * r();
      add(`${src}s`, { measures: src, base: 1 - sp, scale: 'RD' });
      edges.push({ id: `${src}>${src}s`, from: src, to: `${src}s`, weight: se + sp - 1 });
      nodes.find((n) => n.id === src)!.unobserved = r() < 0.5;
    }
  }
  if (o.inter) for (const n of nodes) {
    const pa = edges.filter((e) => e.to === n.id).map((e) => e.from);
    if (pa.length >= 2 && r() < 0.3 && !n.measures && !n.missingOf) {
      n.inter = [{ a: pa[0], b: pa[1], weight: n.kind === 'continuous' ? r() - 0.5 : n.scale === 'RD' ? (r() - 0.5) * 0.2 : n.scale === 'RR' ? (r() - 0.5) * 0.8 : (r() - 0.5) * 2 }];
    }
  }
  const dag: Dag = { nodes, edges, exposure: 'A', outcome: 'Y' };
  tidyDag(dag);
  if (invalidNodes(dag).length) return null;
  return dag;
}

/** Random adjustment set from the measured, non-indicator nodes other than A and Y. */
export function randomAdjust(r: () => number, dag: Dag): string[] {
  return dag.nodes.filter((n) => n.id !== 'A' && n.id !== 'Y' && !n.unobserved && !n.missingOf && n.id !== 'S' && r() < 0.45).map((n) => n.id);
}

export function reweight(r: () => number, dag: Dag): Dag | null {
  for (let t = 0; t < 20; t++) {
    const d = structuredClone(dag);
    for (const e of d.edges) {
      const to = d.nodes.find((n) => n.id === e.to)!;
      if (to.measures) continue;
      e.weight = to.kind === 'continuous' ? (r() - 0.5) * 2 : (to.scale ?? 'OR') === 'OR' ? (r() - 0.5) * 3 : to.scale === 'RR' ? (r() - 0.5) * 1.2 : (r() - 0.5) * 0.3;
    }
    for (const n of d.nodes) if (n.kind === 'binary' && !n.measures) n.base = 0.15 + 0.6 * r();
    if (!invalidNodes(d).length) return d;
  }
  return null;
}
