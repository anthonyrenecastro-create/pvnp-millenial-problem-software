# CDCL + LRAT Design (v0.3)

## Watched literals

Every non-unit clause stores two watched positions. When literal `l` becomes true, only clauses watching `-l` are inspected. A clause either:

1. moves the false watch to another non-false literal,
2. becomes unit and implies its other watched literal, or
3. has both watches false and reports a conflict.

Unit clauses are installed at decision level 0. Learned unit clauses become permanent root implications after backjumping to level 0.

## Implication graph representation

The implementation stores the implication graph compactly rather than allocating graph objects:

- `trail[i]` = assigned literal in chronological order,
- `levels[var]` = decision level,
- `reasons[var]` = clause id that implied the literal, or `0` for a decision,
- each reason clause defines incoming implication edges from its falsified antecedents.

This is sufficient to reconstruct the conflict graph deterministically.

## First-UIP analysis

At conflict level `d`:

1. mark literals in the conflict clause,
2. count marked variables assigned at level `d`,
3. walk backward on the assignment trail,
4. resolve with each pivot's reason clause,
5. stop when exactly one current-level marked variable remains.

The negation of that pivot becomes the asserting literal of the learned clause. The backjump level is the maximum assignment level among the other learned-clause literals.

## Proof safety gate

A first-UIP clause is not trusted merely because conflict analysis produced it.

Before insertion, the independent proof module checks:

```text
F + learned-so-far + negation(learned-clause)
    --unit propagation--> conflict
```

If this RUP check fails, the solver throws an internal correctness error rather than using the clause.

## LRAT-RUP hints

For each accepted learned clause, the proof module derives a deterministic sequence of clause ids. Under negation of the candidate clause:

- every non-final referenced clause must be unit at the point it is referenced,
- its unit literal is propagated,
- the final referenced clause must be conflicting.

The exported line is:

```text
id literals... 0 hintIds... 0
```

Only positive RUP hints are currently emitted. RAT additions and deletion lines are not required by this milestone.

## Independent verification

The LRAT checker starts again from the original CNF and has no access to:

- solver trail,
- watched lists,
- reason arrays,
- HRM state,
- HCC state.

It accepts an UNSAT result only if every proof addition verifies and the final added clause is empty.

## Why the proof path is deliberately expensive in v0.3

The current hint generator scans the available proof database to derive a deterministic unit-propagation chain. This is slower than extracting hints directly from the CDCL reason graph, but it creates a clean correctness boundary for the first implementation.

v0.4 should optimize hint derivation while retaining the independent checker as the final authority.
