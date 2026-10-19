# SAT Proof Formats

## Primary v0.3 format: LRAT-RUP

Original input clauses receive ids `1..m` in DIMACS order. Learned clauses receive monotonically increasing ids beginning at `m+1`.

Each addition is serialized as:

```text
<id> <clause literals> 0 <positive RUP hint clause ids> 0
```

Example:

```text
5 -1 0 3 4 0
6 0 5 1 2 0
```

The first line adds unit clause `-1`. The second adds the empty clause. The positive ids after the first `0` tell the verifier which clauses to use, in order, for reverse unit propagation.

The v0.3 generator emits only RUP additions. It does not emit RAT hint groups or deletion commands.

## Independent checking rule

To validate an addition `C`:

1. assign every literal of `not C`,
2. read the listed hint clauses in order,
3. every non-final hint must be unit and its unit literal is assigned,
4. the final hint must be conflicting,
5. only then add `C` to the proof database.

The proof is a refutation only when the final accepted addition is the empty clause.

## DRAT projection

Because every v0.3 addition is RUP, dropping clause ids and hint lists yields a valid DRAT-RUP trace:

```text
-1 0
0
```

The UI exposes this projection for compatibility and regression testing.

## v0.2 compatibility

The older DPLL regression engine still generates its original postorder DRAT-RUP proof. `verifyRupProof` remains in the codebase to validate those traces and the v0.3 DRAT projection.
