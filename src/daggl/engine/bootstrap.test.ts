import { describe, expect, it } from 'vitest';
import { runSimulation } from './simulate';
import { PRESETS } from '../presets';

describe('g-computation bootstrap', () => {
  it('gives coverage near 95% and leaves the simulated data unchanged', () => {
    const { dag } = structuredClone(PRESETS.find((p) => p.id === 'confounding')!);
    const base = { n: 1000, reps: 200, seed: 9, estimators: ['gcomp' as const, 'aipw' as const], truncate: null };
        const on = runSimulation(dag, { adjust: ['L'], selectOn: [] }, { ...base, bootstrap: 100 });
    const off = runSimulation(dag, { adjust: ['L'], selectOn: [] }, { ...base, bootstrap: 0 });
    const g = (r: typeof on, s: string) => r.metrics.find((m) => m.estimator === 'gcomp' && m.scale === s)!;
    const a = (r: typeof on, s: string) => r.metrics.find((m) => m.estimator === 'aipw' && m.scale === s)!;
        expect(g(off, 'RD').coverage).toBeNull();
    expect(g(on, 'RD').mean).toBe(g(off, 'RD').mean);
    for (const s of ['RD', 'RR', 'OR']) {
      expect(g(on, s).coverage!).toBeGreaterThan(0.9);
      expect(g(on, s).coverage!).toBeLessThan(0.99);
    }
    // With a correct outcome model, g-comp and AIPW have similar sampling variability.
    expect(Math.abs(g(on, 'RD').empSE / a(on, 'RD').empSE - 1)).toBeLessThan(0.15);
  }, 120_000);
});
