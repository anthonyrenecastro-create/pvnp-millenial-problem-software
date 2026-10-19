# Hieromorphic Constraint Collapse Lab v0.3

An exact SAT/TSP research workbench built to test whether HRM + Hieromathematics can produce reproducible, structure-preserving improvements in difficult combinatorial search.

The software **does not claim P = NP, polynomial worst-case time, or instant solution of arbitrary instances**. v0.3 upgrades the SAT baseline to a modern proof-producing CDCL architecture so HCC is compared against a substantially stronger exact kernel rather than a toy search procedure.

## v0.3 milestone

### 1. Two-watched-literal SAT propagation

The main SAT kernel now uses deterministic two-watched-literal propagation. Clauses are revisited only when one of their watched literals becomes false, and the solver records watched-literal inspection counts as explicit work telemetry.

The previous recursive DPLL/RUP engine is retained in `src/sat-dpll-regression.ts` as a regression control. It is not the default SAT engine.

### 2. Explicit implication trail / reason graph

Each SAT assignment stores:

- decision level,
- reason clause id (`0` for a decision),
- trail position,
- implication antecedents recoverable from the reason clause.

Augmented profiles also commit implication events to the Binary Semantic Ledger. The work counters expose implication-edge count, maximum decision depth, conflict count, and propagation count.

### 3. Deterministic first-UIP clause learning

Non-root conflicts are analyzed by resolution along the implication trail until the first unique implication point is reached.

The learned clause is:

1. checked independently as RUP **before** it can enter the live solver database,
2. inserted with a fresh monotonic clause id,
3. used as the asserting reason after a nonchronological backjump,
4. logged in the deterministic Ledger for HRM/HCC profiles.

The solver records learned clauses, learned literals, conflicts analyzed, backjumps, and maximum backjump distance.

### 4. LRAT-RUP proof output

Completed UNSAT searches emit an LRAT-compatible RUP proof with explicit positive clause-id hint chains.

Each proof line has the form:

```text
<new-clause-id> <literals...> 0 <rup-hint-clause-ids...> 0
```

The final addition is the empty clause.

An independent checker replays the LRAT text using only:

- the original CNF,
- previous proof additions,
- the explicit hint ids on each proof line.

The UI can export both:

- `hcc-unsat-proof.lrat` — clause ids plus RUP hints,
- `hcc-unsat-proof.drat` — the same RUP additions projected into ordinary DRAT text.

The DRAT projection is also accepted by the independent legacy RUP checker.

### 5. HCC remains above the exact kernel

Profiles remain:

1. **Classical** — CDCL + exact TSP with no HRM controller.
2. **HRM + Hieromath** — the same exact kernels with deterministic manifold telemetry and search directives.
3. **HCC** — HRM/Hieromath plus sound preprocessing/collapse accounting and exact search control.

HCC is not permitted to assert a learned clause, prune a TSP state, or claim a final answer unless the relevant logical/mathematical condition remains independently checkable.

## Exact SAT path

```text
DIMACS CNF
  -> sound normalization / optional HCC subsumption
  -> two-watched-literal CDCL
  -> implication trail + reasons
  -> first-UIP conflict analysis
  -> independent RUP validation of learned clause
  -> nonchronological backjump
  -> LRAT hint generation
  -> SAT witness or empty-clause refutation
  -> independent verifier
```

## Exact TSP path

The v0.2 exact TSP work remains intact:

- deterministic branch-and-bound,
- constructive + 2-opt incumbent generation,
- endpoint/MST admissible completion bound,
- penalized 1-tree / Held-Karp-style relaxation,
- pruning only with the maximum of independently admissible lower bounds,
- independent final tour/cost verification.

## Adversarial complexity laboratory

SAT families:

- planted 3-SAT,
- phase-transition random 3-SAT,
- pigeonhole UNSAT,
- Tseitin/parity-style UNSAT.

TSP families:

- random Euclidean,
- grid / near-tie,
- clustered,
- near-degenerate circle.

Fits are reported per family/profile. They are empirical diagnostics only. LRAT hint construction and independent verification deliberately add overhead to SAT timing; this is preferable to hiding certificate cost.

## Validation summary

See `VALIDATION.md` for exact details. Current v0.3 checks include:

- 180 brute-force SAT comparisons across all three profiles: all exact,
- 20 satisfiable and 40 unsatisfiable random SAT seeds in that cross-check,
- 150 runs exercising learned clauses,
- 7 runs exercising a nonchronological backjump of distance >= 2,
- exported LRAT text reparsed and independently reverified,
- DRAT projection independently RUP-verified,
- deterministic same-seed LRAT + Ledger replay,
- 36/36 seven-city TSP results matching exhaustive enumeration,
- full 36-point SAT adversarial suite: 36 verified, 0 UNKNOWN,
- full 36-point TSP adversarial suite: 36 verified, 0 UNKNOWN.

Small-instance wall-clock comparisons do **not** establish that CDCL is faster than the retained DPLL control. LRAT hint derivation is intentionally conservative and currently scans the proof database; optimizing proof construction without weakening verification is future work.

## Run

```bash
npm install
npm run test:core
npm run dev
```

The web app is Vite/React; the exact kernels are plain TypeScript modules and can be compiled independently for research validation.

## Research boundary

A fast benchmark is not a complexity proof. A future polynomial-time claim requires, at minimum:

- a formally specified arbitrary-instance algorithm,
- a soundness proof for every reduction/transformation,
- a polynomial upper bound on the number of states/transforms,
- a polynomial upper bound on the cost of each transform,
- independent certificates or formal proofs of exactness,
- adversarial empirical evidence consistent with the formal result.
