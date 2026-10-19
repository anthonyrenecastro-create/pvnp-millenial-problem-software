# HCC Lab Architecture v0.3

```text
                           +----------------------+
                           |  SAT / TSP front end |
                           +----------+-----------+
                                      |
                           problem-specific parser
                                      |
                    +-----------------+-----------------+
                    |                                   |
              SAT constraint graph                TSP weighted graph
                    |                                   |
        +-----------+-----------+            +----------+-----------+
        | Exact SAT kernel       |            | Exact TSP kernel     |
        | CDCL / watched lits    |            | branch-and-bound     |
        | implication trail      |            | MST + 1-tree bounds  |
        | first-UIP / backjump   |            | 2-opt incumbent      |
        +-----------+-----------+            +----------+-----------+
                    |                                   |
                    +-----------------+-----------------+
                                      |
                         constraint telemetry stream
                                      |
                      +---------------+---------------+
                      | HRM dynamical controller      |
                      | 12-channel evolving state     |
                      +---------------+---------------+
                                      |
                      +---------------+---------------+
                      | Hieromathematics compiler     |
                      | typed bounded directives      |
                      +---------------+---------------+
                                      |
                         ordering / exact-safe control
                                      |
                    +-----------------+-----------------+
                    |                                   |
             Binary Semantic Ledger               Independent verifier
             deterministic replay                 SAT witness / LRAT
             HRM/HCC event history                TSP tour/cost
```

## SAT correctness boundary

The live CDCL kernel can propose a learned first-UIP clause, but a second proof path must establish that clause as RUP before it becomes active. Completed UNSAT then requires a separately replayed LRAT-RUP proof ending in the empty clause.

This separates:

- **search mechanism** — watched literals, activity, branch order, HRM/HCC control,
- **logical authority** — explicit independently replayable proof.

## HCC role

HCC remains an experimental layer, not a privileged oracle. It may:

- remove tautologies/duplicates/subsumed clauses from the *search* database,
- influence deterministic branch priorities,
- account for nonchronological collapse/backjump behavior,
- adapt telemetry-driven controller parameters.

The original clauses remain available to the proof verifier, and HCC cannot certify UNSAT by itself.

## TSP correctness boundary

TSP pruning remains restricted to admissible lower bounds. HRM/HCC can change ordering and effort allocation but cannot lower the mathematical burden for an exact prune.
