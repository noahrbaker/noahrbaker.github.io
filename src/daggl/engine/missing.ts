import { descendants, dSeparated, indexGraph, type GraphIndex } from './graph';
import { dSeparatedSets } from './covariates';
/**
 * Missing data as part of the causal diagram (a missingness graph; Mohan, Pearl & Tian 2013;
 * Daniel et al. 2012). An observation indicator R_X is a binary node that equals 1 when X is
 * recorded. Its causes are the missingness mechanism. An analysis that uses X keeps only the
 * people with R_X = 1 (complete cases), so the graph engine treats R_X as selection.
 *
 * Mechanism, read from R_X's causes (graphical analogues of Rubin 1976):
 *   MCAR: R_X has no causes.
 *   MAR:  every cause of R_X is recorded for everyone (measured, with no missingness itself).
 *   MNAR: some cause of R_X is X itself, unmeasured, or itself sometimes missing.
 * Weighting complete cases by 1 / P(complete | W) recovers the full-data analysis when W is
 * recorded for everyone and the indicators are independent of the analysis variables given W
 * (inverse probability of observation weighting; Seaman & White 2013). R's recorded causes are
 * such a W when R has no unrecorded cause; otherwise other recorded variables may be needed.
 */
import type { AnalysisSpec, Dag, DagNode } from './types';

export const isMissingness = (n: DagNode) => !!n.missingOf;

/** Observation indicators whose variable the analysis uses (exposure, outcome or adjustment set). */
export function activeMissing(dag: Dag, spec: AnalysisSpec): DagNode[] {
  const used = new Set([dag.exposure, dag.outcome, ...spec.adjust].filter(Boolean) as string[]);
  return dag.nodes.filter((n) => n.missingOf && used.has(n.missingOf));
}

/** The analysis spec with complete-case restriction added. */
export function effectiveSpec(dag: Dag, spec: AnalysisSpec): AnalysisSpec {
  const R = activeMissing(dag, spec).map((n) => n.id).filter((id) => !spec.selectOn.includes(id));
  return R.length ? { ...spec, selectOn: [...spec.selectOn, ...R] } : spec;
}

export type Mechanism = 'MCAR' | 'MAR' | 'MNAR';

export function mechanism(dag: Dag, r: DagNode): { kind: Mechanism; why: string } {
  const lab = (id: string) => dag.nodes.find((n) => n.id === id)?.label ?? id;
  const x = r.missingOf!;
  const g = indexGraph(dag);
  const others = dag.nodes.filter((n) => n.id !== r.id && !n.missingOf && (!n.unobserved || n.id === x)).map((n) => n.id);
  const pa = dag.edges.filter((e) => e.to === r.id).map((e) => e.from);
  if (pa.includes(x)) return { kind: 'MNAR', why: `Whether ${lab(x)} is recorded depends on ${lab(x)} itself.` };
  if (others.every((v) => dSeparated(g, r.id, v, new Set())))
    return { kind: 'MCAR', why: pa.length ? `Whether ${lab(x)} is recorded depends only on things unrelated to every variable in the analysis.` : `Whether ${lab(x)} is recorded does not depend on anything in the diagram.` };
  // MAR: R ⫫ X given the variables recorded for everyone (measured, never missing, not descendants of R).
  const descR = descendants(g, r.id);
  const recorded = dag.nodes.filter((n) => n.id !== x && n.id !== r.id && !n.unobserved && !n.missingOf && !descR.has(n.id) && !dag.nodes.some((m) => m.missingOf === n.id)).map((n) => n.id);
  if (dSeparated(g, r.id, x, new Set(recorded))) {
    // Name a small set that does the separating: R's recorded causes first, then others as needed.
    const used = pruneSeparator(g, new Set([r.id]), new Set([x]), recorded, pa);
    const names = used.map(lab);
    const list = names.length > 2 ? `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}` : names.join(' and ');
    return { kind: 'MAR', why: `Given ${list}, which ${used.length > 1 ? 'are' : 'is'} recorded for everyone, whether ${lab(x)} is recorded does not depend on ${lab(x)}.` };
  }
  const hidden = pa.filter((p) => dag.nodes.find((n) => n.id === p)!.unobserved);
  const missing = pa.filter((p) => dag.nodes.some((n) => n.missingOf === p));
  const why = hidden.length ? `depends on the unmeasured ${hidden.map(lab).join(', ')}, which is related to ${lab(x)}`
    : missing.length ? `depends on ${missing.map(lab).join(', ')}, which is itself sometimes missing and related to ${lab(x)}`
    : `is related to ${lab(x)} even given the variables recorded for everyone`;
  return { kind: 'MNAR', why: `Whether ${lab(x)} is recorded ${why}.` };
}

/**
 * Drop variables from a separating set while X and Y stay d-separated, trying the ones not in
 * `prefer` first, so that the result keeps the preferred variables (R's own causes) when it can.
 */
function pruneSeparator(g: GraphIndex, X: Set<string>, Y: Set<string>, cand: string[], prefer: string[]): string[] {
  let keep = cand.filter((v) => !Y.has(v));
  const order = [...keep.filter((v) => !prefer.includes(v)), ...keep.filter((v) => prefer.includes(v))];
  for (const v of order) {
    const trial = keep.filter((w) => w !== v);
    if (dSeparatedSets(g, X, Y, new Set(trial))) keep = trial;
  }
  return keep;
}

/**
 * Covariates W for the model of P(complete | W): variables recorded for everyone given which the
 * active indicators are independent of the analysis variables (exposure, outcome, adjustment set).
 * R's recorded causes when they suffice; otherwise a small set of recorded variables that does.
 * `sufficient` is false when no recorded set suffices, so the weights cannot remove the bias.
 */
export function observationCovariates(dag: Dag, spec: AnalysisSpec): { W: string[]; sufficient: boolean } | null {
  const R = activeMissing(dag, spec);
  if (!R.length) return null;
  const g = indexGraph(dag);
  const Rset = new Set(R.map((r) => r.id));
  const descR = new Set(R.flatMap((r) => [...descendants(g, r.id)]));
  const recorded = (id: string) => {
    const n = dag.nodes.find((v) => v.id === id)!;
    return !n.unobserved && !n.missingOf && !descR.has(id) && !dag.nodes.some((m) => m.missingOf === id);
  };
  const analysis = [dag.exposure!, dag.outcome!, ...spec.adjust];
  const parents = [...new Set(dag.edges.filter((e) => Rset.has(e.to) && recorded(e.from)).map((e) => e.from))];
  const separates = (W: string[]) => dSeparatedSets(g, Rset, new Set(analysis.filter((v) => !W.includes(v))), new Set(W));
  if (separates(parents)) return { W: parents, sufficient: true };
  const all = dag.nodes.map((n) => n.id).filter((id) => !Rset.has(id) && recorded(id));
  if (!separates(all)) return { W: parents, sufficient: false };
  // Prune, keeping R's recorded causes where possible.
  let W = [...all];
  for (const v of [...all.filter((v) => !parents.includes(v)), ...parents]) {
    const trial = W.filter((w) => w !== v);
    if (separates(trial)) W = trial;
  }
  return { W, sufficient: true };
}
