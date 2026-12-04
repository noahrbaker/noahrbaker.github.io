/**
 * Convert between DAGgl diagrams and DAGitty model code (Textor et al. 2016).
 *
 * DAGitty code stores structure, variable roles and layout. It has no field for
 * DAGgl's effect sizes, so imported arrows get default strengths and exported
 * arrows drop them.
 */
import { wouldCreateCycle } from './graph';
import { uniqueLabels } from './scales';
import type { AnalysisSpec, Dag, DagEdge, DagNode } from './types';

/** Canvas size used by DAGgl (see components/Canvas.tsx). */
const W = 600, H = 360, MARGIN = 50;

const needsQuote = (s: string) => !/^[A-Za-z_][A-Za-z0-9_.]*$/.test(s);
const name = (s: string) => (needsQuote(s) ? JSON.stringify(s) : s);

export function toDagitty(dag: Dag, spec: AnalysisSpec): string {
  const lines = ['dag {'];
  for (const n of dag.nodes) {
    const attrs: string[] = [];
    if (n.id === dag.exposure) attrs.push('exposure');
    if (n.id === dag.outcome) attrs.push('outcome');
    if (spec.adjust.includes(n.id)) attrs.push('adjusted');
    if (n.unobserved) attrs.push('latent');
    if (spec.selectOn.includes(n.id)) attrs.push('selected');
    attrs.push(`pos="${(n.x / 100).toFixed(3)},${(n.y / 100).toFixed(3)}"`);
    lines.push(`${name(n.label)} [${attrs.join(',')}]`);
  }
  const label = new Map(dag.nodes.map((n) => [n.id, n.label]));
  for (const e of dag.edges) lines.push(`${name(label.get(e.from)!)} -> ${name(label.get(e.to)!)}`);
  lines.push('}');
  return lines.join('\n');
}

export type ImportResult = { ok: true; dag: Dag; spec: AnalysisSpec; notes: string[] } | { ok: false; error: string };

type Tok = { t: 'id' | 'str' | 'sym'; v: string };

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s|;/.test(c)) { i++; continue; }
    if (c === '#' || (c === '/' && src[i + 1] === '/')) { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '"') {
      let j = i + 1, s = '';
      while (j < src.length && src[j] !== '"') { if (src[j] === '\\') j++; s += src[j++]; }
      if (j >= src.length) throw new Error('A quoted name is missing its closing quote.');
      out.push({ t: 'str', v: s }); i = j + 1; continue;
    }
    const three = src.slice(i, i + 3);
    if (three === '<->' || three === '@->' || three === '@-@' || three === '<-@' || three === '@--') { out.push({ t: 'sym', v: three }); i += 3; continue; }
    const two = src.slice(i, i + 2);
    if (two === '->' || two === '<-' || two === '--') { out.push({ t: 'sym', v: two }); i += 2; continue; }
    if ('[]{},='.includes(c)) { out.push({ t: 'sym', v: c }); i++; continue; }
    const m = /^[^\s;"\[\]{},=<>@-]+/.exec(src.slice(i));
    if (!m) throw new Error(`Unexpected character "${c}".`);
    out.push({ t: 'id', v: m[0] }); i += m[0].length;
  }
  return out;
}

const EDGE_OPS = new Set(['->', '<-', '<->', '--', '@->', '@-@', '<-@', '@--']);

