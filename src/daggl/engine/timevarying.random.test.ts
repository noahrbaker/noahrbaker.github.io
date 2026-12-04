import { describe, expect, it } from 'vitest';
import { tvLimits, tvSetup, tvTruth, type TVSetup } from './timevarying';
import type { AnalysisSpec, Dag, DagNode } from './types';

/**
 * Random graphs with two or three exposure times, measured and unmeasured covariates, an earlier
 * event, loss to follow-up, static and dynamic strategies, and exposures chosen in random order.
 * With saturated models and exact enumeration (no sampling error):
 * - when DAGgl says the effect is identified, the g-formula, IPW and LTMLE equal the truth, and
 *   LTMLE does when either its outcome models or its exposure models are main-effects instead;
 * - when it says not identified, the g-formula misses the truth for some choice of arrow weights.
 */
function rng(seed: number) {
  let st = (seed * 2654435761) >>> 0;
  return () => { st = (st + 0x6d2b79f5) >>> 0; let t = st; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

function randomCase(r: () => number): { dag: Dag; spec: AnalysisSpec } {
  const b = (id: string, o: Partial<DagNode> = {}): DagNode => ({ id, label: id, x: 0, y: 0, kind: 'binary', base: 0.2 + 0.6 * r(), noiseSd: 1, unobserved: false, ...o });
  const K = r() < 0.5 ? 2 : 3;
  const order: DagNode[] = [b('U', { unobserved: true }), b('L0')];
  const ex: string[] = [];
  for (let k = 0; k < K; k++) { if (k > 0) order.push(b(`L${k}`)); order.push(b(`A${k}`)); ex.push(`A${k}`); }
  const useEvent = r() < 0.25, useCens = r() < 0.25;
  if (useEvent) order.splice(order.findIndex((n) => n.id === 'A1'), 0, b('D1', { eventOf: 'Y' }));
  order.push(b('Y'));
  if (useCens) order.push(b('R', { missingOf: 'Y' }));
  const edges: Dag['edges'] = [];
  for (let i = 0; i < order.length; i++) for (let j = i + 1; j < order.length; j++) {
    const f = order[i].id, t = order[j].id;
    if (t === 'R' && f === 'Y') continue;
    if (r() < (t === 'Y' && f.startsWith('A') ? 0.8 : 0.35)) edges.push({ id: f + t, from: f, to: t, weight: (r() - 0.5) * 3 });
  }
  if (useEvent && !edges.some((e) => e.id === 'D1Y')) edges.push({ id: 'D1Y', from: 'D1', to: 'Y', weight: 1 });
  const pre = (a: string) => order.slice(0, order.findIndex((n) => n.id === a)).filter((n) => !n.unobserved && n.id !== 'D1').map((n) => n.id);
  const rule = (a: string) => { const x = r(); if (x < 0.35) return '1'; if (x < 0.7) return '0'; const c = pre(a); return c.length ? `${r() < 0.5 ? 'if' : 'ifnot'}:${c[Math.floor(r() * c.length)]}` : '1'; };
  const strategies: [Record<string, string>, Record<string, string>] = [Object.fromEntries(ex.map((a) => [a, rule(a)])), Object.fromEntries(ex.map((a) => [a, rule(a)]))];
  const Ls = order.filter((n) => /^L/.test(n.id)).map((n) => n.id);
  return {
    dag: { nodes: order, edges, exposure: 'A0', outcome: 'Y' },
    spec: { adjust: Ls.filter(() => r() < 0.7), selectOn: useCens ? ['R'] : [], laterExposures: ex.slice(1).sort(() => r() - 0.5), strategies },
  };
}

describe('sustained strategies on random graphs', () => {
  it('the sequential back-door criterion matches exact results in both directions', () => {
    const r = rng(11);
    let identified = 0, notIdentified = 0;
    for (let it = 0; it < 500; it++) {
      const { dag, spec } = randomCase(r);
      const s0 = tvSetup(dag, spec);
      if ('reason' in s0) continue;
      const s = s0 as TVSetup;
      const t = tvTruth(dag, s, 1), lim = tvLimits(dag, s, 'saturated', 1);
      expect(t.method).toBe('exact');
      if (s.identified.every(Boolean)) {
        identified++;
        for (const est of ['gformula', 'ipw', 'ltmle'] as const) expect(lim.est.out[est].theta.RD).toBeCloseTo(t.marginal.RD!, 8);
        for (const form of [{ q: 'main', g: 'saturated' }, { q: 'saturated', g: 'main' }] as const) {
          expect(tvLimits(dag, s, form, 1).est.out.ltmle.theta.RD).toBeCloseTo(t.marginal.RD!, 7);
        }
      } else {
        // The criterion fails: the g-formula is wrong for some arrow weights (unless the two
        // strategies are the same in effect).
        let missed = Math.abs(lim.est.out.gformula.theta.RD! - t.marginal.RD!) > 1e-6, same = Math.abs(t.mu1 - t.mu0) < 1e-12;
        for (let rep = 0; rep < 4 && !missed && !same; rep++) {
          const d2: Dag = { ...dag, nodes: dag.nodes.map((n) => ({ ...n, base: 0.2 + 0.6 * r() })), edges: dag.edges.map((e) => ({ ...e, weight: (r() - 0.5) * 3 })) };
          const t2 = tvTruth(d2, s, 1);
          missed = Math.abs(tvLimits(d2, s, 'saturated', 1).est.out.gformula.theta.RD! - t2.marginal.RD!) > 1e-6;
          same = Math.abs(t2.mu1 - t2.mu0) < 1e-12;
        }
        if (!same) { notIdentified++; expect(missed).toBe(true); }
      }
    }
    expect(identified).toBeGreaterThan(250);
    expect(notIdentified).toBeGreaterThan(80);
  }, 120_000);
});
