import { describe, expect, it } from 'vitest';
import { frontDoorAnalysis, identificationScan, instrumentAnalysis } from './identification';
import type { Dag, DagNode } from './types';

const b = (id: string, base: number, o: Partial<DagNode> = {}): DagNode => ({ id, label: id, x: 0, y: 0, kind: 'binary', base, noiseSd: 1, unobserved: false, ...o });
const e = (from: string, to: string, weight: number) => ({ id: `${from}${to}`, from, to, weight });

/** Z → A → Y with an unmeasured U → A, U → Y, and an effect of A that varies with U. */
function ivModel(): Dag {
  return {
    nodes: [b('Z', 0.5), b('U', 0.4, { unobserved: true }), b('A', 0.2), b('Y', 0.1, { scale: 'RD', inter: [{ a: 'A', b: 'U', weight: 0.2 }] })],
    edges: [e('Z', 'A', 2), e('U', 'A', 1.5), e('U', 'Y', 0.2), e('A', 'Y', 0.1)],
    exposure: 'A', outcome: 'Y',
  };
}

describe('instrumental variables', () => {
  it('a valid instrument: the Wald estimand equals the true LATE, which differs from the ATE when effects vary', () => {
    const r = instrumentAnalysis(ivModel(), 'Z');
    if ('reason' in r) throw new Error(r.reason);
    expect(r.valid).toBe(true);
    expect(r.defiers).toBe(0);
    expect(r.wald).toBeCloseTo(r.late, 12);
    expect(r.ate).toBeCloseTo(0.1 + 0.2 * 0.4, 12);
    expect(Math.abs(r.late - r.ate)).toBeGreaterThan(0.005);
    expect(r.compliers).toBeGreaterThan(0.1);
  });

  it('with a constant additive effect, LATE = ATE; a violation of exclusion is detected and biases the ratio', () => {
    const d = ivModel();
    d.nodes[3].inter = [];
    const r = instrumentAnalysis(d, 'Z');
    if ('reason' in r) throw new Error(r.reason);
    expect(r.late).toBeCloseTo(0.1, 12);
    expect(r.wald).toBeCloseTo(0.1, 12);
    d.edges.push(e('Z', 'Y', 0.05));
    const r2 = instrumentAnalysis(d, 'Z');
    if ('reason' in r2) throw new Error(r2.reason);
    expect(r2.conditions[2].ok).toBe(false);
    expect(r2.conditions[2].text).toContain('Z → Y');
    expect(identificationScan(d).iv).toHaveLength(0);
    d.edges.pop();
    expect(identificationScan(d).iv.map((r) => r.z)).toEqual(['Z']);
    expect(Math.abs(r2.wald - r2.late)).toBeGreaterThan(0.05);
  });

  it('an interaction can create defiers, which the analysis reports', () => {
    const d = ivModel();
    d.nodes[2].inter = [{ a: 'Z', b: 'U', weight: -4 }];
    const r = instrumentAnalysis(d, 'Z');
    if ('reason' in r) throw new Error(r.reason);
    expect(r.defiers).toBeGreaterThan(0.01);
    expect(r.valid).toBe(false);
  });

  it('a cause shared by Z and A makes Z invalid even when Z ⫫ Y without A (Wald ≠ LATE)', () => {
    const d: Dag = {
      nodes: [b('U', 0.5, { unobserved: true }), b('V', 0.4, { unobserved: true }), b('Z', 0.4), b('A', 0.2), b('Y', 0.1, { scale: 'RD', inter: [{ a: 'A', b: 'V', weight: 0.3 }] })],
      edges: [e('U', 'Z', 2), e('U', 'A', 2), e('Z', 'A', 1.5), e('V', 'A', 1.5), e('V', 'Y', 0.2), e('A', 'Y', 0.1)],
      exposure: 'A', outcome: 'Y',
    };
    const r = instrumentAnalysis(d, 'Z');
    if ('reason' in r) throw new Error(r.reason);
    expect(r.conditions[1].ok).toBe(false);
    expect(r.valid).toBe(false);
    expect(Math.abs(r.wald - r.late)).toBeGreaterThan(1e-4);
    // Z associated with A only through a confounder: not an instrument.
    d.edges = d.edges.filter((x) => x.id !== 'ZA');
    const r2 = instrumentAnalysis(d, 'Z');
    if ('reason' in r2) throw new Error(r2.reason);
    expect(r2.conditions[0].ok).toBe(false);
  });
});

describe('front-door criterion', () => {
  it('recovers the effect exactly despite unmeasured confounding of A and Y', () => {
    const d: Dag = {
      nodes: [b('U', 0.4, { unobserved: true }), b('A', 0.3), b('M', 0.2), b('Y', 0.1)],
      edges: [e('U', 'A', 1.5), e('U', 'Y', 1.5), e('A', 'M', 1.5), e('M', 'Y', 1)],
      exposure: 'A', outcome: 'Y',
    };
    const r = frontDoorAnalysis(d, 'M');
    if ('reason' in r) throw new Error(r.reason);
    expect(r.valid).toBe(true);
    expect(r.est!.y1).toBeCloseTo(r.truth.y1, 12);
    expect(r.est!.y0).toBeCloseTo(r.truth.y0, 12);
    expect(identificationScan(d).fd.map((x) => x.m)).toEqual(['M']);
    // A direct arrow A → Y breaks condition (i), and the estimand is then biased.
    d.edges.push(e('A', 'Y', 1));
    const r2 = frontDoorAnalysis(d, 'M');
    if ('reason' in r2) throw new Error(r2.reason);
    expect(r2.conditions[0].ok).toBe(false);
    expect(Math.abs((r2.est!.y1 - r2.est!.y0) - (r2.truth.y1 - r2.truth.y0))).toBeGreaterThan(0.01);
  });
});
