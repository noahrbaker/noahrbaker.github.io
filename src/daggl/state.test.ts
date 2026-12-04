import { describe, expect, it } from 'vitest';
import { decodeState, encodeState, fromPreset } from './state';
import { PRESETS } from './presets';

describe('share links', () => {
  it('round-trip every preset exactly', () => {
    for (const p of PRESETS) {
      const s = fromPreset(p.id);
      expect(decodeState(encodeState(s))).toEqual(JSON.parse(JSON.stringify(s)));
    }
  });
  it('repair a link with missing or unknown fields instead of crashing', () => {
    const s = fromPreset('confounding');
    const bad = { ...s, spec: { adjust: ['L', 'ghost'] } };
    const d = decodeState(encodeState(bad as never))!;
    expect(d.spec.adjust).toEqual(['L']);
    expect(d.spec.selectOn).toEqual([]);
  });

  it('keeps valid strategies and earlier events, and drops malformed rules', () => {
    const st = fromPreset('survival');
    st.spec.strategies = [{ A0: '1', A1: 'if:L1' }, { A0: '0', A1: 'ifnot:A0' }];
    const back = decodeState(encodeState(st))!;
    expect(back.spec.strategies).toEqual(st.spec.strategies);
    expect(back.dag.nodes.find((n) => n.id === 'D1')!.eventOf).toBe('Y');
    const bad = structuredClone(st) as unknown as { spec: { strategies: unknown } };
    bad.spec.strategies = [{ A0: 'if:Nope', A1: 'x', Q: '1' }, { A1: '0' }];
    expect(decodeState(encodeState(bad as never))!.spec.strategies).toEqual([{}, { A1: '0' }]);
    bad.spec.strategies = 'junk';
    expect(decodeState(encodeState(bad as never))!.spec.strategies).toBeUndefined();
  });
});
