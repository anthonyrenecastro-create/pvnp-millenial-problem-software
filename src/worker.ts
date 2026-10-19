/// <reference lib="webworker" />
import { solveProblem } from './solver';
import { runBenchmark } from './benchmark';
import type { WorkerIn, WorkerOut } from './types';

let cancelled = false;
const send = (message: WorkerOut) => self.postMessage(message);

self.onmessage = (event: MessageEvent<WorkerIn>) => {
  const msg = event.data;
  if (msg.type === 'cancel') { cancelled = true; return; }
  cancelled = false;
  try {
    if (msg.type === 'solve') {
      const result = solveProblem(msg.request, (message, fraction, hrm, directive) => send({ type: 'progress', message, fraction, hrm, directive }), () => cancelled);
      send({ type: 'result', result });
    } else if (msg.type === 'benchmark') {
      send({ type: 'progress', message: `Running matched ${msg.problem.toUpperCase()} scaling sweep…`, fraction: 0.05 });
      const result = runBenchmark(msg.problem, msg.replaySeed, () => cancelled);
      send({ type: 'benchmarkResult', result });
    }
  } catch (error) {
    send({ type: 'error', error: error instanceof Error ? error.message : String(error) });
  }
};
