# v0.2 TSP Penalized 1-Tree Bound

For a completed partial path

```text
0 -> ... -> current
```

with unvisited set `U`, the exact search must still find a Hamiltonian path from `current` through all vertices in `U` back to `0`.

## Endpoint transform

For non-root subproblems, construct an active graph containing:

```text
{0, current} union U
```

and add dummy vertex `D` with zero-cost edges only to `0` and `current`. Any legal completion path becomes a Hamiltonian cycle in the transformed graph by adding:

```text
D -- 0
D -- current
```

Both added edges cost zero, so transformed cycle cost equals remaining completion cost.

## 1-tree relaxation

For vertex penalties `pi`, use adjusted edge costs:

```math
c'_{ij} = c_{ij} + \pi_i + \pi_j.
```

A minimum 1-tree under adjusted costs has cost `L'`. Every Hamiltonian cycle has degree exactly two at every vertex, so:

```math
L = L' - 2 \sum_i \pi_i
```

is a valid lower bound on the original cycle cost for any penalty vector.

The implementation performs deterministic subgradient updates using degree residuals `deg(i)-2` and retains the maximum lower bound seen across iterations.

## Search pruning

The final subtree lower bound is:

```text
max(endpoint connectors + MST(U), penalized 1-tree completion bound)
```

A branch is pruned only when this value is at least the incumbent tour cost.

## Validation

During v0.2 construction, the bound was cross-checked against brute-force exhaustive enumeration on 12 independently generated 7-city instances across all three solver profiles. All 36 solver results matched the exhaustive optimum.
