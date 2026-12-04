import type { AnalysisSpec, Dag, DagNode, NodeKind, SimConfig } from './engine/types';

export type Level = 'Start' | 'Foundations' | 'Intermediate' | 'Advanced';

export interface Preset {
  id: string;
  title: string;
  level: Level;
  /** One-line hook shown in the scenario picker. */
  summary: string;
  /** Paragraphs; `[@key]` or `[@key1; @key2]` render as citations. */
  body: string[];
  tryThis: string[];
  dag: Dag;
  spec: AnalysisSpec;
  /** Simulation settings this scenario needs (for example a larger sample). */
  cfg?: Partial<SimConfig>;
}

const ln = Math.log;
let edgeCounter = 0;
function node(id: string, x: number, y: number, kind: NodeKind, base: number, opts: Partial<DagNode> = {}): DagNode {
  return { id, label: id, x, y, kind, base, noiseSd: 1, unobserved: false, ...opts };
}
function edge(from: string, to: string, weight: number) {
  return { id: `e${++edgeCounter}`, from, to, weight };
}

export const PRESETS: Preset[] = [
  {
    id: 'confounding',
    title: 'Confounding',
    level: 'Foundations',
    summary: 'A common cause opens a back-door path.',
    body: [
      'L causes both the exposure A and the outcome Y, so the non-causal path A ← L → Y is open and the crude association mixes the causal effect with confounding [@greenland1999dag; @hernan2020].',
      'Adjusting for L blocks the back-door path and satisfies the back-door criterion, so the effect is identified by standardization, inverse probability weighting, or their doubly robust combination [@pearl2009; @robins2000; @bang2005].',
      'The arrow into A is a risk ratio (people with L = 1 are three times as likely to be exposed), and the arrows into Y are odds ratios. Select a variable to change the scale of the arrows into it [@hernan2020].',
    ],
    tryThis: [
      'Run the simulation with no adjustment and note the bias of the crude estimate.',
      'Select L and tick "Adjust for". Re-run: g-computation, IPTW and AIPW should all center on the true marginal effect.',
      'Switch the results scale to OR and compare the Regression row, which targets the conditional OR, with the marginal OR: they are different estimands (see the non-collapsibility scenario).',
    ],
    dag: {
      nodes: [node('L', 300, 70, 'binary', 0.4), node('A', 130, 260, 'binary', 0.2, { scale: 'RR' }), node('Y', 470, 260, 'binary', 0.1)],
      edges: [edge('L', 'A', ln(3)), edge('L', 'Y', ln(3)), edge('A', 'Y', ln(1.5))],
      exposure: 'A', outcome: 'Y',
    },
    spec: { adjust: [], selectOn: [] },
  },
  {
    id: 'mediator',
    title: 'Mediator (overadjustment)',
    level: 'Foundations',
    summary: 'Adjusting for an intermediate blocks part of the effect.',
    body: [
      'M lies on the causal path A → M → Y. The total effect of A includes the part transmitted through M.',
      'Adjusting for M blocks that path, so the adjusted estimate no longer targets the total effect. This is a form of overadjustment bias [@schisterman2009]. Estimating direct effects is a different question with its own, stronger identification conditions [@hernan2020].',
      'Here the arrow into M is a risk ratio and the arrows into Y are risk differences, so the effects add on the risk scale: the total RD is 0.05 directly plus 0.20 × (0.60 − 0.20) through M, or 0.13.',
    ],
    tryThis: [
      'Run with no adjustment: here the crude contrast is unbiased because there is no confounding.',
      'Adjust for M and view the RD scale: IPTW and AIPW move to the direct effect A → Y (RD 0.05). g-computation with main-effects models converges to 0.045, because a logistic model is misspecified for these additive arrows; choose saturated models under Advanced and it converges to 0.05 too.',
    ],
    dag: {
      nodes: [node('A', 110, 240, 'binary', 0.3), node('M', 300, 90, 'binary', 0.2, { scale: 'RR' }), node('Y', 490, 240, 'binary', 0.1, { scale: 'RD' })],
      edges: [edge('A', 'M', ln(3)), edge('M', 'Y', 0.2), edge('A', 'Y', 0.05)],
      exposure: 'A', outcome: 'Y',
    },
    spec: { adjust: [], selectOn: [] },
  },
  {
    id: 'selection',
    title: 'Selection on a common effect (Berkson\'s bias)',
    level: 'Foundations',
    summary: 'Restricting to S = 1 creates an association under the null.',
    body: [
      'Both A and Y affect whether a person enters the study (S). Analyzing only S = 1 conditions on a collider and opens the path A → S ← Y [@hernan2004].',
      'Berkson described this for hospital patients: two diseases that are independent in the population become associated among people admitted for either one [@berkson1946; @westreich2012].',
      'In this scenario A has no effect on Y at all (the A → Y edge is absent), yet every estimator applied to the selected sample shows an association. No adjustment for measured covariates can fix this, because the bias is created by the sampling itself [@hernan2004; @elwert2014].',
    ],
    tryThis: [
      'Run as-is and look at the estimates under the null.',
      'Select S and untick "Restrict to S = 1"; re-run to see the bias vanish.',
      'Weaken A → S or Y → S to see how bias scales with the strength of selection.',
    ],
    dag: {
      nodes: [node('A', 120, 110, 'binary', 0.3), node('Y', 480, 110, 'binary', 0.15), node('S', 300, 290, 'binary', 0.2)],
      edges: [edge('A', 'S', ln(4)), edge('Y', 'S', ln(4))],
      exposure: 'A', outcome: 'Y',
    },
    spec: { adjust: [], selectOn: ['S'] },
  },
  {
    id: 'noncollapse',
    title: 'Non-collapsibility of the OR',
    level: 'Intermediate',
    summary: 'No confounding, yet adjusted OR ≠ crude OR.',
    body: [
      'A is randomized (it has no parents) and L is a strong risk factor for Y. There is no confounding, so the crude contrast is unbiased for the marginal effect.',
      'Adjusting for L nonetheless moves the odds ratio away from the marginal OR, because the OR is non-collapsible: the conditional OR given L and the marginal OR are different estimands even without confounding [@greenland1999collapse]. The risk difference does not behave this way here.',
      'DAGgl therefore reports the logistic regression coefficient against its own target, the conditional OR it would estimate in a randomized trial of the same population, while g-computation, IPTW and AIPW target the marginal OR.',
    ],
    tryThis: [
      'Run without adjustment, then adjust for L, and view the OR scale. Compare the Regression row, which targets the conditional OR, with the g-comp row, which targets the marginal OR.',
      'Increase the L → Y odds ratio: the gap between conditional and marginal OR widens.',
      'Switch the results scale to RD: adjusted and crude estimates agree in expectation.',
      'Select Y and change its arrows to RD. On the risk difference scale the effect is collapsible, so the true marginal RD now equals the RD on the A → Y arrow.',
    ],
    dag: {
      nodes: [node('L', 300, 70, 'binary', 0.5), node('A', 130, 260, 'binary', 0.5), node('Y', 470, 260, 'binary', 0.2)],
      edges: [edge('L', 'Y', ln(10)), edge('A', 'Y', ln(3))],
      exposure: 'A', outcome: 'Y',
    },
    spec: { adjust: [], selectOn: [] },
  },
  {
    id: 'mbias',
    title: 'M-bias',
    level: 'Intermediate',
    summary: 'A pre-exposure covariate that should not be adjusted for.',
    body: [
      'C precedes the exposure and is associated with both A and Y, so traditional confounder-selection rules would adjust for it. But C is a collider on A ← U1 → C ← U2 → Y, a path that is closed until we condition on C [@greenland2003; @cole2010].',
      'The magnitude of M-bias is often small relative to confounding bias in realistic settings [@liu2012; @ding2015]. Pragmatic rules that adjust only for pre-exposure causes of the exposure or outcome would exclude C here [@vanderweele2019].',
    ],
    tryThis: [
      'Run with no adjustment (unbiased here), then adjust for C.',
      'Weaken the U1 → C and U2 → C arrows. The arrows here are strong so that the bias is easy to see; with weaker ones it shrinks quickly, which is why M-bias is often small in practice.',
      'Select U1 and untick "Unmeasured". The empty set is still the only minimal set, but {C, U1} is now sufficient too: adjusting for U1 blocks the path that adjusting for C opens.',
    ],
    dag: {
      nodes: [
        node('U1', 110, 70, 'continuous', 0, { unobserved: true }),
        node('U2', 490, 70, 'continuous', 0, { unobserved: true }),
        node('C', 300, 150, 'binary', 0.3),
        node('A', 110, 290, 'binary', 0.3),
        node('Y', 490, 290, 'binary', 0.15),
      ],
      edges: [edge('U1', 'A', 1), edge('U1', 'C', 2), edge('U2', 'C', 2), edge('U2', 'Y', 1), edge('A', 'Y', ln(1.5))],
      exposure: 'A', outcome: 'Y',
    },
    spec: { adjust: [], selectOn: [] },
  },
  {
    id: 'butterfly',
    title: 'Butterfly bias',
    level: 'Advanced',
    summary: 'A covariate that is both confounder and collider.',
    body: [
      'C confounds A and Y (A ← C → Y) and is also a collider on A ← U1 → C ← U2 → Y. Adjusting for C closes one path and opens the other; with U1 and U2 unmeasured there is no valid adjustment set [@ding2015].',
      'Ding and Miratrix show that in many settings adjusting for C yields less bias than not adjusting, but the answer depends on the relative strength of the paths [@ding2015]. Use the edge strengths to explore when each strategy wins.',
    ],
    tryThis: [
      'Compare bias with and without adjusting for C.',
      'Weaken C → A and C → Y; strengthen U1 → C and U2 → C. When does adjustment start to hurt?',
    ],
    dag: {
      nodes: [
        node('U1', 110, 60, 'continuous', 0, { unobserved: true }),
        node('U2', 490, 60, 'continuous', 0, { unobserved: true }),
        node('C', 300, 160, 'binary', 0.3),
        node('A', 110, 300, 'binary', 0.3),
        node('Y', 490, 300, 'binary', 0.15),
      ],
      edges: [
        edge('U1', 'A', 1), edge('U1', 'C', 1.5), edge('U2', 'C', 1.5), edge('U2', 'Y', 1),
        edge('C', 'A', ln(2)), edge('C', 'Y', ln(2)), edge('A', 'Y', ln(1.5)),
      ],
      exposure: 'A', outcome: 'Y',
    },
    spec: { adjust: [], selectOn: [] },
  },
  {
    id: 'amplification',
    title: 'Bias amplification by an instrument',
    level: 'Advanced',
    summary: 'Adjusting for a cause of exposure only can make things worse.',
    body: [
      'Z affects Y only through A (an instrument), and U is an unmeasured confounder. Adjusting for Z cannot remove confounding by U, and in linear models it always amplifies the residual bias [@pearl2010amp].',
      'Simulation studies in epidemiologic settings find the same direction of effect, typically of modest size unless the instrument is strong, together with a loss of precision [@myers2011]. Pre-exposure variables that affect only the exposure are therefore poor adjustment candidates [@vanderweele2019].',
      'This scenario uses a continuous outcome (mean-difference scale). Because the exposure is binary, Pearl\'s linear result holds only approximately here. U has a uniform distribution; select it to try other shapes.',
    ],
    tryThis: [
      'Run with no adjustment, then adjust for Z: bias grows, and in Advanced mode the empirical SE is larger.',
      'Make Z → A stronger. The bias with Z adjusted stays near the same value, but the bias without adjustment falls, so the extra bias from adjusting for Z grows.',
      'Set the U edges to 0: adjusting for Z then costs only precision.',
    ],
    dag: {
      nodes: [
        node('Z', 90, 170, 'binary', 0.5),
        node('U', 380, 50, 'continuous', 0, { unobserved: true, dist: 'uniform' }),
        node('A', 230, 270, 'binary', 0.2),
        node('Y', 510, 270, 'continuous', 0),
      ],
      edges: [edge('Z', 'A', 2.5), edge('U', 'A', 1), edge('U', 'Y', 1), edge('A', 'Y', 1)],
      exposure: 'A', outcome: 'Y',
    },
    spec: { adjust: [], selectOn: [] },
  },
  {
    id: 'positivity',
    title: 'Near-positivity violations',
    level: 'Advanced',
    summary: 'A very strong cause of exposure gives extreme weights.',
    body: [
      'L is a very strong determinant of exposure, so some people have propensity scores near 0 or 1. The effect is identified in principle, but the data contain little information about some strata. This is a near-violation of positivity [@westreich2010; @petersen2012].',
      'IPTW is especially sensitive: a few individuals receive very large weights, inflating variance and finite-sample bias. Weight truncation trades bias for variance [@cole2008]; outcome-model-based methods extrapolate instead [@petersen2012]. Check the weight diagnostics (Advanced mode) after running.',
    ],
    tryThis: [
      'Switch to Advanced mode, run with L adjusted, and read the maximum weight and effective sample size under Weight diagnostics.',
      'Set IPTW weight truncation to 1% or 5%. It applies to IPTW only: its SE falls, but its bias grows several-fold, while AIPW does not change.',
      'Reduce the L → A coefficient to restore overlap.',
      'Select L and change its distribution, then compare the maximum weight and the IPTW bias. The shape of L matters as well as the strength of L → A: with a right-skewed L the maximum weight is lower. A lower maximum weight does not by itself mean less bias, so read both.',
    ],
    dag: {
      nodes: [node('L', 300, 70, 'continuous', 0), node('A', 130, 260, 'binary', 0.3), node('Y', 470, 260, 'binary', 0.15)],
      edges: [edge('L', 'A', 3), edge('L', 'Y', 1), edge('A', 'Y', ln(2))],
      exposure: 'A', outcome: 'Y',
    },
    spec: { adjust: ['L'], selectOn: [] },
  },
  {
    id: 'modification',
    title: 'Effect modification depends on the scale',
    level: 'Intermediate',
    summary: 'The same data show modification on one scale and none on another.',
    body: [
      'Effect modification means the effect of A differs across levels of another variable. Whether it is present depends on the scale. Here the arrows into Y are risk differences that add up, so the risk difference for A is 0.10 when L = 0 and when L = 1. The risk ratio is 2.0 when L = 0 and 1.25 when L = 1, because the baseline risk differs [@vanderweele2014interaction].',
      'The additive scale shows how many cases an intervention would prevent in each group, which is why it is often the more relevant one for public health. Reporting effects on both scales lets readers judge modification on each [@knol2012].',
    ],
    tryThis: [
      'Run and read the table of effects within L = 0 and L = 1 under the true effect.',
      'Select Y and switch its arrows to OR. The odds ratio is now the same in both levels of L, and the risk difference differs.',
      'Switch Y back to RD, add an interaction between A and L, and set it to 0.1. The risk difference is now 0.1 when L = 0 and 0.2 when L = 1.',
      'Reload the scenario and read the Working models note: a logistic outcome model is misspecified for additive arrows, so g-computation converges to an RD of 0.095 instead of 0.100. The bias is small, so it shows clearly only with many replicates. Choose saturated models under Advanced and it disappears.',
    ],
    dag: {
      nodes: [node('L', 300, 70, 'binary', 0.5), node('A', 130, 260, 'binary', 0.2), node('Y', 470, 260, 'binary', 0.1, { scale: 'RD' })],
      edges: [edge('L', 'A', ln(2)), edge('L', 'Y', 0.3), edge('A', 'Y', 0.1)],
      exposure: 'A', outcome: 'Y',
    },
    spec: { adjust: ['L'], selectOn: [], modifier: 'L' },
  },
  {
    id: 'mismeasured',
    title: 'Mismeasured confounder',
    level: 'Intermediate',
    summary: 'Adjusting for an error-prone measure leaves residual confounding.',
    body: [
      'L confounds A and Y, but the analyst only has L*, a version of L recorded with error: sensitivity 0.80 and specificity 0.90. In the diagram L is unmeasured and L* is its child, so adjusting for L* does not block the back-door path through L [@hernan2009measurement].',
      'Adjusting for L* removes part of the confounding. Here the adjusted risk ratio converges to about 1.60, between the crude 1.82 and the true 1.37. Partial control like this is typical of a nondifferentially misclassified confounder [@greenland1980].',
    ],
    tryThis: [
      'Run and compare the crude and adjusted estimates with the truth.',
      'Select L* and set sensitivity and specificity to 1. The bias disappears.',
      'Set both to 0.5. L* is then unrelated to L, and adjustment changes nothing.',
      'Select any measured variable in another scenario and use "Add a mismeasured version" to see how measurement error changes that analysis.',
    ],
    dag: {
      nodes: [
        node('L', 300, 60, 'binary', 0.4, { unobserved: true }),
        node('L*', 470, 110, 'binary', 0.1, { scale: 'RD', measures: 'L' }),
        node('A', 130, 270, 'binary', 0.2),
        node('Y', 470, 270, 'binary', 0.1),
      ],
      edges: [edge('L', 'L*', 0.7), edge('L', 'A', ln(4)), edge('L', 'Y', ln(3)), edge('A', 'Y', ln(1.5))],
      exposure: 'A', outcome: 'Y',
    },
    spec: { adjust: ['L*'], selectOn: [] },
  },
  {
    id: 'simpson',
    title: 'Simpson\'s paradox',
    level: 'Foundations',
    summary: 'The crude association and the adjusted one point in opposite directions.',
    body: [
      'Here A lowers the risk of Y (the true risk ratio is 0.72), but people with L = 1 are both far more likely to be exposed and far more likely to have Y. The crude risk ratio is 1.60, so the unadjusted data say A is harmful.',
      'Within each level of L the association reverses. Which answer is right is not a statistical question: it depends on the causal structure. Here L is a common cause, so the adjusted estimate is the causal one. If L were instead affected by A, the crude estimate would be the causal one [@hernan2011simpson].',
    ],
    tryThis: [
      'Run with no adjustment, then adjust for L.',
      'Reverse the arrow between L and A, so that L becomes a mediator. The Adjustment set card now flags adjusting for L as overadjustment, and the only minimal set is empty.',
    ],
    dag: {
      nodes: [node('L', 300, 70, 'binary', 0.5), node('A', 130, 260, 'binary', 0.1), node('Y', 470, 260, 'binary', 0.1)],
      edges: [edge('L', 'A', ln(20)), edge('L', 'Y', ln(8)), edge('A', 'Y', ln(0.6))],
      exposure: 'A', outcome: 'Y',
    },
    spec: { adjust: [], selectOn: [] },
  },
  {
    id: 'birthweight',
    title: 'The birth-weight paradox',
    level: 'Intermediate',
    summary: 'Among low-birth-weight infants, maternal smoking looks protective.',
    body: [
      'Maternal smoking raises the risk of low birth weight (LBW) and of infant death. Among LBW infants, however, those of smokers die less often. Hernández-Díaz and colleagues showed how conditioning on birth weight can produce this: LBW is a collider between smoking and other causes of LBW, such as birth defects (U here), that also raise mortality [@hernandezdiaz2006].',
      'Among LBW infants, a smoker\'s baby is more likely to be small because of smoking, and a nonsmoker\'s baby more likely because of U, which is far more lethal. In this model the true risk ratio for death is 1.59, but the risk ratio among LBW infants is 0.79. The obesity paradox in people with cardiovascular disease has the same structure [@banack2014].',
    ],
    tryThis: [
      'Run as is: the analysis is restricted to LBW = 1, and every estimator finds smoking protective.',
      'Select LBW and untick "Restrict to LBW = 1". The estimates move to the true harmful effect.',
      'Tick "Restrict to LBW = 1" again and open Diagnostics: the bias comes from the path Smoking → LBW ← U → Death.',
      'With the restriction on, set the U → Death arrow to 1 (no effect). The paradox disappears: among LBW infants the risk ratio is now 1.43, the direct effect of smoking with birth weight held at low.',
    ],
    dag: {
      nodes: [
        node('Smoking', 110, 250, 'binary', 0.3),
        node('LBW', 300, 120, 'binary', 0.04),
        node('U', 470, 40, 'binary', 0.05, { unobserved: true }),
        node('Death', 490, 250, 'binary', 0.02),
      ],
      edges: [edge('Smoking', 'LBW', ln(4)), edge('U', 'LBW', ln(50)), edge('Smoking', 'Death', ln(1.5)), edge('U', 'Death', ln(20)), edge('LBW', 'Death', ln(5))],
      exposure: 'Smoking', outcome: 'Death',
    },
    spec: { adjust: [], selectOn: ['LBW'] },
    cfg: { n: 5000 },
  },
  {
    id: 'table2',
    title: 'The Table 2 fallacy',
    level: 'Intermediate',
    summary: 'One model, one causal coefficient: the others mean something else.',
    body: [
      'The question is the effect of HIV infection on stroke. Age and smoking confound it, so the model adjusts for both. Smoking also raises the risk of HIV, and age affects both smoking and HIV [@westreich2013].',
      'The coefficient of HIV estimates its effect. The coefficient of smoking does not estimate the effect of smoking: the model holds HIV fixed, and HIV lies on a causal path from smoking to stroke, so it estimates only the part of the effect of smoking that does not pass through HIV. The same holds for age. Presenting all three as effects in one table is the Table 2 fallacy [@westreich2013].',
    ],
    tryThis: [
      'Read the Other coefficients card next to the diagram.',
      'Add an unmeasured variable that causes both smoking and stroke. The coefficients of smoking and age lose their causal meaning, while the Adjustment set card shows that {Age, Smoking} is still sufficient for the effect of HIV.',
      'To estimate the effect of smoking, make Smoking the exposure: the sufficient set is then {Age}, without HIV.',
    ],
    dag: {
      nodes: [
        node('Age', 300, 40, 'binary', 0.4),
        node('Smoking', 110, 130, 'binary', 0.2),
        node('HIV', 130, 290, 'binary', 0.05),
        node('Stroke', 480, 290, 'binary', 0.05),
      ],
      edges: [
        edge('Age', 'Smoking', ln(2)), edge('Age', 'HIV', ln(0.5)), edge('Age', 'Stroke', ln(4)),
        edge('Smoking', 'HIV', ln(3)), edge('Smoking', 'Stroke', ln(2)), edge('HIV', 'Stroke', ln(2)),
      ],
      exposure: 'HIV', outcome: 'Stroke',
    },
    spec: { adjust: ['Age', 'Smoking'], selectOn: [] },
  },
  {
    id: 'precision',
    title: 'Choosing among valid adjustment sets',
    level: 'Intermediate',
    summary: 'Every set here removes the bias; they differ in precision.',
    body: [
      'C confounds A and Y, so any sufficient set contains C. P affects only Y, and Z affects only A. Adjusting for P or Z does not change the bias, because neither is on a back-door path, but it changes the variance [@brookhart2006].',
      'Adding P removes outcome variation unrelated to A, so estimates get more precise. Adding Z removes exposure variation that was unconfounded, so they get less precise. The optimal set, {C, P}, has the smallest large-sample variance of all sufficient sets [@henckel2022; @rotnitzky2020]. In this model {C, Z} needs about 50% more people than {C, P} for the same precision on the risk difference scale.',
    ],
    tryThis: [
      'Open Diagnostics and run it: compare the SE and relative variance of each set.',
      'Use each set and run the simulation: in Advanced mode, the empirical SE of AIPW follows the same order.',
      'Strengthen Z → A and watch the cost of adjusting for Z grow.',
    ],
    dag: {
      nodes: [
        node('Z', 80, 150, 'binary', 0.5),
        node('C', 300, 50, 'binary', 0.4),
        node('P', 500, 100, 'binary', 0.5),
        node('A', 180, 290, 'binary', 0.15),
        node('Y', 450, 290, 'binary', 0.1),
      ],
      edges: [edge('Z', 'A', ln(6)), edge('C', 'A', ln(2)), edge('C', 'Y', ln(2)), edge('P', 'Y', ln(6)), edge('A', 'Y', ln(1.5))],
      exposure: 'A', outcome: 'Y',
    },
    spec: { adjust: ['C'], selectOn: [] },
  },
  {
    id: 'evalue',
    title: 'Unmeasured confounding and the E-value',
    level: 'Intermediate',
    summary: 'How strong would a hidden confounder need to be?',
    body: [
      'The analyst adjusts for L, but U also confounds A and Y and is not measured. The adjusted risk ratio converges to 1.79, while the true one is 1.41.',
      'The E-value of 1.79 is 2.98: a confounder associated with both A and Y by risk ratios of 2.98, given L, could explain the whole association [@vanderweele2017]. U is weaker than that. Within levels of L its risk ratio with A is 2.0 to 2.1 and with Y 2.5 to 2.7, so its bounding factor is 1.47 to 1.48, and the actual bias ratio, 1.26 to 1.29, stays below it [@ding2016].',
    ],
    tryThis: [
      'Open Diagnostics and run it: read the sensitivity table.',
      'Strengthen U → A and U → Y. The bias grows, and so does the bounding factor, which always stays above it.',
      'Make U measured and adjust for it. The bias disappears and there is nothing left to bound.',
    ],
    dag: {
      nodes: [node('L', 200, 60, 'binary', 0.4), node('U', 420, 60, 'binary', 0.3, { unobserved: true }), node('A', 130, 270, 'binary', 0.2), node('Y', 480, 270, 'binary', 0.05)],
      edges: [edge('L', 'A', ln(2)), edge('L', 'Y', ln(2)), edge('U', 'A', ln(3)), edge('U', 'Y', ln(3)), edge('A', 'Y', ln(1.5))],
      exposure: 'A', outcome: 'Y',
    },
    spec: { adjust: ['L'], selectOn: [] },
  },
  {
    id: 'mediation',
    title: 'Direct and indirect effects',
    level: 'Advanced',
    summary: 'Splitting an effect through a mediator, and when that is possible.',
    body: [
      'A affects Y directly and through M, and C confounds A. On the risk difference scale the total effect is 0.151. Of that, 0.073 is the natural direct effect, the effect of A with M kept at the value it would take without A, and 0.078 is the natural indirect effect through M, so about half of the effect runs through M [@robins1992; @pearl2001].',
      'A and M interact in their effect on Y, so the controlled direct effect depends on where M is fixed: 0.05 with M = 0 and 0.15 with M = 1. Standardizing over both C and M (g-computation with M in the adjustment set) gives 0.084, which is none of these. With C adjusted for, the mediation formula recovers the natural effects exactly. Natural effects also rest on an assumption that no data can check: no confounding of M and Y across the two counterfactual worlds. It holds in this simulated model.',
    ],
    tryThis: [
      'Open Diagnostics and run it: compare the true and estimated effects.',
      'Add an unmeasured variable that causes both M and Y. The mediation formula now misses both natural effects, though the total effect is still right [@cole2002].',
      'Instead add a measured variable L with A → L, L → M and L → Y. It is a mediator-outcome confounder affected by A, so the natural effects are not identified even with L measured [@vanderweele2014decomp].',
      'Set the interaction to 0: the two controlled direct effects and the natural direct effect become equal.',
    ],
    dag: {
      nodes: [node('C', 300, 40, 'binary', 0.4), node('A', 110, 260, 'binary', 0.3), node('M', 300, 160, 'binary', 0.2), node('Y', 490, 260, 'binary', 0.05, { scale: 'RD', inter: [{ a: 'A', b: 'M', weight: 0.1 }] })],
      edges: [edge('C', 'A', ln(2)), edge('A', 'M', ln(4)), edge('C', 'M', ln(1.5)), edge('A', 'Y', 0.05), edge('M', 'Y', 0.15), edge('C', 'Y', 0.1)],
      exposure: 'A', outcome: 'Y',
    },
    spec: { adjust: ['C'], selectOn: [], mediator: 'M' },
  },
  {
    id: 'missing',
    title: 'Missing outcome data',
    level: 'Intermediate',
    summary: 'Complete-case analysis is selection, and weighting can undo it.',
    body: [
      'A is randomized, so with full data the crude contrast would be unbiased. But Y is recorded only when R_Y = 1, and both A and L make it less likely to be recorded. L also affects Y. Analyzing complete cases restricts on R_Y, a collider on A → R_Y ← L → Y, so the crude risk difference among complete cases converges to 0.112 instead of the true 0.141 [@daniel2012].',
      'The data are missing at random: every cause of R_Y is recorded for everyone. Weighting each complete case by the inverse of its probability of being complete, given A and L, removes the bias [@seaman2013]. Adjusting for L also closes the path, but standardizes to the complete cases, whose L distribution differs from everyone\'s, so the marginal risk difference converges to 0.135 [@lu2022].',
    ],
    tryThis: [
      'Run and compare the IPTW + IPCW row with the others.',
      'Adjust for L and run again.',
      'Draw an arrow Y → R_Y and set it to OR 0.3: whether Y is recorded now depends on Y itself (missing not at random), and none of these estimators removes the bias.',
      'Delete the arrows into R_Y: the data are missing completely at random and complete-case analysis is unbiased, only less precise.',
    ],
    dag: {
      nodes: [node('L', 300, 50, 'binary', 0.5), node('A', 110, 260, 'binary', 0.5), node('Y', 490, 260, 'binary', 0.15), node('R_Y', 490, 110, 'binary', 0.85, { missingOf: 'Y' })],
      edges: [edge('L', 'Y', ln(4)), edge('A', 'Y', ln(2)), edge('A', 'R_Y', ln(0.3)), edge('L', 'R_Y', ln(0.3))],
      exposure: 'A', outcome: 'Y',
    },
    spec: { adjust: [], selectOn: [] },
    cfg: { estimators: ['crude', 'regression', 'gcomp', 'iptw', 'aipw', 'ipcw'] },
  },
  {
    id: 'casecontrol',
    title: 'Case-control sampling',
    level: 'Intermediate',
    summary: 'Selecting on the outcome keeps the odds ratio and nothing else.',
    body: [
      'In a source population of 50,000 people, 99% of cases of Y enter the study (S = 1) and 2% of non-cases are sampled as controls. Selection depends on A only through Y, so the odds ratio of A and Y given L is the same in the sample as in the population [@didelez2010]. Risk ratios and risk differences in the sample mean nothing for the population, because the sample\'s share of cases was set by design.',
      'Y is rare here (2.4%), so the odds ratio is close to the risk ratio: the true marginal OR is 1.99 and the RR is 1.96. L confounds A and Y, so the logistic model must adjust for it. Its coefficient converges to the conditional OR of 2.00. Only that conditional OR carries over from the population: sampling on Y also changes the mix of L, so g-computation, IPTW and AIPW estimate a marginal OR standardized to the sample, 1.91, rather than the population\'s 1.99.',
    ],
    tryThis: [
      'Run and look at the OR scale: the regression row centers on its target, and the risk difference rows are far off.',
      'Remove L from the adjustment set: the case-control OR is now confounded.',
      'Add an arrow A → S: selection now depends on exposure directly, and even the odds ratio is biased.',
      'Raise the baseline risk of Y to 0.2: the odds ratio moves away from the risk ratio.',
    ],
    dag: {
      nodes: [node('L', 300, 50, 'binary', 0.4), node('A', 110, 250, 'binary', 0.2), node('Y', 470, 250, 'binary', 0.01), node('S', 470, 90, 'binary', 0.02)],
      edges: [edge('L', 'A', ln(3)), edge('L', 'Y', ln(3)), edge('A', 'Y', ln(2)), edge('Y', 'S', ln(5000))],
      exposure: 'A', outcome: 'Y',
    },
    spec: { adjust: ['L'], selectOn: ['S'] },
    cfg: { n: 50000 },
  },
  {
    id: 'instrument',
    title: 'Instrumental variable',
    level: 'Advanced',
    summary: 'A randomized offer identifies the effect in compliers, not in everyone.',
    body: [
      'Z is a randomized offer of treatment. Whether people take it (A) also depends on U, which is unmeasured and affects Y, so no adjustment set exists and the crude risk difference converges to 0.318. The effect of A on Y is larger in people with U = 1 (an interaction of 0.3 on the RD scale), so the average effect in everyone is 0.170.',
      'Z meets the instrument conditions: it changes A, it affects Y only through A, and nothing causes both Z and Y [@hernan2006iv]. With no defiers, the Wald ratio converges to the average effect among compliers, the 39.8% of people who take treatment if offered and not otherwise [@angrist1996]. That effect is 0.109, lower than 0.170 because people with U = 1 mostly take treatment whatever the offer, so few of them are compliers.',
    ],
    tryThis: [
      'Run the diagnostics and read "Other routes to the effect".',
      'Set the interaction to 0: the effect is the same in everyone, and the Wald ratio equals the average effect.',
      'Draw an arrow Z → Y: the exclusion condition fails and the Wald ratio is biased.',
    ],
    dag: {
      nodes: [node('Z', 60, 250, 'binary', 0.5), node('U', 380, 60, 'binary', 0.4, { unobserved: true }), node('A', 230, 250, 'binary', 0.15),
        node('Y', 520, 250, 'binary', 0.1, { scale: 'RD', inter: [{ a: 'A', b: 'U', weight: 0.3 }] })],
      edges: [edge('Z', 'A', 2.5), edge('U', 'A', 3), edge('U', 'Y', 0.2), edge('A', 'Y', 0.05)],
      exposure: 'A', outcome: 'Y',
    },
    spec: { adjust: [], selectOn: [] },
  },
  {
    id: 'timevarying',
    title: 'Time-varying confounding',
    level: 'Advanced',
    summary: 'A confounder affected by earlier treatment: regression fails, g-methods do not.',
    body: [
      'A0 and A1 are the same treatment given at two times, and the question is the effect of always treating versus never treating. L1, measured between them, is lowered by A0, makes A1 more likely, and shares an unmeasured cause U with Y. Treatment lowers the risk of Y at each time, and the true risk ratio of always versus never treating is 0.57.',
      'L1 confounds A1, so it must be adjusted for. But A0 affects L1, and L1 is a collider on A0 → L1 ← U → Y, so one regression that includes L1 opens that path. This conventional analysis converges to 0.63, and the crude comparison of the always and never treated to 0.67. The g-formula and inverse probability weighting adjust for L1 only when modeling A1, and converge to 0.57 [@robins1986; @robins2000; @hernan2020].',
    ],
    tryThis: [
      'Run the simulation under Sustained treatment strategies and compare the rows. LTMLE, like the g-formula and IPW, converges to 0.57.',
      'Delete the arrows A0 → Y and A1 → Y. Treatment now has no effect, yet conventional adjustment suggests harm (risk ratio 1.09) while the g-formula and IPW find none.',
      'Select L1 and untick "Adjust for": A1 is now confounded, and the panel says the effect is not identified.',
      'Draw an arrow U → A1: a confounder of A1 that is not measured breaks identification even with L1 adjusted.',
    ],
    dag: {
      nodes: [node('A0', 70, 250, 'binary', 0.5), node('L1', 230, 110, 'binary', 0.2), node('A1', 330, 250, 'binary', 0.2),
        node('U', 420, 50, 'binary', 0.4, { unobserved: true }), node('Y', 560, 250, 'binary', 0.1)],
      edges: [edge('A0', 'L1', ln(0.4)), edge('U', 'L1', ln(6)), edge('L1', 'A1', ln(5)), edge('A0', 'A1', ln(2)), edge('U', 'Y', ln(5)), edge('A0', 'Y', ln(0.7)), edge('A1', 'Y', ln(0.7))],
      exposure: 'A0', outcome: 'Y',
    },
    spec: { adjust: ['L1'], selectOn: [], laterExposures: ['A1'] },
  },
  {
    id: 'dynamic',
    title: 'Three times and a dynamic strategy',
    level: 'Advanced',
    summary: 'Treat at three times, or only when a marker says so.',
    body: [
      'The same treatment is given at three times. L1 and L2 are markers measured before the second and third doses: each is lowered by earlier treatment, makes the next dose more likely, and shares an unmeasured cause U with Y. Each dose lowers the risk of Y. The true risk ratio of always versus never treating is 0.49. Conventional adjustment converges to 0.55 and the crude comparison to 0.58; the g-formula, IPW and LTMLE converge to 0.49 [@robins1986; @hernan2020].',
      'A strategy can also depend on what is measured along the way: "start untreated, then treat at each later time only if the marker is 1" is a dynamic strategy. Its effect is identified when the same check passes in the diagram in which each later exposure is caused only by the variable its rule reads [@dawid2010]. Here it passes. This check can fail where the one for static strategies passes: if an unmeasured cause of A0 also affected L1, a rule that treats by L1 would carry that cause to Y.',
    ],
    tryThis: [
      'Run the simulation under Sustained treatment strategies. Only about 8% of each sample follows "always treat", so IPW rests on few people with large weights.',
      'Set Strategy 1 to "do not treat (0)" at A0, "treat if L1 = 1" at A1 and "treat if L2 = 1" at A2. Against never treating, the true risk ratio is 0.85; conventional adjustment gives 0.88 and the crude comparison 0.90.',
      'Select L2 and untick "Adjust for": the panel says a back-door path into A2 stays open.',
    ],
    dag: {
      nodes: [node('A0', 50, 270, 'binary', 0.5), node('L1', 150, 140, 'binary', 0.2), node('A1', 240, 270, 'binary', 0.2), node('L2', 340, 140, 'binary', 0.2),
        node('A2', 430, 270, 'binary', 0.2), node('U', 400, 35, 'binary', 0.4, { unobserved: true }), node('Y', 545, 270, 'binary', 0.1)],
      edges: [edge('A0', 'L1', ln(0.4)), edge('U', 'L1', ln(4)), edge('L1', 'A1', ln(4)), edge('A0', 'A1', ln(2)), edge('A1', 'L2', ln(0.4)), edge('L1', 'L2', ln(3)),
        edge('U', 'L2', ln(3)), edge('L2', 'A2', ln(4)), edge('A1', 'A2', ln(2)), edge('U', 'Y', ln(4)), edge('A0', 'Y', ln(0.75)), edge('A1', 'Y', ln(0.75)), edge('A2', 'Y', ln(0.75))],
      exposure: 'A0', outcome: 'Y',
    },
    spec: { adjust: ['L1', 'L2'], selectOn: [], laterExposures: ['A1', 'A2'] },
  },
  {
    id: 'survival',
    title: 'Death and loss to follow-up',
    level: 'Advanced',
    summary: 'People who die cannot be treated later, and some are lost before the outcome is recorded.',
    body: [
      'Y is death by the end of follow-up, and D1 is death before the second dose, so anyone with D1 = 1 also has Y = 1. People who have died are almost never treated at A1. L1, measured between the doses, is lowered by A0, makes A1 more likely, and shares an unmeasured cause U with death. R_Y is 1 when the outcome is recorded; people with L1 = 1 and treated people are more often lost. Under always treating the risk of death is 0.23, under never treating 0.37: a risk ratio of 0.64.',
      'Conventional adjustment converges to 0.35, far too protective: people who died before A1 were almost all untreated at A1, so a single regression credits A1 with preventing deaths that happened before it. The crude comparison of recorded followers converges to 0.78. The g-formula, IPW and LTMLE treat D1 as ending follow-up and model whether the outcome is recorded as one more time, and converge to 0.64 [@robins2000; @hernan2020].',
    ],
    tryThis: [
      'Run the simulation under Sustained treatment strategies and compare the rows.',
      'Select D1: it is marked as an earlier occurrence of Y, which puts it in the history before A1. Untick that box: D1 becomes an ordinary variable that is not adjusted for, and the panel says the path A1 ← D1 ← U → Y stays open.',
      'Draw an arrow U → R_Y. Loss to follow-up now depends on an unmeasured cause of death, and the panel says the step for R_Y is not identified.',
    ],
    dag: {
      nodes: [node('A0', 50, 220, 'binary', 0.5), node('D1', 190, 300, 'binary', 0.1, { eventOf: 'Y' }), node('L1', 200, 110, 'binary', 0.2), node('A1', 330, 220, 'binary', 0.3),
        node('U', 400, 30, 'binary', 0.4, { unobserved: true }), node('R_Y', 450, 110, 'binary', 0.9, { missingOf: 'Y' }), node('Y', 550, 220, 'binary', 0.15)],
      edges: [edge('A0', 'D1', ln(0.6)), edge('U', 'D1', ln(3)), edge('A0', 'L1', ln(0.4)), edge('U', 'L1', ln(5)), edge('D1', 'A1', -5), edge('L1', 'A1', ln(4)), edge('A0', 'A1', ln(2)),
        edge('L1', 'R_Y', ln(0.3)), edge('A1', 'R_Y', ln(0.5)), edge('U', 'Y', ln(4)), edge('A0', 'Y', ln(0.7)), edge('A1', 'Y', ln(0.7)), edge('D1', 'Y', 0)],
      exposure: 'A0', outcome: 'Y',
    },
    spec: { adjust: ['L1'], selectOn: [], laterExposures: ['A1'] },
  },
  {
    id: 'blank',
    title: 'Blank canvas',
    level: 'Start',
    summary: 'Build your own DAG from scratch.',
    body: [
      'Double-click the canvas to add a variable. Choose "Connect" and click two nodes to draw an arrow. Select a node to set its role, type and parameters.',
      'Every DAG encodes a structural causal model; the simulation draws data from it and compares estimators against the true effect computed from counterfactuals [@pearl2009; @morris2019].',
    ],
    tryThis: ['Recreate a DAG from your own research question and test whether your planned adjustment set is sufficient.'],
    dag: {
      nodes: [node('A', 150, 200, 'binary', 0.3), node('Y', 450, 200, 'binary', 0.1)],
      edges: [edge('A', 'Y', ln(1.5))],
      exposure: 'A', outcome: 'Y',
    },
    spec: { adjust: [], selectOn: [] },
  },
];
