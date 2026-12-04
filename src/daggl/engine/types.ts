export type NodeKind = 'binary' | 'continuous';
/** Scale of the arrows into a binary variable: odds ratio, risk ratio or risk difference. */
export type RiskScale = 'OR' | 'RR' | 'RD';
/** Shape of a continuous node's error term (standardized to mean 0, SD 1 and scaled by noiseSd). */
export type NoiseDist = 'normal' | 'uniform' | 'skewed' | 'heavy';

export interface DagNode {
  id: string;
  label: string;
  x: number;
  y: number;
  kind: NodeKind;
  /** Not available to the analyst: cannot be adjusted for. */
  unobserved: boolean;
  /**
   * Binary node: probability of X = 1 when all parents are 0 (baseline prevalence).
   * Continuous node: mean when all parents are 0.
   */
  base: number;
  /** Continuous node only: SD of the error term. */
  noiseSd: number;
  /** Continuous node only: shape of the error term (default normal). */
  dist?: NoiseDist;
  /** Binary node only: scale of its incoming arrows (default OR, logistic). */
  scale?: RiskScale;
  /**
   * Product terms between two of this node's causes, added to its linear predictor:
   * weight · a · b, on the node's scale (log ratio of odds ratios or risk ratios, difference
   * of risk differences, or difference of mean differences).
   */
  inter?: Interaction[];
  /**
   * This node is a mismeasured copy of another variable (its only cause). Binary: the arrow
   * is parameterized by sensitivity and specificity (base = 1 − Sp, RD weight = Se + Sp − 1).
   * Continuous: weight 1 plus measurement error with SD noiseSd.
   */
  measures?: string;
  /**
   * This node is the observation indicator of another variable: 1 when that variable is
   * recorded, 0 when it is missing. Analyses use complete cases (indicator = 1).
   */
  missingOf?: string;
  /**
   * This binary node is an earlier occurrence of the same event as one of its children (for
   * example death by time 1, with the outcome death by the end). Once it is 1, the child is 1.
   */
  eventOf?: string;
}

export interface Interaction {
  a: string;
  b: string;
  weight: number;
}

export interface DagEdge {
  id: string;
  from: string;
  to: string;
  /**
   * Coefficient on the child's linear predictor: for a binary child, the log odds ratio,
   * log risk ratio or risk difference (see the child's scale); for a continuous child,
   * the mean difference per unit.
   */
  weight: number;
}

export interface Dag {
  nodes: DagNode[];
  edges: DagEdge[];
  exposure: string | null;
  outcome: string | null;
}

export interface AnalysisSpec {
  /** Covariates the analyst adjusts for. */
  adjust: string[];
  /** Binary nodes the sample is restricted on (S = 1). */
  selectOn: string[];
  /** Binary pre-exposure variable within whose levels the true effect is also shown. */
  modifier?: string | null;
  /** Variable through which the effect is decomposed into natural direct and indirect effects. */
  mediator?: string | null;
  /** Later times at which the exposure is also given, for sustained treatment strategies. */
  laterExposures?: string[];
  /**
   * The two strategies compared, as a rule per exposure: '1', '0', 'if:<id>' (treat when that
   * variable is 1) or 'ifnot:<id>'. Missing entries mean always treat (first) and never treat (second).
   */
  strategies?: [Record<string, string>, Record<string, string>];
}

export type EstimatorId = 'crude' | 'regression' | 'gcomp' | 'iptw' | 'aipw' | 'ipcw';
/** Analysis scale: RD, log RR, log OR, mean difference. */
export type Scale = 'RD' | 'RR' | 'OR' | 'MD';

export interface SimConfig {
  n: number;
  reps: number;
  seed: number;
  estimators: EstimatorId[];
  /** Percentile at which IP weights are truncated (e.g. 0.01 → 1st/99th), or null. */
  truncate: number | null;
  /** Nonparametric bootstrap resamples for the g-computation SE; 0 turns it off. */
  bootstrap?: number;
  /** People simulated to compute the true effect when it cannot be computed exactly. */
  truthN?: number;
  /**
   * Form of the outcome and propensity models: main effects, or saturated (every
   * combination of the binary adjustment variables gets its own parameter).
   */
  modelForm?: ModelForm;
}

export type ModelForm = 'main' | 'saturated';
