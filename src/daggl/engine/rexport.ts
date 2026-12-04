/**
 * R script for the diagram, using the dagitty package (Textor et al. 2016) for graphical
 * analysis and ggdag for plotting. DAGgl's own results are written as comments to compare.
 */
import { toDagitty } from './dagitty';
import { analyze } from './graph';
import { optimalSet } from './covariates';
import { impliedIndependencies } from './implications';
import type { AnalysisSpec, Dag } from './types';

export function toR(dag: Dag, spec: AnalysisSpec): string {
  const lab = (id: string) => dag.nodes.find((n) => n.id === id)?.label ?? id;
  const code = toDagitty(dag, spec).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const an = analyze(dag, spec.adjust, spec.selectOn);
  const o = optimalSet(dag, spec.selectOn);
  const imp = impliedIndependencies(dag).list;
  const set = (s: string[]) => `{ ${s.map(lab).join(', ')} }`;
  const q = (s: string) => JSON.stringify(s);
  return `# DAGgl export: graphical analysis in R with dagitty and ggdag.
# install.packages(c("dagitty", "ggdag"))
library(dagitty)
library(ggdag)

g <- dagitty('${code}')

# Minimal sufficient adjustment sets for the total effect.
# DAGgl found: ${an.minimalSets.length ? an.minimalSets.map(set).join('  ') : 'none'}
adjustmentSets(g, type = "minimal", effect = "total")

# Is the adjustment set used in DAGgl sufficient? DAGgl says: ${an.valid ? 'yes' : 'no'}
isAdjustmentSet(g, ${spec.adjust.length ? `c(${spec.adjust.map((z) => q(lab(z))).join(', ')})` : 'character(0)'})
${o.set ? `\n# Optimal adjustment set (Henckel, Perkovic & Maathuis 2022). DAGgl found: ${set(o.set)}${o.unmeasured.length ? ' (contains unmeasured variables)' : ''}\n# pcalg::optAdjSet() computes it from an adjacency matrix.\n` : ''}
# Testable implications. DAGgl lists ${imp.length}.
impliedConditionalIndependencies(g)

# Test them against your data (a data frame with these column names):
# For binary variables use type = "cis.chisq"; "cis" assumes linear relations; "cis.loess" is nonparametric.
# localTests(g, data = your_data, type = "cis.chisq")

# Plot
ggdag_status(g) + theme_dag()
ggdag_adjustment_set(g, shadow = TRUE) + theme_dag()
`;
}