export function fromDagitty(src: string): ImportResult {
  let toks: Tok[];
  try { toks = tokenize(src); } catch (e) { return { ok: false, error: (e as Error).message }; }
  // Optional graph-type header: dag { ... } (pdag, mag and pag are not DAGs).
  if (toks[0]?.t === 'id' && ['dag', 'pdag', 'mag', 'pag', 'graph', 'digraph'].includes(toks[0].v)) {
    if (toks[0].v !== 'dag') return { ok: false, error: `DAGgl only reads DAGs, and this model is a "${toks[0].v}".` };
    if (toks[1]?.v !== '{' || toks[toks.length - 1]?.v !== '}') return { ok: false, error: 'Expected the model to be wrapped in dag { ... }.' };
    toks = toks.slice(2, -1);
  }

  const nodes = new Map<string, { attrs: Map<string, string | true> }>();
  const edges: [string, string, string][] = [];
  const touch = (v: string) => { if (!nodes.has(v)) nodes.set(v, { attrs: new Map() }); return nodes.get(v)!; };
  let i = 0;
  const peek = () => toks[i];
  const isName = (t?: Tok) => !!t && (t.t === 'id' || t.t === 'str');

  const readAttrs = (): Map<string, string | true> => {
    const m = new Map<string, string | true>();
    i++; // [
    while (i < toks.length && peek().v !== ']') {
      const k = toks[i++];
      if (!isName(k)) { if (k.v === ',') continue; throw new Error('Could not read a variable attribute.'); }
      if (peek()?.v === '=') { i++; const v = toks[i++]; m.set(k.v, v?.v ?? ''); } else m.set(k.v, true);
      if (peek()?.v === ',') i++;
    }
    if (peek()?.v !== ']') throw new Error('An attribute list is missing its closing "]".');
    i++;
    return m;
  };
  const readTargets = (): string[] => {
    if (peek()?.v === '{') {
      i++;
      const list: string[] = [];
      while (i < toks.length && peek().v !== '}') {
        const t = toks[i++];
        if (isName(t)) { list.push(t.v); touch(t.v); }
        else if (t.v !== ',') throw new Error('Could not read a group of variables in { }.');
      }
      if (peek()?.v !== '}') throw new Error('A group of variables is missing its closing "}".');
      i++;
      return list;
    }
    const t = toks[i++];
    if (!isName(t)) throw new Error('Expected a variable name after an arrow.');
    const n = touch(t.v);
    if (peek()?.v === '[') for (const [k, v] of readAttrs()) n.attrs.set(k, v);
    return [t.v];
  };

  try {
    while (i < toks.length) {
      const t = peek();
      // Graph attribute such as bb="0,0,1,1".
      if (isName(t) && toks[i + 1]?.v === '=') { i += 3; continue; }
      if (!isName(t) && t.v !== '{') throw new Error(`Unexpected "${t.v}".`);
      let left = readTargets();
      while (i < toks.length && EDGE_OPS.has(peek().v)) {
        const op = toks[i++].v;
        const right = readTargets();
        for (const a of left) for (const b of right) edges.push([a, op, b]);
        left = right;
      }
    }
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }

  if (nodes.size === 0) return { ok: false, error: 'No variables found.' };
  const notes: string[] = [];
  const bad = edges.find(([, op]) => op !== '->' && op !== '<-' && op !== '<->');
  if (bad) return { ok: false, error: `The edge ${bad[0]} ${bad[1]} ${bad[2]} is not directed. DAGgl only reads directed arrows (->) and bidirected arcs (<->).` };

  // Build nodes.
  const dagNodes: DagNode[] = [];
  const idOf = new Map<string, string>();
  const spec: AnalysisSpec = { adjust: [], selectOn: [] };
  let exposure: string | null = null, outcome: string | null = null;
  const positions: ([number, number] | null)[] = [];
  let k = 0;
  for (const [label, { attrs }] of nodes) {
    const id = `n${++k}`;
    idOf.set(label, id);
    const pos = typeof attrs.get('pos') === 'string' ? (attrs.get('pos') as string).split(',').map(Number) : null;
    positions.push(pos && pos.length === 2 && pos.every(Number.isFinite) ? [pos[0], pos[1]] : null);
    dagNodes.push({ id, label, x: 0, y: 0, kind: 'binary', base: 0.3, noiseSd: 1, unobserved: attrs.has('latent') });
    if (attrs.has('exposure')) { if (exposure) notes.push(`DAGgl uses one exposure; kept ${dagNodes.find((n) => n.id === exposure)!.label}.`); else exposure = id; }
    if (attrs.has('outcome')) {
      if (outcome) notes.push(`DAGgl uses one outcome; kept ${dagNodes.find((n) => n.id === outcome)!.label}.`);
      else if (exposure === id) notes.push(`${label} is marked as both exposure and outcome; DAGgl kept it as the exposure.`);
      else outcome = id;
    }
    if (attrs.has('adjusted') && attrs.has('latent')) notes.push(`${label} is marked both adjusted and latent; an unmeasured variable cannot be adjusted for, so it is not.`);
    if (attrs.has('adjusted') && attrs.has('selected')) notes.push(`${label} is marked both adjusted and selected; DAGgl restricts on it and does not also adjust for it.`);
    if (attrs.has('selected')) spec.selectOn.push(id);
    else if (attrs.has('adjusted') && !attrs.has('latent')) spec.adjust.push(id);
  }
  for (const id of [exposure, outcome]) {
    if (!id) continue;
    spec.adjust = spec.adjust.filter((z) => z !== id);
    spec.selectOn = spec.selectOn.filter((z) => z !== id);
    dagNodes.find((n) => n.id === id)!.unobserved = false;
  }

  // Build edges; a bidirected arc becomes an unmeasured common cause.
  const dag: Dag = { nodes: dagNodes, edges: [], exposure, outcome };
  let ek = 0, uk = 0;
  const addEdge = (from: string, to: string) => {
    if (dag.edges.some((e) => e.from === from && e.to === to)) return;
    if (dag.edges.some((e) => e.from === to && e.to === from)) throw new Error(`The arrows between ${label(from)} and ${label(to)} form a cycle, so this is not a DAG.`);
    if (wouldCreateCycle(dag, from, to)) throw new Error(`The arrow ${label(from)} -> ${label(to)} creates a cycle, so this is not a DAG.`);
    dag.edges.push({ id: `e${++ek}`, from, to, weight: Math.log(2) } satisfies DagEdge);
  };
  const label = (id: string) => dagNodes.find((n) => n.id === id)!.label;
  try {
    for (const [a, op, b] of edges) {
      const A = idOf.get(a)!, B = idOf.get(b)!;
      if (op === '->') addEdge(A, B);
      else if (op === '<-') addEdge(B, A);
      else {
        let lab = `U_${a}_${b}`;
        while (nodes.has(lab) || dagNodes.some((n) => n.label === lab)) lab += "'";
        const id = `u${++uk}`;
        dagNodes.push({ id, label: lab, x: 0, y: 0, kind: 'binary', base: 0.3, noiseSd: 1, unobserved: true });
        positions.push(null);
        addEdge(id, A); addEdge(id, B);
        notes.push(`${a} <-> ${b} became an unmeasured common cause, ${lab}.`);
      }
    }
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }

  layout(dag, positions);
  const before = dag.nodes.map((n) => n.label);
  uniqueLabels(dag);
  const renamed = dag.nodes.map((n, i) => (n.label !== before[i] ? `${before[i]} to ${n.label}` : null)).filter(Boolean);
  if (renamed.length) notes.push(`Renamed ${renamed.join(', ')}: DAGgl names have no quotes or backslashes, and no two are the same.`);
  notes.push('Arrows were given a default strength (OR 2.0); DAGitty code does not store effect sizes.');
  return { ok: true, dag, spec, notes };
}

