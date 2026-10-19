import type { SATInstance, TSPInstance } from './types';

export function parseDimacs(text: string): SATInstance {
  const clauses: number[][] = [];
  let declaredVars = 0;
  let current: number[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('c')) continue;
    if (line.startsWith('p')) {
      const parts = line.split(/\s+/);
      if (parts[1]?.toLowerCase() !== 'cnf') throw new Error('DIMACS header must be: p cnf <variables> <clauses>');
      declaredVars = Number(parts[2]);
      if (!Number.isInteger(declaredVars) || declaredVars < 0) throw new Error('Invalid DIMACS variable count.');
      continue;
    }
    for (const token of line.split(/\s+/)) {
      const lit = Number(token);
      if (!Number.isInteger(lit)) throw new Error(`Invalid DIMACS literal: ${token}`);
      if (lit === 0) {
        if (current.length === 0) clauses.push([]);
        else clauses.push(current);
        current = [];
      } else {
        current.push(lit);
        declaredVars = Math.max(declaredVars, Math.abs(lit));
      }
    }
  }
  if (current.length) clauses.push(current);
  if (!clauses.length) throw new Error('No clauses found. Supply DIMACS CNF input.');
  for (const clause of clauses) {
    for (const lit of clause) if (Math.abs(lit) > declaredVars) throw new Error('Literal exceeds declared variable count.');
  }
  return { variables: declaredVars, clauses };
}

function euclideanDistances(coords: Array<{ x: number; y: number }>): number[][] {
  return coords.map((a, i) => coords.map((b, j) => i === j ? 0 : Math.hypot(a.x - b.x, a.y - b.y)));
}

export function parseTsp(text: string): TSPInstance {
  const lines = text.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const nameLine = lines.find(l => /^NAME\s*:/i.test(l));
  const name = nameLine?.split(':').slice(1).join(':').trim() || 'Custom TSP';
  const section = lines.findIndex(l => /^NODE_COORD_SECTION$/i.test(l));
  const coords: Array<{ x: number; y: number }> = [];
  if (section >= 0) {
    for (let i = section + 1; i < lines.length; i++) {
      if (/^(EOF|DISPLAY_DATA_SECTION|EDGE_WEIGHT_SECTION)$/i.test(lines[i])) break;
      const parts = lines[i].split(/\s+/).map(Number);
      if (parts.length >= 3 && parts.every(Number.isFinite)) coords.push({ x: parts[1], y: parts[2] });
    }
  } else {
    for (const line of lines) {
      if (/^(NAME|TYPE|COMMENT|DIMENSION|EDGE_WEIGHT_TYPE)\s*:/i.test(line)) continue;
      const parts = line.split(/[\s,]+/).map(Number);
      if (parts.length === 2 && parts.every(Number.isFinite)) coords.push({ x: parts[0], y: parts[1] });
      else if (parts.length >= 3 && parts.every(Number.isFinite)) coords.push({ x: parts[parts.length - 2], y: parts[parts.length - 1] });
    }
  }
  if (coords.length < 3) throw new Error('TSP input needs at least 3 coordinate points (x,y) or a TSPLIB NODE_COORD_SECTION.');
  if (coords.length > 22) throw new Error('Browser exact mode currently caps TSP at 22 cities to protect the UI. Use benchmark/source kernels for larger research runs.');
  return { name, coordinates: coords, distances: euclideanDistances(coords) };
}

export function satToDimacs(instance: SATInstance): string {
  return `p cnf ${instance.variables} ${instance.clauses.length}\n${instance.clauses.map(c => `${c.join(' ')} 0`).join('\n')}`;
}

export function tspToText(coords: Array<{ x: number; y: number }>): string {
  return coords.map(p => `${p.x.toFixed(6)}, ${p.y.toFixed(6)}`).join('\n');
}
