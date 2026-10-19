import assert from 'node:assert/strict';
import { solveProblem } from '../src/solver';
import { solveSATDpllRegression } from '../src/sat-dpll-regression';
import { runBenchmark } from '../src/benchmark';
import { parseDimacs } from '../src/problems';
import { parseLratText, verifyLratProof, verifyRupProof } from '../src/sat-proof';

const sat = `p cnf 4 5\n1 2 0\n-1 3 0\n-2 3 0\n-3 4 0\n4 0`;
const unsatUnit = `p cnf 1 2\n1 0\n-1 0`;
const unsatBranch = `p cnf 2 4\n1 2 0\n1 -2 0\n-1 2 0\n-1 -2 0`;
const nonChronological = `p cnf 7 32
5 -6 6 0
-3 -1 5 0
5 1 7 0
7 -7 3 0
1 -3 6 0
2 3 4 0
-3 7 -5 0
5 -4 6 0
-7 4 5 0
-2 3 -4 0
6 -5 -4 0
-1 -4 5 0
1 5 7 0
-4 -1 4 0
5 7 2 0
3 -2 -6 0
-7 4 3 0
4 -3 -1 0
-2 -6 1 0
1 -3 -7 0
-1 2 -6 0
-4 -6 3 0
3 -3 1 0
-1 -5 -2 0
-4 -1 7 0
4 -4 -1 0
4 -1 -4 0
-1 2 -4 0
3 -2 -4 0
7 -6 -4 0
-7 6 -1 0
2 -5 -7 0`;
const square = `0,0\n1,0\n1,1\n0,1`;

console.log('SAT exact CDCL controls...');
for (const profile of ['classical','hrm','hcc'] as const) {
  const result = solveProblem({ problem:'sat', profile, input:sat, replaySeed:'sat-test' });
  assert.equal(result.status, 'SAT');
  assert.equal(result.verified, true);
  assert.equal(result.satDiagnostics?.kernel, 'CDCL-FIRST-UIP');
  assert.ok(result.assignment?.length === 4);
}

console.log('UNSAT LRAT-RUP proof: unit contradiction...');
for (const profile of ['classical','hcc'] as const) {
  const result = solveProblem({ problem:'sat', profile, input:unsatUnit, replaySeed:'unsat-unit-test' });
  assert.equal(result.status, 'UNSAT');
  assert.equal(result.verified, true);
  assert.equal(result.proof?.format, 'LRAT-RUP');
  assert.equal(result.proof?.finalEmptyClause, true);
  const parsed = parseLratText(result.proof!.text);
  assert.equal(verifyLratProof(parseDimacs(unsatUnit), parsed).ok, true);
  const dratClauses = result.proof!.dratText!.trim().split(/\n/).map(line => line.trim().split(/\s+/).map(Number).filter(x => x !== 0));
  assert.equal(verifyRupProof(parseDimacs(unsatUnit), dratClauses).ok, true);
}

console.log('UNSAT LRAT-RUP proof: first-UIP branching refutation...');
const branchProof = solveProblem({ problem:'sat', profile:'hcc', input:unsatBranch, replaySeed:'unsat-branch-test' });
assert.equal(branchProof.status, 'UNSAT');
assert.equal(branchProof.verified, true);
assert.ok((branchProof.operations.conflictsAnalyzed ?? 0) >= 1);
assert.ok((branchProof.operations.learnedNogoods ?? 0) >= 1);
assert.ok((branchProof.proof?.hintCount ?? 0) > 0);
assert.equal(verifyLratProof(parseDimacs(unsatBranch), parseLratText(branchProof.proof!.text)).ok, true);

console.log('Nonchronological first-UIP backjump...');
const jump = solveProblem({ problem:'sat', profile:'classical', input:nonChronological, replaySeed:'jump-test' });
assert.equal(jump.status, 'SAT');
assert.equal(jump.verified, true);
assert.ok(jump.operations.learnedNogoods >= 1);
assert.ok(jump.operations.maxBackjumpDistance >= 2);
assert.ok(jump.operations.watchedLiteralInspections > 0);
assert.ok(jump.operations.implicationEdges > 0);

console.log('Retained DPLL-RUP regression baseline...');
const old = solveSATDpllRegression({ problem:'sat', profile:'classical', input:unsatBranch, replaySeed:'dpll-regression' });
assert.equal(old.status, 'UNSAT');
assert.equal(old.verified, true);
assert.equal(old.proof?.format, 'DRAT-RUP');

console.log('TSP exact square + 1-tree bound...');
for (const profile of ['classical','hrm','hcc'] as const) {
  const result = solveProblem({ problem:'tsp', profile, input:square, replaySeed:'tsp-test' });
  assert.equal(result.status, 'OPTIMAL');
  assert.equal(result.verified, true);
  assert.ok(Math.abs((result.tourCost ?? 0) - 4) < 1e-9, `${profile}: expected square cost 4, got ${result.tourCost}`);
  assert.ok(result.operations.oneTreeEvaluations > 0);
}

console.log('Deterministic augmented ledger + LRAT replay...');
const a = solveProblem({ problem:'sat', profile:'hcc', input:unsatBranch, replaySeed:'replay-test' });
const b = solveProblem({ problem:'sat', profile:'hcc', input:unsatBranch, replaySeed:'replay-test' });
assert.ok(a.ledger && b.ledger);
assert.equal(a.ledger!.head, b.ledger!.head);
assert.equal(a.proof?.text, b.proof?.text);
assert.ok((a.reconstructionResidualMax ?? 1) < 1e-12);

console.log('HCC sound reduction activity...');
const reducible = solveProblem({ problem:'sat', profile:'hcc', input:`p cnf 3 4\n1 0\n1 2 0\n1 2 3 0\n1 -1 0`, replaySeed:'reduce-test' });
assert.equal(reducible.status, 'SAT');
assert.ok(reducible.operations.hccCollapses > 0);

console.log('Adversarial benchmark smoke test...');
const bench = runBenchmark('sat', 'bench-test', undefined, true);
assert.equal(bench.points.length, 24);
assert.equal(bench.fits.length, 12);
assert.equal(bench.families.length, 4);
assert.ok(bench.points.every(p => p.verified));
assert.ok(bench.points.some(p => p.family === 'pigeonhole-unsat'));
assert.ok(bench.points.some(p => p.family === 'tseitin-parity-unsat'));
console.log('All HCC v0.3 core tests passed.');
