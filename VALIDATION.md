# HCC v0.3 Validation Record

## Environment-independent solver validation

The SAT/TSP core was compiled separately from the React/Vite shell with strict TypeScript settings so missing npm UI type packages could not be mistaken for algorithm failure.

## SAT witness / UNSAT proof checks

### Basic controls

- SAT witness cases passed in Classical, HRM, and HCC profiles.
- Unit-contradiction UNSAT emitted a one-addition LRAT-RUP refutation ending in the empty clause.
- A branching 2-variable UNSAT instance triggered first-UIP learning and emitted a two-addition LRAT-RUP refutation.
- Exported LRAT text was reparsed from text and independently accepted.
- The same proof additions projected to DRAT were independently accepted by the legacy RUP checker.

Example branching instance:

```text
p cnf 2 4
1 2 0
1 -2 0
-1 2 0
-1 -2 0
```

One deterministic HCC replay produced:

```text
5 -1 0 3 4 0
6 0 5 1 2 0
```

The exact learned polarity may differ by profile because branch ordering differs; each emitted proof is independently checked.

### First-UIP / backjump exercise

A fixed seven-variable SAT instance was retained in `tests/core.test.ts` because it deterministically exercises:

- learned clause generation,
- watched-literal propagation,
- implication edges,
- a nonchronological backjump with distance at least 2.

### Randomized brute-force SAT cross-check

60 deterministic random formulas with 5–7 variables were solved by exhaustive truth-table enumeration and by all three HCC Lab profiles.

Results:

- seeds: 60,
- satisfiable seeds: 20,
- unsatisfiable seeds: 40,
- solver/profile comparisons: **180**,
- mismatches: **0**,
- failed independent verifications: **0**,
- runs with at least one learned clause: **150**,
- runs with maximum backjump distance >= 2: **7**.

This is an exactness regression test, not a complexity claim.

## Deterministic replay

Same input + same HCC seed reproduced:

- identical LRAT proof text,
- identical Binary Semantic Ledger head,
- identical zero reconstruction residual on the tested refutation.

Observed test ledger head:

```text
71a3de83059f9586
```

The Ledger hash is a deterministic replay checksum, not a cryptographic signature.

## Retained DPLL/RUP regression control

`src/sat-dpll-regression.ts` remains executable. It still solves and independently verifies the branching UNSAT control with its original DRAT-RUP subtree proof.

On very small pigeonhole instances the older DPLL kernel can be faster in wall-clock time because v0.3 deliberately pays for clause learning, full RUP prechecks, and LRAT hint construction. No speedup claim is made from these micro-tests.

## TSP regression

The v0.2 TSP kernel was not weakened.

- 12 deterministic random 7-city instances were exhaustively enumerated.
- Classical, HRM, and HCC exact solvers were compared on each.
- **36/36** solver results matched brute-force optimum.

## Full adversarial suites

### SAT

- 4 families x 3 sizes x 3 profiles = **36 points**.
- verified: **36**.
- `UNKNOWN`: **0**.

Families: planted 3-SAT, phase-transition 3-SAT, pigeonhole UNSAT, Tseitin/parity UNSAT.

### TSP

- 4 families x 3 sizes x 3 profiles = **36 points**.
- verified: **36**.
- `UNKNOWN`: **0**.

Families: random Euclidean, grid/near-tie, clustered, near-degenerate circle.

## Known limitation

The current LRAT hint generator is intentionally conservative: it derives a valid hint chain using deterministic full-database unit propagation for every learned clause. This is useful for correctness and auditing but adds substantial overhead. v0.4 should derive candidate hints from the implication graph and then independently verify those hints before export.
