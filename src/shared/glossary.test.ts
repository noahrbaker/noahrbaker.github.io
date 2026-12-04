import { describe, expect, it } from 'vitest';
import { GLOSSARY, GLOSSARY_BY_ID } from './glossary';
import refs from './references.json';

describe('glossary', () => {
  it('has unique ids, cites only known references, and links only to existing entries', () => {
    expect(new Set(GLOSSARY.map((g) => g.id)).size).toBe(GLOSSARY.length);
    for (const g of GLOSSARY) {
      const keys = [...g.body.matchAll(/@([\w-]+)/g)].map((m) => m[1]);
      expect(keys.length, `${g.id} cites something`).toBeGreaterThan(0);
      for (const k of keys) expect(refs, `${g.id} cites ${k}`).toHaveProperty(k);
      for (const s of g.see ?? []) expect(GLOSSARY_BY_ID[s], `${g.id} → ${s}`).toBeDefined();
    }
  });
});
