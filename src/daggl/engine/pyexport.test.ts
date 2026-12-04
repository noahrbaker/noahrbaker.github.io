import { describe, expect, it } from 'vitest';
import { toPython } from './pyexport';
import { PRESETS } from '../presets';
import { DEFAULT_CFG } from '../state';

describe('Python export', () => {
  it('exports every scenario, with both model forms, without errors', () => {
    for (const p of PRESETS) {
      for (const modelForm of ['main', 'saturated'] as const) {
        const py = toPython(p.dag, p.spec, { ...DEFAULT_CFG, modelForm });
        expect(py).toContain('def generate(');
        expect(py).not.toMatch(/undefined|NaN/);
      }
    }
  });

  it('writes distributions and interaction terms into the script', () => {
    const p = structuredClone(PRESETS.find((x) => x.id === 'modification')!);
    p.dag.nodes.find((n) => n.id === 'Y')!.inter = [{ a: 'A', b: 'L', weight: 0.15 }];
    expect(toPython(p.dag, p.spec, DEFAULT_CFG)).toContain('0.15 * d["A"] * d["L"]');
    const amp = PRESETS.find((x) => x.id === 'amplification')!;
    expect(toPython(amp.dag, amp.spec, DEFAULT_CFG)).toContain('"U": "uniform"');
  });
});
