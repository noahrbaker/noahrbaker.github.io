/**
 * Terms used across the suite. `short` is a one-line definition shown on hover in the tools;
 * `body` is the fuller entry on the glossary page and may cite with `[@key]`.
 * `see` lists related entry ids.
 */
export interface GlossaryEntry {
  id: string;
  term: string;
  short: string;
  body: string;
  see?: string[];
}

export const GLOSSARY: GlossaryEntry[] = [
  {
    id: 'dag', term: 'Directed acyclic graph (DAG)',
    short: 'A diagram of assumed causal relations: arrows point from cause to effect, with no cycles.',
    body: 'A causal DAG encodes qualitative assumptions about which variables cause which. An arrow X → Y means X may directly cause Y; a missing arrow is the stronger claim that it does not. Acyclic means no variable can cause itself through a chain of arrows [@greenland1999dag; @pearl2009].',
    see: ['path', 'd-separation'],
  },
  {
    id: 'exposure', term: 'Exposure',
    short: 'The variable whose causal effect is being estimated (also called treatment).',
    body: 'The variable whose effect on the outcome is of interest. In DAGgl the exposure is binary, and the target is the effect of setting it to 1 versus 0 for everyone [@hernan2020].',
    see: ['outcome', 'total-effect'],
  },
  {
    id: 'outcome', term: 'Outcome',
    short: 'The variable on which the exposure’s effect is measured.',
    body: 'The variable on which the effect of the exposure is measured. It can be binary (effects on the risk difference, risk ratio or odds ratio scale) or continuous (mean difference) [@hernan2020].',
    see: ['exposure'],
  },
  {
    id: 'total-effect', term: 'Total effect',
    short: 'The effect of the exposure through every causal pathway, direct and through mediators.',
    body: 'The contrast in the outcome between setting the exposure to 1 and to 0 for everyone, written E[Y | do(A = 1)] − E[Y | do(A = 0)] on the difference scale. It includes effects through mediators, so adjusting for a mediator generally does not estimate it [@pearl2009; @hernan2020].',
    see: ['mediator', 'overadjustment'],
  },
  {
    id: 'path', term: 'Path',
    short: 'Any route between two variables along arrows, ignoring their direction.',
    body: 'A sequence of distinct variables connected by arrows, in either direction. A path from exposure to outcome is causal if every arrow on it points toward the outcome (A → … → Y), and non-causal otherwise [@greenland1999dag; @pearl2009].',
    see: ['backdoor-path', 'open-path'],
  },
  {
    id: 'backdoor-path', term: 'Back-door path',
    short: 'A non-causal path that starts with an arrow pointing into the exposure.',
    body: 'A path from exposure to outcome that begins with an arrow into the exposure (A ← …). A back-door path that is open without any conditioning runs through a common cause and produces confounding. A back-door path that is opened by conditioning on a collider produces collider-stratification bias instead [@pearl2009; @greenland1999dag; @hernan2004].',
    see: ['confounding', 'open-path'],
  },
  {
    id: 'open-path', term: 'Open and blocked paths',
    short: 'An open path transmits association; a blocked one does not.',
    body: 'A path is blocked if it contains a non-collider that is conditioned on, or a collider that is not conditioned on and has no conditioned-on descendant. Otherwise it is open. Exposure and outcome are d-separated by the conditioning set when every path between them is blocked [@pearl2009; @greenland1999dag].',
    see: ['d-separation', 'collider'],
  },
  {
    id: 'd-separation', term: 'd-separation',
    short: 'Two variables are d-separated by a set of variables when every path between them is blocked by that set.',
    body: 'Two variables are d-separated by a set Z if every path between them is blocked by Z. In any model whose variables are generated according to the DAG, d-separation implies conditional independence. DAGgl checks it exactly with the moralized ancestral graph [@pearl2009; @lauritzen1990].',
    see: ['open-path', 'moral-graph'],
  },
  {
    id: 'moral-graph', term: 'Moralized ancestral graph',
    short: 'An undirected graph used to test d-separation exactly, without listing paths.',
    body: 'To test whether X and Y are d-separated by Z: keep only X, Y, Z and their ancestors; join every pair of parents that share a child; drop the arrow directions. X and Y are d-separated by Z exactly when every route between them in this undirected graph passes through Z [@lauritzen1990].',
    see: ['d-separation'],
  },
  {
    id: 'confounding', term: 'Confounding',
    short: 'Bias from a common cause of the exposure and the outcome.',
    body: 'Association between exposure and outcome that flows through a common cause, along a back-door path that is open without any conditioning. Adjusting for a set of variables that blocks these paths, without opening others, removes it [@greenland1999dag; @hernan2004; @vanderweele2019].',
    see: ['backdoor-path', 'adjustment-set'],
  },
  {
    id: 'collider', term: 'Collider',
    short: 'A variable on a path where two arrowheads meet (→ C ←).',
    body: 'A variable on a path into which both neighboring arrows point. A collider blocks the path on its own; conditioning on it, or on one of its descendants, opens the path [@pearl2009; @cole2010].',
    see: ['collider-bias', 'selection-bias'],
  },
  {
    id: 'collider-bias', term: 'Collider-stratification bias',
    short: 'Bias created by conditioning on a collider or one of its descendants.',
    body: 'Adjusting for, stratifying on or selecting on a collider opens the paths that run through it. If such a path connects exposure and outcome, it creates a non-causal association between them, even when the exposure has no effect [@greenland2003; @cole2010; @elwert2014].',
    see: ['collider', 'm-bias'],
  },
  {
    id: 'mediator', term: 'Mediator',
    short: 'A variable on a causal path from the exposure to the outcome.',
    body: 'A variable that lies between exposure and outcome on a causal path (A → M → Y). Adjusting for it blocks the part of the effect that passes through it [@schisterman2009; @hernan2020].',
    see: ['overadjustment', 'total-effect'],
  },
  {
    id: 'overadjustment', term: 'Overadjustment',
    short: 'Adjusting for a mediator, or a descendant of one, when the target is the total effect.',
    body: 'Schisterman and colleagues define overadjustment bias as control, by regression, stratification or restriction, for an intermediate variable on a causal path from exposure to outcome, or for a descendant of one. It biases the estimate of the total effect [@schisterman2009].',
    see: ['mediator'],
  },
  {
    id: 'adjust', term: 'Adjusting for a variable',
    short: 'Conditioning on a variable in the analysis, for example by including it in a regression model.',
    body: 'Using a variable to remove bias, for example by stratification, regression, standardization or weighting. In the graph, conditioning on a variable blocks the paths on which it is a non-collider and opens the paths on which it is a collider or a collider’s descendant [@greenland1999dag; @hernan2020].',
    see: ['adjustment-set'],
  },
  {
    id: 'adjustment-set', term: 'Sufficient adjustment set',
    short: 'A set of variables that, once adjusted for, removes confounding without adding collider or overadjustment bias.',
    body: 'A set Z is sufficient if it satisfies the adjustment criterion: (1) no variable in Z is a descendant of any variable, other than the exposure itself, that lies on a causal path from exposure to outcome; and (2) Z blocks every non-causal path between exposure and outcome. Every set that satisfies Pearl’s back-door criterion also satisfies this one, but not the reverse [@shpitser2010; @perkovic2018; @pearl2009].',
    see: ['minimal-set', 'backdoor-path'],
  },
  {
    id: 'minimal-set', term: 'Minimal sufficient adjustment set',
    short: 'A sufficient set from which no variable can be removed without losing sufficiency.',
    body: 'A sufficient adjustment set none of whose proper subsets is sufficient. A diagram can have several, and they need not have the same size; each is sufficient on its own [@greenland1999dag; @textor2016].',
    see: ['adjustment-set'],
  },
  {
    id: 'unmeasured', term: 'Unmeasured variable',
    short: 'A variable in the diagram that is not available in the data, so it cannot be adjusted for.',
    body: 'Drawn with a dashed outline. It still shapes the data, but it cannot be part of an adjustment set. If every sufficient set contains an unmeasured variable, the effect cannot be identified by covariate adjustment, although other strategies may still apply [@pearl2009; @hernan2020].',
    see: ['adjustment-set'],
  },
  {
    id: 'restriction', term: 'Restricting the sample (selection)',
    short: 'Analyzing only people with a given value of a variable, for example only those hospitalized.',
    body: 'Restricting the analysis to one level of a variable is a form of conditioning on it. Restricting on a confounder blocks the path through it, as adjustment does. Restricting on a collider, or a descendant of one, opens the paths through it, which is selection bias [@hernan2004]. Restricting on an effect modifier can make the effect in the sample differ from the effect in the population the sample came from [@lu2022].',
    see: ['selection-bias', 'collider'],
  },
  {
    id: 'selection-bias', term: 'Selection bias',
    short: 'Bias from the way people enter or remain in the analyzed sample.',
    body: 'Hernán and colleagues define it structurally as bias from conditioning on a common effect of two variables, one the exposure or a cause of it and the other the outcome or a cause of it [@hernan2004; @elwert2014]. Lu and colleagues propose a broader definition: any bias away from the effect in the population before selection that is caused by selecting the sample. They call restriction on a collider (or its descendant) type 1 selection bias, and restriction on an effect-measure modifier type 2 [@lu2022].',
    see: ['restriction', 'collider-bias'],
  },
  {
    id: 'm-bias', term: 'M-bias',
    short: 'Collider bias from adjusting for a pre-exposure variable that is a common effect of a cause of the exposure and a cause of the outcome.',
    body: 'When a pre-exposure covariate C is caused by one cause of the exposure and one cause of the outcome, but does not itself affect either (A ← U1 → C ← U2 → Y), adjusting for C opens a non-causal path. Simulation and analytic studies find the bias is usually small compared with typical confounding bias, unless the associations along the path are very strong [@greenland2003; @liu2012; @ding2015].',
    see: ['collider-bias', 'butterfly-bias'],
  },
  {
    id: 'butterfly-bias', term: 'Butterfly bias',
    short: 'A variable that is both a confounder and a collider, so adjusting for it closes one path and opens another.',
    body: 'M-bias with an extra pair of arrows making C also a confounder (A ← C → Y). When U1 and U2 are unmeasured, no sufficient adjustment set exists: adjusting for C blocks one path and opens another. Ding and Miratrix found that in many settings adjusting for C yields less bias than not adjusting, although the answer depends on the path strengths [@ding2015].',
    see: ['m-bias'],
  },
  {
    id: 'bias-amplification', term: 'Bias amplification',
    short: 'Adjusting for a variable that affects only the exposure can increase bias from unmeasured confounding.',
    body: 'Conditioning on a variable that affects the exposure but not the outcome (an instrument) removes exposure variation that is unconfounded, so any remaining unmeasured confounding makes up a larger share of what is left. Pearl showed this in linear models. In simulations, Myers and colleagues found that the resulting increases in bias and variance were usually small relative to the total estimation error [@pearl2010amp; @myers2011].',
    see: ['confounding'],
  },
  {
    id: 'positivity', term: 'Positivity',
    short: 'Within every combination of the adjustment variables, each exposure level has a nonzero probability.',
    body: 'The requirement that, within every combination of adjustment variables that occurs with nonzero probability, both exposed and unexposed people also occur with nonzero probability. Near-violations can make weights extreme and estimates unstable [@westreich2010; @petersen2012].',
    see: ['iptw', 'truncation'],
  },
  {
    id: 'non-collapsibility', term: 'Non-collapsibility',
    short: 'The conditional odds ratio can differ from the marginal one even without confounding.',
    body: 'For the odds ratio, the effect within strata of a covariate that affects the outcome can differ from the population-averaged effect, even when the covariate is not a confounder. This is a property of the measure, not a bias [@greenland1999collapse].',
    see: ['marginal-conditional'],
  },
  {
    id: 'marginal-conditional', term: 'Marginal and conditional effects',
    short: 'Population-averaged effect versus the effect within strata of covariates.',
    body: 'A marginal effect compares the whole population under each exposure level; a conditional effect compares people with the same covariate values. Without confounding, the marginal risk difference and risk ratio are weighted averages of the conditional ones (they are collapsible); the odds ratio generally is not [@greenland1999collapse; @hernan2020].',
    see: ['non-collapsibility'],
  },
  {
    id: 'scm', term: 'Structural causal model',
    short: 'Equations that generate each variable from its causes and random noise.',
    body: 'A set of equations, one per variable, giving its value as a function of its parents in the DAG and an error term; in DAGgl the errors are independent. Intervening replaces the exposure’s equation with a constant, which defines counterfactual outcomes [@pearl2009].',
    see: ['dag', 'total-effect'],
  },
  {
    id: 'odds-ratio', term: 'Odds ratio, risk ratio, risk difference',
    short: 'Effect measures for a binary outcome: a ratio of odds, a ratio of risks, a difference of risks.',
    body: 'For a binary outcome, the risk difference is P(Y = 1 | do(A = 1)) − P(Y = 1 | do(A = 0)), the risk ratio is their ratio, and the odds ratio is the ratio of the corresponding odds. In DAGgl, the number on an arrow into a binary variable is a conditional odds ratio, risk ratio or risk difference, depending on that variable\'s scale; the other causes of that variable are held fixed [@hernan2020].',
    see: ['effect-scale', 'non-collapsibility'],
  },
  {
    id: 'effect-scale', term: 'Effect scale of an arrow',
    short: 'Whether the arrows into a binary variable are odds ratios, risk ratios or risk differences.',
    body: 'The structural equation for a binary variable can be written on several scales. On the odds ratio scale the log odds is a sum of the causes (a logistic model), on the risk ratio scale the log risk is a sum (a log-linear model), and on the risk difference scale the risk itself is a sum (an additive model). The scale sets what the number on an arrow means. An effect that is the same across levels of another cause on one scale generally differs across those levels on another scale [@hernan2020]. The risk ratio and risk difference are collapsible: without confounding, the marginal value is a weighted average of the conditional ones, so the two agree when the effect is the same in every stratum. The odds ratio is not collapsible [@greenland1999collapse]. Risk ratio and risk difference models can imply risks below 0 or above 1. DAGgl checks every value the causes can take and will not simulate such a model; it offers the nearest valid arrow strengths or baseline risk instead. A cause with no upper or lower limit, such as a normally distributed variable, always pushes some risks out of range, so only odds ratios are available for its effects.',
    see: ['odds-ratio', 'non-collapsibility', 'scm'],
  },
  {
    id: 'effect-modification', term: 'Effect modification and interaction',
    short: 'The effect of the exposure differs across levels of another variable, and whether it does depends on the scale.',
    body: 'Effect modification means the effect of A on Y differs across levels of a third variable L. Interaction means the joint effect of two exposures differs from the combination of their separate effects. Both depend on the scale: if the risk differences add up there is no modification on the additive scale, but the risk ratio and odds ratio then generally differ across L, and the reverse holds when ratios multiply [@vanderweele2014interaction]. Report effects on both the additive and multiplicative scales [@knol2012]. Effect modification is a statement about strata, not about cause: the effect of A can differ across L because L itself changes how A acts, or only because L is associated with something that does [@vanderweele2014interaction]. In DAGgl an interaction term adds weight · a · b to a variable\'s equation, on that variable\'s scale.',
    see: ['effect-scale', 'non-collapsibility'],
  },
  {
    id: 'measurement-error', term: 'Measurement error and misclassification',
    short: 'The analyst sees an error-prone version of a variable rather than the variable itself.',
    body: 'A mismeasured variable L* can be drawn as a child of the true variable L, with L unmeasured [@hernan2009measurement]. For a binary variable the error is described by sensitivity, P(L* = 1 | L = 1), and specificity, P(L* = 0 | L = 0); for a continuous one by the error SD or the reliability. Adjusting for a mismeasured confounder leaves the back-door path through L partly open, so some confounding remains [@greenland1980]. DAGgl supports nondifferential error only: L* depends on nothing but L.',
    see: ['unmeasured', 'adjust', 'confounding'],
  },
  {
    id: 'model-misspecification', term: 'Model misspecification',
    short: 'The working model used by an estimator cannot represent the true relation in the data.',
    body: 'g-computation is consistent only if its outcome model is correctly specified, and IPTW only if its propensity model is; AIPW is consistent if either one is [@bang2005], though it can perform poorly when both are wrong [@kang2007]. A main-effects logistic model is misspecified, for example, when the true risk is additive in its causes, when the true model has an interaction, or when a cause of the outcome is left out. When every adjustment variable is binary, a saturated model, with a parameter for every combination, cannot be misspecified. DAGgl checks each model exactly when it can list every combination of values, and otherwise fits each estimator to 200,000 simulated people to estimate what it converges to.',
    see: ['g-computation', 'iptw', 'aipw'],
  },
  {
    id: 'optimal-set', term: 'Optimal adjustment set',
    short: 'The valid adjustment set that gives the most precise estimate of the effect in large samples.',
    body: 'Among all sufficient adjustment sets, some give more precise estimates than others. Adding a cause of the outcome reduces the variance; adding a variable that affects only the exposure increases it [@brookhart2006]. The optimal set O contains the parents of every variable after the exposure on a causal path to the outcome, including the outcome itself, minus the exposure and the forbidden variables. When any sufficient set exists, O is sufficient and has the smallest asymptotic variance, both for least squares in linear models and for nonparametric estimators such as AIPW [@henckel2022; @rotnitzky2020]. If O contains an unmeasured variable it is not available, and the best measured set has to be found by comparison. DAGgl computes each set\'s large-sample SE from the variance of the efficient influence function [@hahn1998].',
    see: ['adjustment-set', 'minimal-set'],
  },
  {
    id: 'table2-fallacy', term: 'Table 2 fallacy',
    short: 'Reading every coefficient in an adjusted model as an effect, when only the exposure\'s was chosen to be one.',
    body: 'An adjustment set is chosen to estimate the effect of the exposure. The coefficients of the covariates in the same model can estimate a total effect, a direct effect, or nothing causal. For example, the coefficient of a confounder L whose effect partly runs through the exposure estimates only its direct effect, because the model holds the exposure fixed [@westreich2013]. DAGgl decides what each coefficient estimates with the adjustment criterion for the joint effect of the covariate and any adjusted variables on its causal paths [@perkovic2018].',
    see: ['adjustment-set', 'mediator'],
  },
  {
    id: 'bias-by-path', term: 'Bias by path',
    short: 'How much bias each open non-causal path would carry on its own.',
    body: 'For each open non-causal path, DAGgl keeps the arrows on causal paths and on that path, sets every other arrow to zero, and recomputes the truth and the large-sample value of the analysis. The difference is the bias that path would produce on its own. In linear models without interactions the bias is the sum, over open paths, of the products of the coefficients along each path [@pearl2013linear]. Outside linear models it is not additive: paths can reinforce or cancel each other, especially on ratio scales, so the per-path values need not sum to the total. Bias that remains when every non-causal arrow is removed comes from adjusting for a variable the exposure affects, from selection, or from the working models.',
    see: ['open-path', 'confounding', 'collider-bias'],
  },
  {
    id: 'e-value', term: 'E-value and bounding factor',
    short: 'How strong unmeasured confounding would have to be to explain away an observed risk ratio.',
    body: 'Within strata of the measured covariates, suppose an unmeasured U is associated with the exposure by at most RR_EU and with the outcome by at most RR_UD. Then the observed risk ratio is at most B = RR_EU·RR_UD / (RR_EU + RR_UD − 1) times the true one [@ding2016]. The E-value is the value that both associations would need, if equal, for B to reach the observed risk ratio: E = RR + √(RR(RR − 1)), with 1/RR used for a risk ratio below 1 [@vanderweele2017]. A small E-value means weak confounding could explain the result. It says nothing about whether such a confounder exists. DAGgl computes the actual RR_EU, RR_UD and bias of the unmeasured variables in the diagram, so the bound can be checked against the truth.',
    see: ['confounding', 'unmeasured'],
  },
  {
    id: 'mediation', term: 'Mediation: natural and controlled direct effects',
    short: 'Splitting the effect of the exposure into the part through a mediator and the rest.',
    body: 'The natural direct effect compares exposure with no exposure while the mediator M is kept, for each person, at the value it would take without exposure: E[Y(1, M(0))] − E[Y(0)]. The natural indirect effect, E[Y(1)] − E[Y(1, M(0))], is the rest, and the two add up to the total effect on the difference scale; on the ratio scale they multiply [@robins1992; @pearl2001]. The controlled direct effect instead fixes M at one value for everyone. With pre-exposure covariates C, the natural effects are identified by the mediation formula if C removes confounding of exposure and outcome, of exposure and mediator, and, together with the exposure, of mediator and outcome, and if no mediator-outcome confounder is affected by the exposure [@pearl2001; @vanderweele2014decomp]. These graphical conditions also rely on the absence of confounding across the two counterfactual worlds, which holds in a model where every variable has independent noise but cannot be checked from data. Adjusting for M in a regression is not a valid way to estimate a direct effect when M and the outcome share an unadjusted cause, even if the exposure is randomized [@cole2002]. DAGgl computes the true natural effects exactly from the causal model, because each variable keeps its own random noise in every counterfactual world.',
    see: ['mediator', 'total-effect'],
  },
  {
    id: 'missing-data', term: 'Missing data: MCAR, MAR and MNAR',
    short: 'Whether the reason a value is missing depends on nothing, on recorded variables, or on unrecorded ones.',
    body: 'Missingness can be drawn in the diagram as an indicator R_X that equals 1 when X is recorded; its causes are the missingness mechanism [@daniel2012; @mohan2013]. In graphical terms, data are missing completely at random (MCAR) when R_X is independent of every variable in the analysis, missing at random (MAR) when R_X is independent of X given variables recorded for everyone, and missing not at random (MNAR) otherwise, for example when a cause of R_X is X itself or an unrecorded variable linked to X [@rubin1976; @mohan2013]. Analyzing complete cases restricts on R_X = 1, which is a form of selection. It is unbiased under MCAR. Under MAR or MNAR it may or may not be biased, depending on whether conditioning on R_X opens a path between exposure and outcome [@daniel2012]. Under MAR, weighting complete cases by the inverse of their probability of being complete recovers the full-data analysis [@seaman2013]. Under MNAR, the bias can be removed only for particular mechanisms, and only under assumptions that the recorded data cannot test [@mohan2013].',
    see: ['selection-bias', 'restriction'],
  },
  {
    id: 'time-varying', term: 'Time-varying confounding',
    short: 'A confounder of a later exposure that is itself affected by an earlier exposure.',
    body: 'When an exposure is given at several times, a covariate L measured between them can be affected by the earlier exposure and confound the later one. Adjusting for L in a single regression then blocks part of the effect of the earlier exposure and can open a path through a common cause of L and the outcome, while not adjusting leaves the later exposure confounded: neither gives the effect of a treatment strategy such as always versus never treating [@robins1986; @hernan2020]. The g-formula and inverse probability weighting of a marginal structural model adjust for L at the right time, and identify the effect when, at each time, the history of exposures and covariates blocks every back-door path from that exposure to the outcome (the sequential back-door criterion) [@pearl1995; @robins2000]. A strategy can also be dynamic, setting treatment by a rule on what has been measured (treat if L1 = 1); it is identified when the same check passes in the diagram in which each later exposure is caused only by the variable its rule reads, which is a stronger condition [@dawid2010]. LTMLE combines the two approaches and is consistent if, at every time, either the outcome models or the exposure models are correct [@vanderlaan2012; @luedtke2017].',
    see: ['confounding', 'g-computation', 'iptw'],
  },
  {
    id: 'g-computation', term: 'g-computation',
    short: 'Fit an outcome model, predict everyone’s outcome under each exposure level, and average.',
    body: 'Standardization using an outcome regression: predict each person’s outcome with exposure set to 1 and to 0, then average the predictions. It targets the marginal effect [@robins1986; @snowden2011].',
    see: ['iptw', 'aipw'],
  },
  {
    id: 'iptw', term: 'Inverse probability of treatment weighting (IPTW)',
    short: 'Weight each person by the inverse probability of the exposure they received.',
    body: 'Fit a model for the probability of exposure given the covariates (the propensity score) and weight each person by 1 / P(their own exposure level | covariates). The weighted sample mimics one in which exposure is unrelated to the measured covariates [@rosenbaum1983; @robins2000; @austin2015].',
    see: ['positivity', 'truncation', 'aipw'],
  },
  {
    id: 'aipw', term: 'Augmented IPW (doubly robust)',
    short: 'Combines an outcome model and a propensity model; consistent if either is correct.',
    body: 'Adds an outcome-model correction to the IPTW estimator. It is consistent if either the outcome model or the propensity model is correctly specified [@robins1994; @bang2005; @lunceford2004].',
    see: ['g-computation', 'iptw'],
  },
  {
    id: 'truncation', term: 'Weight truncation',
    short: 'Capping extreme weights at chosen percentiles to reduce variance at the cost of some bias.',
    body: 'Replacing weights beyond, for example, the 1st and 99th percentiles with those percentiles. Cole and Hernán present it as an informal, easily implemented way to trade bias against precision [@cole2008].',
    see: ['positivity', 'iptw'],
  },
  {
    id: 'performance', term: 'Bias, empirical SE, RMSE and coverage',
    short: 'How a simulation study summarizes an estimator across repeated datasets.',
    body: 'Bias is the mean estimate minus the true value; the empirical SE is the standard deviation of the estimates; RMSE combines both; coverage is the share of 95% confidence intervals containing the true value. Each should be reported with its Monte Carlo standard error [@morris2019]. DAGgl shows the Monte Carlo standard error for the bias and the coverage. For ratio measures, bias is computed on the log scale and shown as a ratio.',
  },
];

export const GLOSSARY_BY_ID = Object.fromEntries(GLOSSARY.map((g) => [g.id, g])) as Record<string, GlossaryEntry>;
