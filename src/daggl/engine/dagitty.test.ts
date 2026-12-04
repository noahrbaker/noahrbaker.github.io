import { describe, expect, it } from 'vitest';
import { fromDagitty, toDagitty } from './dagitty';
import { analyze } from './graph';
import { PRESETS } from '../presets';

describe('DAGitty import and export', () => {
  it('round-trips every preset with the same structure, roles and analysis', () => {
    for (const p of PRESETS.filter((x) => x.dag.nodes.length)) {
      const code = toDagitty(p.dag, p.spec);
      const r = fromDagitty(code);
      if (!r.ok) throw new Error(`${p.id}: ${r.error}`);
      const lab = (d: typeof p.dag, id: string | null) => d.nodes.find((n) => n.id === id)?.label;
      expect(lab(r.dag, r.dag.exposure)).toBe(lab(p.dag, p.dag.exposure));
      expect(lab(r.dag, r.dag.outcome)).toBe(lab(p.dag, p.dag.outcome));
      const edges = (d: typeof p.dag) => d.edges.map((e) => `${lab(d, e.from)}>${lab(d, e.to)}`).sort();
      expect(edges(r.dag)).toEqual(edges(p.dag));
      expect(r.dag.nodes.filter((n) => n.unobserved).map((n) => n.label).sort())
        .toEqual(p.dag.nodes.filter((n) => n.unobserved).map((n) => n.label).sort());
      const a0 = analyze(p.dag, p.spec.adjust, p.spec.selectOn);
      const a1 = analyze(r.dag, r.spec.adjust, r.spec.selectOn);
      expect(a1.valid).toBe(a0.valid);
      expect(a1.paths.length).toBe(a0.paths.length);
    }
  });

  it('reads code pasted from dagitty.net, including groups, chains and comments', () => {
    const code = `dag {
      bb="0,0,1,1"
      "smoking status" [exposure,pos="0.1,0.5"]
      cancer [outcome,pos="0.9,0.5"]
      age [adjusted,pos="0.5,0.1"]
      genes [latent,pos="0.5,0.9"]
      age -> {"smoking status" cancer}
      genes -> "smoking status" -> cancer   # a chain
      genes -> cancer
    }`;
    const r = fromDagitty(code);
    if (!r.ok) throw new Error(r.error);
    expect(r.dag.nodes.map((n) => n.label)).toEqual(['smoking status', 'cancer', 'age', 'genes']);
    expect(r.dag.edges).toHaveLength(5);
    expect(r.spec.adjust).toHaveLength(1);
    const a = analyze(r.dag, r.spec.adjust, r.spec.selectOn);
    expect(a.valid).toBe(false); // genes is unmeasured and confounds
    for (const n of r.dag.nodes) {
      expect(n.x).toBeGreaterThanOrEqual(0); expect(n.x).toBeLessThanOrEqual(600);
      expect(n.y).toBeGreaterThanOrEqual(0); expect(n.y).toBeLessThanOrEqual(360);
    }
  });

  it('turns a bidirected arc into an unmeasured common cause and lays out nodes without positions', () => {
    const r = fromDagitty('dag { A [exposure] Y [outcome] A -> Y A <-> Y }');
    if (!r.ok) throw new Error(r.error);
    const u = r.dag.nodes.find((n) => n.unobserved)!;
    expect(u.label).toBe('U_A_Y');
    expect(r.dag.edges.filter((e) => e.from === u.id)).toHaveLength(2);
    expect(new Set(r.dag.nodes.map((n) => `${n.x},${n.y}`)).size).toBe(3);
  });

  it('rejects cycles, undirected edges and non-DAG models with a clear message', () => {
    expect(fromDagitty('dag { A -> B -> A }')).toMatchObject({ ok: false });
    expect(fromDagitty('dag { A -- B }')).toMatchObject({ ok: false });
    expect(fromDagitty('pdag { A -> B }')).toMatchObject({ ok: false });
    expect(fromDagitty('dag { A [exposure')).toMatchObject({ ok: false });
    expect(fromDagitty('')).toMatchObject({ ok: false });
  });
  it('imported names lose quotes and backslashes, and stay unique', () => {
    const r = fromDagitty('dag { "a\\"b" [exposure] "ab" "my var" Y [outcome] "a\\"b" -> Y "ab" -> Y "my var" -> Y }');
    if (!r.ok) throw new Error(r.error);
    expect(r.dag.nodes.map((n) => n.label)).toEqual(['ab', 'ab_', 'my var', 'Y']);
    expect(r.notes.some((n) => n.startsWith('Renamed a"b to ab, ab to ab_:'))).toBe(true);
    expect(fromDagitty(toDagitty(r.dag, r.spec)).ok).toBe(true);
  });
});
