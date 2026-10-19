# HCC Roadmap

## v0.1 — exact constraint-manifold foundation — complete

- SAT + TSP problem compilers.
- Exact DPLL and branch-and-bound controls.
- HRM telemetry and Hieromath directives.
- deterministic Binary Semantic Ledger.
- independent witness verification.
- empirical scaling laboratory.

## v0.2 — proof + adversarial milestone — complete

- DRAT-compatible RUP-only UNSAT proof generation.
- independent RUP proof checker.
- stronger exact TSP 1-tree relaxation.
- adversarial SAT/TSP family suites.
- deterministic proof replay.

## v0.3 — CDCL + LRAT milestone — complete

- two-watched-literal unit propagation.
- explicit assignment trail, decision levels, and reason clauses.
- deterministic first-UIP conflict analysis.
- nonchronological backjumping.
- learned-clause activity updates.
- independent pre-insertion RUP validation of every learned clause.
- LRAT-RUP export with explicit positive clause-id hints.
- independent LRAT parser/checker.
- DRAT projection retained for compatibility/regression.
- original DPLL/RUP engine retained as a regression control.
- randomized brute-force SAT cross-check and structured UNSAT validation.

## v0.4 — proof-performance + stronger HCC experiment

Highest-priority work:

1. **Incremental LRAT hint generation**
   - derive hints directly from the implication graph/reason chain,
   - independently check them afterward,
   - remove the current full proof-database scan from the hot path.

2. **Clause database management**
   - deterministic LBD/glue score,
   - safe learned-clause deletion,
   - LRAT deletion lines where useful,
   - deterministic restart policy.

3. **Stronger CDCL controls**
   - phase saving,
   - deterministic VSIDS/EVSIDS variants,
   - clause minimization with proof validation,
   - assumptions/incremental solving support.

4. **HCC quotient rules**
   - define at least one nontrivial SAT state quotient with a formal preservation theorem,
   - record its certificate in the Ledger,
   - compare it against CDCL without giving HCC a weaker baseline.

5. **TSP certificates**
   - export a portable exact-optimality certificate or independently replayable branch-and-bound trace,
   - strengthen lower bounds toward a full Held-Karp subgradient implementation.

## Longer-term scientific gate

No claim of polynomial-time exact SAT/TSP is warranted unless we obtain:

- formally defined reductions valid on arbitrary instances,
- proof that every reduction preserves satisfiability/optimality,
- proof that the number of reductions is polynomially bounded,
- proof that each reduction is polynomial-cost,
- a verifier whose own complexity is characterized,
- adversarial evidence consistent with (but not substituted for) the proof.
