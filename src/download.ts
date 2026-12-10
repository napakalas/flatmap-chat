// The full result of an answer as CSV or JSON, for download. Pure functions: the panel turns
// them into files (Blob + link); tests can check them directly.

import type { ResultTable } from './types.ts';

/** RFC 4180 CSV: fields with a comma, quote or line break are quoted, quotes doubled. */
export function toCSV(t: ResultTable): string {
  const cell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return [t.columns, ...t.rows].map((r) => r.map((v) => cell(v ?? '')).join(',')).join('\r\n') + '\r\n';
}

/** What each column holds, for the JSON download. */
export const COLUMN_INFO: Record<string, string> = {
  population_id: 'neuron population ID (SCKAN)',
  population: 'short name of the population on this map',
  route: 'route of the population: soma to terminals, via nerves and ganglia',
  phenotypes: 'SCKAN phenotypes of the population, separated by "; "',
  species: 'species the population or cell type is recorded for',
  cell_id: 'cell precision (cell type) ID (NPO)',
  cell_type: 'label of the cell type',
  role: 'what part of the population is at the structure: terminal, sensory ending, soma or route (axon, nerve)',
  structure: 'the anatomical structure, with what it lies within ("X in Y")',
  structure_ids: 'term IDs of the structure and of what it lies within, separated by " ; "',
  shared_nodes: 'anatomical nodes the cell type shares with the population',
  part_there: 'which part of the cell type is at the place (soma, sensory terminal, …)',
  genes: 'genes the cell type expresses, separated by "; "',
  detail: 'what was found for this row',
};

/** JSON: the context (question, map, how it was found), the columns described, one object per row. */
export function toJSON(t: ResultTable, meta: Record<string, unknown> = {}): string {
  const { map: extraMap, ...rest } = meta as { map?: Record<string, unknown> };
  const context = t.context ? { ...t.context, map: { ...(extraMap ?? {}), ...t.context.map } } : (extraMap ? { map: extraMap } : {});
  return JSON.stringify({
    ...context, ...rest,
    columns: t.columns.map((c) => ({ name: c, description: COLUMN_INFO[c] ?? '' })),
    rows: t.rows.map((r) => Object.fromEntries(t.columns.map((c, i) => [c, r[i] ?? '']))),
  }, null, 2);
}

/** "Perturbation: vagus nerve" -> "perturbation-vagus-nerve" */
export function fileName(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'result';
}