/**
 * Use DAGitty positions when every node has one. Otherwise columns follow causal order
 * (causes on the left) and rows follow the usual epidemiologic layout: exposure and
 * outcome on one row, mediators below, other measured causes above, unmeasured higher.
 */
function layout(dag: Dag, positions: ([number, number] | null)[]) {
  const n = dag.nodes.length;
  let pts: [number, number][];
  const auto = !positions.every((p) => p !== null);
  if (!auto) {
    pts = positions as [number, number][];
  } else {
    const parents = (id: string) => dag.edges.filter((e) => e.to === id).map((e) => e.from);
    const children = (id: string) => dag.edges.filter((e) => e.from === id).map((e) => e.to);
    const reach = (start: string | null, next: (id: string) => string[]) => {
      const seen = new Set<string>();
      const stack = start ? [start] : [];
      while (stack.length) for (const w of next(stack.pop()!)) if (!seen.has(w)) { seen.add(w); stack.push(w); }
      return seen;
    };
    const descA = reach(dag.exposure, children);
    const depth = new Map<string, number>();
    const visit = (id: string): number => {
      if (depth.has(id)) return depth.get(id)!;
      depth.set(id, 0);
      const d = Math.max(-1, ...parents(id).map(visit)) + 1;
      depth.set(id, d);
      return d;
    };
    dag.nodes.forEach((v) => visit(v.id));
    const band = (v: DagNode) =>
      v.id === dag.exposure || v.id === dag.outcome ? 0
        : descA.has(v.id) ? 1
          : v.unobserved ? -2 : -1;
    const where = new Map<string, [number, number]>();
    const layers = Math.max(...dag.nodes.map((v) => depth.get(v.id)!));
    if (dag.exposure && dag.outcome) {
      // Exposure left, outcome right; everything else sits at the average horizontal
      // position of its neighbors (a few rounds of barycenter smoothing).
      const X = Math.max(2, layers);
      const fixed = new Map([[dag.exposure, 0], [dag.outcome, X]]);
      const x = new Map(dag.nodes.map((v) => [v.id, fixed.get(v.id) ?? (X * depth.get(v.id)!) / Math.max(1, layers)]));
      const nbrs = (id: string) => [...parents(id), ...children(id)];
      for (let it = 0; it < 30; it++) {
        for (const v of dag.nodes) {
          if (fixed.has(v.id)) continue;
          const ns = nbrs(v.id);
          if (ns.length) x.set(v.id, ns.reduce((t, w) => t + x.get(w)!, 0) / ns.length);
        }
      }
      // Keep nodes in the same row apart.
      const rows = new Map<number, string[]>();
      for (const v of dag.nodes) rows.set(band(v), [...(rows.get(band(v)) ?? []), v.id]);
      for (const [b, ids] of rows) {
        ids.sort((p, q) => x.get(p)! - x.get(q)!);
        for (let j = 1; j < ids.length; j++) {
          const prev = x.get(ids[j - 1])!;
          if (x.get(ids[j])! < prev + 0.8) x.set(ids[j], prev + 0.8);
        }
        for (const id of ids) where.set(id, [x.get(id)!, b]);
      }
    } else {
      const groups = new Map<string, string[]>();
      for (const v of dag.nodes) {
        const key = `${depth.get(v.id)}|${band(v)}`;
        groups.set(key, [...(groups.get(key) ?? []), v.id]);
      }
      for (const [key, ids] of groups) {
        const [d, b] = key.split('|').map(Number);
        ids.forEach((id, j) => where.set(id, [d, b + 0.6 * (j - (ids.length - 1) / 2)]));
      }
    }
    pts = dag.nodes.map((v) => where.get(v.id)!);
  }
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  let sx = x1 > x0 ? (W - 2 * MARGIN) / (x1 - x0) : 0;
  let sy = y1 > y0 ? (H - 2 * MARGIN) / (y1 - y0) : 0;
  if (!auto) {
    // Keep DAGitty's proportions.
    const s = Math.min(sx || Infinity, sy || Infinity);
    sx = sy = Number.isFinite(s) ? s : 1;
  } else {
    // Do not stretch a short graph across the whole canvas.
    sx = Math.min(sx || 1, 160); sy = Math.min(sy || 1, 110);
  }
  const cx = (W - (x1 - x0) * sx) / 2, cy = (H - (y1 - y0) * sy) / 2;
  for (let k = 0; k < n; k++) {
    dag.nodes[k].x = Math.round(cx + (pts[k][0] - x0) * sx);
    dag.nodes[k].y = Math.round(cy + (pts[k][1] - y0) * sy);
  }
}
