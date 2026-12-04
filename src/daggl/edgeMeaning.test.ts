import { expect, it } from 'vitest';
import { edgeMeaning } from './edgeMeaning';
import type { DagNode, NodeKind } from './engine/types';

const n = (label: string, kind: NodeKind): DagNode => ({ id: label, label, kind, x: 0, y: 0, base: 0.3, noiseSd: 1, unobserved: false });

it('arrow meaning reflects the types of both ends', () => {
  const w = Math.log(2);
  expect(edgeMeaning(n('L', 'binary'), n('Y', 'binary'), w).short).toBe('OR 2.0');
  expect(edgeMeaning(n('L', 'continuous'), n('Y', 'binary'), w).short).toBe('OR 2.0 per unit');
  expect(edgeMeaning(n('L', 'binary'), n('Y', 'continuous'), 0.5).short).toBe('MD 0.50');
  expect(edgeMeaning(n('L', 'continuous'), n('Y', 'continuous'), -0.5).short).toBe('β −0.50');
  expect(edgeMeaning(n('L', 'binary'), n('Y', 'binary'), w).ratio).toBe(true);
  expect(edgeMeaning(n('L', 'binary'), n('Y', 'continuous'), w).ratio).toBe(false);
});

it('arrow meaning follows the scale chosen for a binary child', () => {
  const rr = { ...n('Y', 'binary'), scale: 'RR' as const };
  const rd = { ...n('Y', 'binary'), scale: 'RD' as const };
  expect(edgeMeaning(n('L', 'binary'), rr, Math.log(3)).short).toBe('RR 3.0');
  expect(edgeMeaning(n('L', 'continuous'), rr, Math.log(1.5)).short).toBe('RR 1.5 per unit');
  expect(edgeMeaning(n('L', 'binary'), rd, 0.1).short).toBe('RD 0.10');
  expect(edgeMeaning(n('L', 'binary'), rd, -0.05).short).toBe('RD −0.05');
  expect(edgeMeaning(n('L', 'binary'), rd, 0.1).ratio).toBe(false);
});
