import type { SolveRequest, SolveResult } from './types';
import type { ProgressSink } from './solver-common';
import { solveSAT } from './sat-solver';
import { solveTSP } from './tsp-solver';

export function solveProblem(request: SolveRequest, progress?: ProgressSink, cancelled?: () => boolean): SolveResult {
  if (request.problem === 'sat') return solveSAT(request, progress, cancelled);
  return solveTSP(request, progress, cancelled);
}
