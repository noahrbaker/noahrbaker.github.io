import type { AnalysisSpec, Dag, DagNode } from '../../src/daggl/engine/types';
export function rng(seed: number) {
  let st = (seed * 2654435761) >>> 0;
  return () => { st = (st + 0x6d2b79f5) >>> 0; let t = st; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export function randomCase(r: () => number, opt: { contY?: boolean; contL?: boolean } = {}): { dag: Dag; spec: AnalysisSpec } {
  const b = (id: string, o: Partial<DagNode> = {}): DagNode => ({ id, label: id, x: 0, y: 0, kind: 'binary', base: 0.2 + 0.6 * r(), noiseSd: 1, unobserved: false, ...o });
  const K = r() < 0.5 ? 2 : 3;
  const order: DagNode[] = [b('U', { unobserved: true }), b('L0')];
  const ex: string[] = [];
  for (let k = 0; k < K; k++) { if (k > 0) order.push(b(`L${k}`)); order.push(b(`A${k}`)); ex.push(`A${k}`); }
  const useEvent = !opt.contY && r() < 0.25, useCens = r() < 0.25;
  if (useEvent) order.splice(order.findIndex((n) => n.id === 'A1'), 0, b('D1', { eventOf: 'Y' }));
  order.push(opt.contY ? b('Y', { kind: 'continuous', base: (r() - 0.5) * 2, noiseSd: 0.5 + r() }) : b('Y'));
  if (opt.contL) { const Lc = order.filter((n) => /^L/.test(n.id)); const n = Lc[Math.floor(r() * Lc.length)]; n.kind = 'continuous'; n.base = 0; n.noiseSd = 1; }
  if (useCens) order.push(b('R', { missingOf: 'Y' }));
  const edges: Dag['edges'] = [];
  for (let i = 0; i < order.length; i++) for (let j = i + 1; j < order.length; j++) {
    const f = order[i].id, t = order[j].id;
    if (t === 'R' && f === 'Y') continue;
    if (r() < (t === 'Y' && f.startsWith('A') ? 0.8 : 0.35)) edges.push({ id: f + t, from: f, to: t, weight: (r() - 0.5) * (order[j].kind === 'continuous' ? 2 : 3) });
  }
  if (useEvent && !edges.some((e) => e.id === 'D1Y')) edges.push({ id: 'D1Y', from: 'D1', to: 'Y', weight: 1 });
  const pre = (a: string) => order.slice(0, order.findIndex((n) => n.id === a)).filter((n) => !n.unobserved && n.id !== 'D1' && n.kind === 'binary').map((n) => n.id);
  const rule = (a: string) => { const x = r(); if (x < 0.35) return '1'; if (x < 0.7) return '0'; const c = pre(a); return c.length ? `${r() < 0.5 ? 'if' : 'ifnot'}:${c[Math.floor(r() * c.length)]}` : '1'; };
  const strategies: [Record<string, string>, Record<string, string>] = [Object.fromEntries(ex.map((a) => [a, rule(a)])), Object.fromEntries(ex.map((a) => [a, rule(a)]))];
  const Ls = order.filter((n) => /^L/.test(n.id)).map((n) => n.id);
  return {
    dag: { nodes: order, edges, exposure: 'A0', outcome: 'Y' },
    spec: { adjust: Ls.filter(() => r() < 0.7), selectOn: useCens ? ['R'] : [], laterExposures: ex.slice(1).sort(() => r() - 0.5), strategies },
  };
}

