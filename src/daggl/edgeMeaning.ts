import type { DagNode } from './engine/types';
import { scaleOf } from './engine/scales';

export function fmtOR(x: number): string {
  if (x >= 10) return x.toFixed(1);
  if (x >= 1) return x.toFixed(2).replace(/0$/, '');
  return x.toFixed(2);
}
const signed = (v: number) => `${v >= 0 ? '' : '−'}${Math.abs(v).toFixed(2)}`;

/**
 * What an arrow's coefficient means depends on both ends: the child fixes the scale
 * (odds ratio, risk ratio or risk difference for a binary child, mean difference or
 * slope for a continuous one) and the parent fixes the contrast (1 vs 0 for a binary
 * parent, per unit otherwise).
 */
export function edgeMeaning(parent: DagNode, child: DagNode, weight: number) {
  const P = parent.label, C = child.label;
  if (child.measures === parent.id) {
    if (child.kind === 'binary') {
      const sp = 1 - child.base, se = child.base + weight;
      return { short: `Se ${se.toFixed(2)} · Sp ${sp.toFixed(2)}`, label: 'Measurement', ratio: false,
        hint: `${C} measures ${P}: sensitivity P(${C} = 1 | ${P} = 1) = ${se.toFixed(2)}, specificity P(${C} = 0 | ${P} = 0) = ${sp.toFixed(2)}` };
    }
    return { short: `error SD ${+child.noiseSd.toFixed(2)}`, label: 'Measurement', ratio: false,
      hint: `${C} = ${P} + measurement error with SD ${+child.noiseSd.toFixed(2)}` };
  }
  const perUnit = parent.kind !== 'binary';
  const contrast = perUnit ? `per 1-unit increase in ${P}` : `comparing ${P} = 1 with ${P} = 0`;
  const unit = perUnit ? ' per unit' : '';
  if (child.kind === 'binary') {
    const scale = scaleOf(child);
    if (scale === 'OR') {
      return { short: `OR ${fmtOR(Math.exp(weight))}${unit}`, label: `Odds ratio${unit}`, ratio: true,
        hint: `Odds ratio for ${C} = 1, ${contrast}, holding ${C}'s other causes fixed` };
    }
    if (scale === 'RR') {
      return { short: `RR ${fmtOR(Math.exp(weight))}${unit}`, label: `Risk ratio${unit}`, ratio: true,
        hint: `Risk ratio for ${C} = 1, ${contrast}, holding ${C}'s other causes fixed` };
    }
    return { short: `RD ${signed(weight)}${unit}`, label: `Risk difference${unit}`, ratio: false,
      hint: `Difference in the risk of ${C} = 1, ${contrast}, holding ${C}'s other causes fixed` };
  }
  return perUnit
    ? { short: `β ${signed(weight)}`, label: 'Slope β', ratio: false,
        hint: `Change in the mean of ${C} per 1-unit increase in ${P}, holding ${C}'s other causes fixed` }
    : { short: `MD ${signed(weight)}`, label: 'Mean difference', ratio: false,
        hint: `Difference in the mean of ${C}, comparing ${P} = 1 with ${P} = 0, holding ${C}'s other causes fixed` };
}
