# Noah Baker

Interactive, cited, reproducible tools for causal inference in epidemiology.
Everything runs client-side, so the site is hosted for free on GitHub Pages.

## Tools

| Tool | Status | What it does |
| --- | --- | --- |
| **DAGgl** (`tools/daggl/`) | v0.1 | Draw a causal DAG, inspect every path (d-separation), find minimal sufficient adjustment sets, then run a Monte Carlo study comparing crude, outcome-regression, g-computation, IPTW, AIPW and IPTW + IPCW estimators against the counterfactual truth, with diagnostics, mediation, missing data, instruments, sustained treatment strategies (g-formula, IPW, LTMLE) and 22 scenarios. |

### DAGgl: methods summary

* **Graph engine** (`src/daggl/engine/graph.ts`): every verdict uses exact d-separation on the moralized
  ancestral graph, together with the generalized adjustment criterion (Shpitser, VanderWeele & Robins 2010; Perković et al. 2018)
  and an exhaustive search for minimal sufficient sets. Path-by-path explanations, including collider descendants, are for display only.
  With selection, the engine also checks Y ⫫ S | A, Z (Bareinboim, Tian & Pearl 2014), and the simulation reports the
  selected-population effect next to the source-population effect (Lu et al. 2022).
* **Data-generating model** (`simulate.ts`, `scales.ts`): each binary node's equation is on the odds ratio (logistic), risk ratio
  (log-linear) or risk difference (additive) scale, chosen per node; continuous nodes are linear-Gaussian. Risk ratio and risk
  difference models are valid only if every value the causes can take keeps the risk in [0, 1]; DAGgl checks this from each
  variable's range (`nodeRanges`): exactly when a variable's causes are all binary, and otherwise with interval bounds that
  can reject a valid model but never accept an invalid one (the check treats every combination of the causes' values as possible, so it is also conservative when causes are dependent). It refuses to simulate an invalid model, and offers the nearest valid arrow or baseline
  risk. Continuous error terms can be normal, uniform, right-skewed (shifted exponential) or heavy-tailed (scaled t5), all
  with mean 0 and the chosen SD. Binary prevalences are computed exactly (or by Monte Carlo when a cause is continuous) and
  can be set directly, which solves for the baseline risk. Exogenous noise is shared across `do(A=1)` and `do(A=0)`, and the true marginal RD/RR/OR/MD is computed exactly
  by enumerating every combination of values when all variables are binary (a continuous outcome with no children is allowed;
  `exact.ts`). Otherwise it is simulated from 200,000 counterfactual draws (adjustable under Advanced) and shown with a 95% CI,
  and the ± on bias combines the studies' Monte Carlo SE with the truth's own simulation SE. The outcome regression is compared with its own conditional estimand, which is its pseudo-true value in a
  randomized trial of the same population, so non-collapsibility is not mislabeled as bias.
* **Estimators** (`estimators.ts`): crude (Wald CIs); main-effects logistic/linear regression; g-computation (optional nonparametric bootstrap SEs, Snowden et al. 2011); Hájek IPTW
  (influence-function SEs that ignore PS estimation, so conservative); and AIPW (influence-function SEs). Optional weight truncation.
  Outcome and propensity models are main effects by default, or saturated (stratum means) when every adjustment variable is binary.
* **Working-model check** (`modelcheck.ts`): when every variable is binary (or only the outcome is continuous), the joint
  distribution of (A, Z, Y) is enumerated, each working model is fitted to it, and its fitted values are compared with the true
  conditional means, so misspecification is decided exactly. The large-sample limit of each estimator follows in closed form,
  as does the limit of nonparametric standardization, which separates bias from the model form from bias from the adjustment
  set. Otherwise every estimator is fitted once to 200,000 simulated people to approximate its limit.
* **Effect modification**: any variable's equation can include product terms between two of its causes, on its own scale.
  The true effect can be broken down by a binary pre-exposure variable, which shows that modification depends on the scale
  (VanderWeele & Knol 2014).
* **Measurement error**: a variable can be given a mismeasured copy, drawn as its child (Hernán & Cole 2009). Binary copies
  are set by sensitivity and specificity, continuous ones by the error SD; the error is nondifferential.
* **DAGitty import and export** (`dagitty.ts`): reads and writes DAGitty model code (Textor et al. 2016), including roles,
  latent and selected variables, positions, `{ }` groups and chains. A bidirected arc becomes an unmeasured common cause.
  Effect sizes are not part of the DAGitty format.
* **Performance measures** follow Morris, White & Crowther (2019): bias ± Monte Carlo SE, empirical SE, RMSE, coverage.
* **Covariates** (`covariates.ts`): the optimal adjustment set (Henckel, Perković & Maathuis 2022) and the meaning of every
  other coefficient in the outcome regression (total effect, controlled direct effect, or none), which shows the Table 2
  fallacy (Westreich & Greenland 2013).
* **Diagnostics** (`diagnostics.ts`, run in `diagWorker.ts`): bias carried by each open non-causal path, and the large-sample
  SE of every candidate adjustment set from the variance of the efficient influence function (Hahn 1998).
* **Sensitivity** (`sensitivity.ts`): the E-value (VanderWeele & Ding 2017) and the bounding factor of the unmeasured
  variables in the diagram (Ding & VanderWeele 2016), checked against the true bias in every stratum.
* **Mediation** (`mediation.ts`): true natural direct and indirect effects and controlled direct effects from coupled
  counterfactual worlds, the mediation formula, and its graphical conditions, including exposure-induced mediator-outcome confounding.
* **Missing data** (`missing.ts`): a variable can be made sometimes missing with an indicator R_X; DAGgl classifies the
  mechanism by d-separation, analyzes complete cases as selection on R_X = 1, and offers IPTW with inverse probability of
  censoring weights.
* **Other designs** (`identification.ts`): instruments (true LATE, compliers and defiers), the front-door criterion, and
  outcome-dependent (case-control) sampling, which preserves the conditional odds ratio (Didelez, Kreiner & Keiding 2010).
* **Sustained treatment strategies** (`timevarying.ts`): mark later times of the exposure and compare two strategies, static
  (always, never, or any fixed pattern) or dynamic ("treat if L1 = 1"). The history before each time holds only variables
  that neither that exposure nor a later one affects. The engine checks the sequential back-door criterion at every time
  (Pearl & Robins 1995); for a dynamic strategy it checks it in the diagram in which each later exposure is caused only by
  the variable its rule reads (Dawid & Didelez 2010). It compares the crude comparison of followers, conventional regression
  adjustment, the g-formula by iterated conditional expectations (Bang & Robins 2005), IPW of a saturated marginal structural model
  (Robins, Hernán & Brumback 2000) and LTMLE (van der Laan & Gruber 2012; sequentially doubly robust, Luedtke et al. 2017).
  Loss to follow-up of the outcome is handled as one more intervention time (inverse probability of censoring weighting), and
  an earlier occurrence of the outcome event (death before the second dose) ends follow-up. Truths under the strategies, and the
  large-sample limit of every estimator, are computed exactly by enumeration when every variable is binary. SEs: influence
  function for crude, IPW and LTMLE; optional bootstrap for the g-formula and conventional adjustment.
* **Testable implications** (`implications.ts`): the conditional independencies the diagram implies, tested on simulated data
  or an uploaded CSV that stays in the browser.
* **Exports**: a Python/statsmodels script (`pyexport.ts`; it reproduces the data generation, complete-case restriction and
  point estimators, but not IPCW, SEs or coverage), an R script for dagitty and ggdag (`rexport.ts`), standalone Python and base R
  scripts for sustained strategies (`tvexport.ts`; data generation, strategies, censoring, all five estimators and
  influence-function SEs), and share links.

## Verification

```bash
npm test                                   # unit tests vs analytic truths, 4,000 random DAGs vs an independent d-separation,
                                           # 500 random sustained-strategy designs vs exact truth, and published worked
                                           # examples (What If Tables 2.2 and 21.1, the Primer's Table 1.1, VanderWeele & Ding 2017)
npx vite-node scripts/dsep_cases.ts > cases.json && python3 scripts/check_networkx.py cases.json   # vs networkx (pip install networkx)
npx vite-node scripts/crosscheck.ts out/   # TS engine vs. exported Python/statsmodels scripts
python3 scripts/verify_citations.py        # every DOI resolved against Crossref
npx vite-node scripts/dagitty_r_cases.ts > out/check.R && Rscript out/check.R   # vs the R dagitty package (install.packages("dagitty"))
npx vite-node scripts/check_tv_exports.ts out/tv 300   # exported Python and R strategy scripts vs DAGgl's exact truth and limits
npm run build && (npx vite preview --port 4173 --open false &) && sleep 3 && node scripts/smoke.mjs out/ && node scripts/smoke_features.mjs out/ && node scripts/smoke_tv.mjs out/   # browser end-to-end (windowless headless shell)
```

Randomized audits (`scripts/audit/`), each on random graphs with every feature (risk-ratio and
risk-difference arrows, interactions, mismeasured copies, continuous variables, selection, missing
data), checked against an answer computed independently of the code under test:

```bash
npx vite-node scripts/audit/single.ts <seed> 250    # identification both ways, selection, estimator code vs closed-form limits,
                                                    # exact vs simulated truth, mediation, instruments, front door, IPCW
npx vite-node scripts/audit/linear.ts <seed>        # Table 2 meanings and the optimal set, from linear-Gaussian covariance algebra
npx vite-node scripts/audit/impl.ts <seed>          # implied independencies hold in the exact joint; diagnostic SEs vs simulation
npx vite-node scripts/audit/sens.ts <seed>          # the E-value bounding factor holds in every stratum
npx vite-node scripts/audit/misc.ts <seed>          # shared-link round trip, modifier table, prevalence solver
npx vite-node scripts/audit/pyrandom.ts out/py <seed> 30   # random Python exports vs DAGgl's truth and limits
npx vite-node scripts/audit/tvrandom.ts out/tv <seed> 25 [contY,contL]   # random sustained-strategy Python and R exports vs DAGgl, incl. failure rates
npx vite-node scripts/audit/labels.ts out/labels    # every export with awkward variable names
npx vite-node scripts/audit/se.ts <seed> 25         # reported SEs vs the spread of estimates over 400 studies
npx vite-node scripts/audit/seboot.ts <seed> 6      # bootstrap SE of g-computation vs the spread of estimates
```

Comparisons with established R packages on identical data (needs `ltmle`, `survey`, `EValue`,
`mediation`, `ivreg` and `jsonlite`):

```bash
npx vite-node scripts/audit/rcompare.ts out/r <seed> 40    # crude, regression, g-computation, IPTW, AIPW, IPCW and their SEs vs glm and survey::svyglm
npx vite-node scripts/audit/tvltmle.ts out/l <seed> 25 [contY]   # sustained-strategy g-formula, IPW and LTMLE vs ltmle
npx vite-node scripts/audit/rpackages.ts out/p <seed> 12   # E-values vs EValue; mediation formula vs mediation::mediate; Wald estimand vs ivreg
```

With a binary outcome, `tvltmle.ts` compares every estimator exactly when the models are saturated
or the strategies static. With a dynamic rule and main-effects models the two programs use
different working models for the outcome regressions (DAGgl fits people whose exposure matched
their rule; ltmle fits each exposure group and predicts at the rule), so there only IPW is compared.
ltmle fits a continuous outcome by logistic regression after rescaling it and fluctuates it on that
scale, so with a continuous outcome LTMLE is never compared, and the g-formula only when the models
are saturated (where both fits reproduce the stratum means). ltmle's IPW SE
divides its influence function by the expected mean weight (1), DAGgl's by the sample mean weight
(the Hájek form); the script rebuilds both from ltmle's fitted probabilities.

## Development

```bash
npm install
npm run dev        # http://localhost:5173/ and /tools/daggl/
```

All references live in `src/shared/references.json`. In any text, write `[@key]` or `[@a; @b]` to cite them.

## Deployment

Push to `main` on GitHub, then set **Settings → Pages → Source: GitHub Actions**. The workflow runs the tests, builds, and publishes `dist/`.
The build uses relative paths, so it works at both `username.github.io` and `username.github.io/<repo>/`.

Edit the `PHOTO`, `LINKS`, `TEACHING`, `EDUCATION` and `ME` constants in `src/hub/Hub.tsx`, and the publication list in `src/hub/pubs.ts`.
