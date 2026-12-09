// The schema graph: which kinds of thing the map's knowledge connects, and the competency
// query (or local index) that follows each connection. A question whose subject and target
// are not directly connected ("do these populations have gene expression?") is answered by
// following a path through the graph, and the path is shown, so the answer can say honestly
// what it went through ("populations don't carry gene expression; cell types do").
//
// Intents (catalog/intents.json) stay the shortcuts for one-step questions; the planner only
// takes questions that need more than one step, or a yes/no answer over a set.

import type { Concept } from './frame.ts';

export interface Edge {
  from: Concept;
  to: Concept;
  /** how the two are related, as a phrase: "<from> <how> <to>" */
  how: string;
  /** where the connection comes from */
  source: string;
}

export const SCHEMA: Edge[] = [
  { from: 'Population', to: 'Cell', how: 'share anatomical nodes with', source: 'query 36 (loaded with the map)' },
  { from: 'Cell', to: 'Population', how: 'share anatomical nodes with', source: 'query 37' },
  { from: 'Cell', to: 'GeneExpression', how: 'express', source: 'query 34 (nucleic acid expression)' },
  { from: 'Population', to: 'Soma', how: 'have their soma in', source: 'query 43' },
  { from: 'Population', to: 'Location', how: 'pass through', source: 'query 43' },
  { from: 'Population', to: 'Nerve', how: 'travel in', source: 'query 43' },
  { from: 'Cell', to: 'Location', how: 'are located in', source: 'query 35' },
  { from: 'Cell', to: 'Soma', how: 'have their soma in', source: 'query 35' },
];

/** Shortest path of edges from one kind to another (undefined when they aren't connected). */
export function schemaPath(from: Concept, to: Concept): Edge[] | undefined {
  if (from === to) return [];
  const prev = new Map<Concept, Edge>();
  const queue: Concept[] = [from];
  const seen = new Set<Concept>([from]);
  while (queue.length) {
    const c = queue.shift()!;
    for (const e of SCHEMA.filter((x) => x.from === c)) {
      if (seen.has(e.to)) continue;
      seen.add(e.to); prev.set(e.to, e); queue.push(e.to);
      if (e.to === to) {
        const path: Edge[] = [];
        for (let n: Concept = to; n !== from; n = prev.get(n)!.from) path.unshift(prev.get(n)!);
        return path;
      }
    }
  }
  return undefined;
}

const NAMES: Record<Concept, string> = {
  Population: 'populations', Cell: 'cell types', GeneExpression: 'gene expression', Soma: 'somas',
  Location: 'places', Nerve: 'nerves',
};
export function conceptName(c: Concept): string { return NAMES[c]; }

/** "populations → cell types (query 36) → gene expression (query 34)" */
export function describePath(from: Concept, path: Edge[]): string {
  return [NAMES[from], ...path.map((e) => `${NAMES[e.to]} (${e.source.replace(/ \(.*\)$/, '')})`)].join(' → ');
}
