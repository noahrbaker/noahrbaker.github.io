import { describe, expect, it } from 'vitest';
import { computeTruth, runSimulation } from './simulate';
import { modelCheck } from './modelcheck';
import { convertNode, rawRisk, scaleOf, tidyDag, validity, seSp } from './scales';
import { PRESETS } from '../presets';
import type { Dag } from './types';

const preset = (id: string) => structuredClone(PRESETS.find((p) => p.id === id)!);
const exp = Math.exp;

describe('effect modification', () => {
  it('additive arrows: the RD is the same in both levels of L, the RR and OR differ (exact)', () => {
    const { dag, spec } = preset('modification');
    const t = computeTruth(dag, spec, 1);
    const [l0, l1] = t.byModifier!;
    expect(l0.marginal.RD!).toBeCloseTo(0.1, 12);
    expect(l1.marginal.RD!).toBeCloseTo(0.1, 12);
    expect(exp(l0.marginal.RR!)).toBeCloseTo(2, 12);
    expect(exp(l1.marginal.RR!)).toBeCloseTo(1.25, 12);
    expect(exp(l0.marginal.OR!)).toBeCloseTo(2.25, 12);
    expect(exp(l1.marginal.OR!)).toBeCloseTo(1.5, 12);
    expect(l0.share).toBeCloseTo(0.5, 12);
  });

  it('switching Y to odds ratios makes the OR constant across L and the RD vary', () => {
    const { dag, spec } = preset('modification');
    const y = dag.nodes.find((n) => n.id === 'Y')!;
    const c = convertNode(dag, y, 'OR');
    for (const e of dag.edges) if (c.edges[e.id] !== undefined) e.weight = c.edges[e.id];
    y.scale = 'OR';
    const [l0, l1] = computeTruth(dag, spec, 1).byModifier!;
    expect(l0.marginal.OR!).toBeCloseTo(l1.marginal.OR!, 12);
    expect(Math.abs(l0.marginal.RD! - l1.marginal.RD!)).toBeGreaterThan(0.05);
  });

  it('an A × L interaction on the RD scale changes the RD by exactly its weight', () => {
    const { dag, spec } = preset('modification');
    dag.nodes.find((n) => n.id === 'Y')!.inter = [{ a: 'A', b: 'L', weight: 0.15 }];
    expect(validity(dag, dag.nodes.find((n) => n.id === 'Y')!).ok).toBe(true);
    const [l0, l1] = computeTruth(dag, spec, 1).byModifier!;
    expect(l1.marginal.RD! - l0.marginal.RD!).toBeCloseTo(0.15, 12);
    // The simulated generator uses the same equation.
    const sim = computeTruth(dag, spec, 1, 400_000, 'simulate').byModifier!;
    expect(Math.abs(sim[1].marginal.RD! - sim[0].marginal.RD! - 0.15)).toBeLessThan(4 * Math.hypot(sim[0].se.RD!, sim[1].se.RD!));
    // A main-effects outcome model leaves the interaction out.
    expect(modelCheck(dag, spec, { seed: 1, truncate: null, modelForm: 'main' }).outcome.why.join(' ')).toMatch(/interaction/);
  });

  it('interactions survive a scale change: risks at each corner are preserved', () => {
    const { dag } = preset('modification');
    const y = dag.nodes.find((n) => n.id === 'Y')!;
    y.inter = [{ a: 'A', b: 'L', weight: 0.15 }];
    const risk = (a: number, l: number) => {
      const w = (f: string) => dag.edges.find((e) => e.from === f && e.to === 'Y')!.weight;
      return rawRisk(scaleOf(y), y.base, w('A') * a + w('L') * l + (y.inter?.[0].weight ?? 0) * a * l);
    };
    const before = [risk(1, 0), risk(0, 1), risk(1, 1)];
    const c = convertNode(dag, y, 'RR');
    for (const e of dag.edges) if (c.edges[e.id] !== undefined) e.weight = c.edges[e.id];
    y.inter = c.inter; y.scale = 'RR';
    expect([risk(1, 0), risk(0, 1), risk(1, 1)].map((v, i) => v - before[i]).every((d) => Math.abs(d) < 1e-12)).toBe(true);
  });

  it('removing an arrow drops interactions that used it', () => {
    const { dag } = preset('modification');
    dag.nodes.find((n) => n.id === 'Y')!.inter = [{ a: 'A', b: 'L', weight: 0.1 }];
    dag.edges = dag.edges.filter((e) => !(e.from === 'L' && e.to === 'Y'));
    tidyDag(dag);
    expect(dag.nodes.find((n) => n.id === 'Y')!.inter).toEqual([]);
  });
});

describe('measurement error', () => {
  it('sensitivity and specificity map onto the measurement arrow', () => {
    const { dag } = preset('mismeasured');
    expect(seSp(dag, dag.nodes.find((n) => n.id === 'L*')!)).toEqual({ se: expect.closeTo(0.8, 12), sp: expect.closeTo(0.9, 12) });
  });

  it('adjusting for L* converges between the crude and the true effect', () => {
    const { dag, spec } = preset('mismeasured');
    const t = computeTruth(dag, spec, 1);
    const c = modelCheck(dag, spec, { seed: 1, truncate: null, modelForm: 'main' });
    expect(exp(t.marginal.RR!)).toBeCloseTo(1.369, 3);
    expect(exp(c.limits.crude!.RR!)).toBeCloseTo(1.817, 3);
    expect(exp(c.standardized!.RR!)).toBeCloseTo(1.596, 3);
    expect(exp(c.limits.aipw!.RR!)).toBeCloseTo(1.596, 3);
    const r = runSimulation(dag, spec, { n: 2000, reps: 300, seed: 2, estimators: ['aipw'], truncate: null });
    const m = r.metrics.find((x) => x.scale === 'RR')!;
    expect(Math.abs(m.mean - c.limits.aipw!.RR!)).toBeLessThan(3.5 * m.mcseBias);
  });

  it('perfect measurement removes the bias; Se = Sp = 0.5 makes adjustment useless', () => {
    for (const [se, sp, target] of [[1, 1, 'truth'], [0.5, 0.5, 'crude']] as const) {
      const { dag, spec } = preset('mismeasured');
      const p = dag.nodes.find((n) => n.id === 'L*')!;
      p.base = 1 - sp;
      dag.edges.find((e) => e.to === 'L*')!.weight = se - (1 - sp);
      const c = modelCheck(dag, spec, { seed: 1, truncate: null, modelForm: 'main' });
      const ref = target === 'truth' ? computeTruth(dag, spec, 1).marginal.RD! : c.limits.crude!.RD!;
      expect(c.standardized!.RD!).toBeCloseTo(ref, 10);
    }
  });

  it('a measurement node that gains another cause stops being a measurement', () => {
    const { dag } = preset('mismeasured');
    dag.edges.push({ id: 'x', from: 'A', to: 'L*', weight: 0.1 });
    const msgs = tidyDag(dag as Dag);
    expect(msgs.length).toBe(1);
    expect(dag.nodes.find((n) => n.id === 'L*')!.measures).toBeUndefined();
  });
});
