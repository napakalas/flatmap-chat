// Runs intents against flatmap-server competency queries. Every request carries
// source_id = the open map's UUID, so the server answers for that map and its SCKAN release.

import type { Intent, Row, ScriptStep } from './types.ts';

export interface CompetencyClient {
  /** `signal` is aborted when the chat stops waiting for the answer (optional to support). */
  run(queryId: string, params: Record<string, string | string[]>, signal?: AbortSignal): Promise<Row[]>;
}

/** Array results (synonym, taxon_id, connected_paths_0, ...) are joined with this separator. */
export const LIST_SEP = ' ; ';

/**
 * flatmap-server competency API: POST <server>/competency/query/
 *   { query_id, parameters: [{ column: <parameter id>, value: string | string[] }] }
 * -> { query_id, results: { keys: string[], values: any[][] } } | { error }
 */
export class HttpCompetencyClient implements CompetencyClient {
  private baseUrl: string;
  constructor(serverUrl: string) { this.baseUrl = serverUrl.replace(/\/$/, ''); }
  async run(queryId: string, params: Record<string, string | string[]>, signal?: AbortSignal): Promise<Row[]> {
    const res = await fetch(`${this.baseUrl}/competency/query/`, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query_id: queryId,
        parameters: Object.entries(params).map(([column, value]) => ({ column, value })),
      }),
    });
    if (!res.ok) throw new Error(`competency query ${queryId} failed: ${res.status}`);
    return competencyRows(await res.json());
  }
}

export function competencyRows(data: any): Row[] {
  if (data?.error) throw new Error(String(data.error));
  const r = data?.results ?? data;
  if (!Array.isArray(r?.keys) || !Array.isArray(r?.values)) return [];
  return r.values.map((v: unknown[]) => Object.fromEntries(r.keys.map((k: string, i: number) => {
    const x = v[i];
    return [k, x == null ? undefined : Array.isArray(x) ? x.filter((y) => y != null).join(LIST_SEP) : String(x)];
  })));
}

/**
 * Values the catalog can refer to in `fixed` parameters ("$taxon"), and client-side checks that
 * script steps can use (phenotypes come from the map index, not the server).
 */
export interface ExecContext {
  sourceId: string;
  taxon?: string;
  hasPhenotype?: (populationId: string, phenotype: string) => boolean;
}

export class Executor {
  private cq?: CompetencyClient;
  ctx: ExecContext;
  constructor(cq: CompetencyClient | undefined, ctx: ExecContext) { this.cq = cq; this.ctx = ctx; }

  async run(intent: Intent, slots: Record<string, string>, signal?: AbortSignal): Promise<Row[]> {
    const ex = intent.executor;
    if (ex.kind === 'local') return [];
    if (ex.kind === 'intersect') {
      const results = await Promise.all(ex.parts.map((p) => this.query(p, slots, signal)));
      const sets = results.map((rows) => new Set(rows.map((r) => r.path_id).filter(Boolean)));
      return [...sets[0]].filter((p) => sets.every((s) => s.has(p))).map((path_id) => ({ path_id }));
    }
    if (ex.kind === 'script') return this.script(ex.steps, slots, signal);
    return this.query(ex, slots, signal);
  }

  /** Run a script: each step's rows are kept by step id; the last step's rows are the result. */
  private async script(steps: ScriptStep[], slots: Record<string, string>, signal?: AbortSignal): Promise<Row[]> {
    const done = new Map<string, Row[]>();
    const value = (ref: string): string | undefined => {
      if (!ref.startsWith('$')) return ref;
      const [name, column] = ref.slice(1).split('.');
      if (column === undefined) return slots[name];
      const rows = done.get(name);
      if (!rows) throw new Error(`script: step "${name}" has not run`);
      return [...new Set(rows.map((r) => r[column]).filter((v): v is string => !!v))].join(LIST_SEP);
    };
    let last: Row[] = [];
    for (const step of steps) {
      if ('query' in step) {
        const stepSlots: Record<string, string> = {};
        const params: Record<string, string> = {};
        for (const [param, ref] of Object.entries(step.params)) {
          const v = value(ref);
          if (!v) { last = []; break; }                       // nothing to ask about: the script finds nothing
          stepSlots[param] = v;
          params[param] = param;
        }
        if (Object.keys(params).length < Object.keys(step.params).length) { done.set(step.id, []); continue; }
        last = await this.query({ queryId: step.query, params }, stepSlots, signal);
      } else {
        const rows = done.get(step.from);
        if (!rows) throw new Error(`script: step "${step.from}" has not run`);
        if (step.op === 'select') {
          const cmp = (x: string | undefined) => {
            const a = Number(x), b = Number(step.value), num = !Number.isNaN(a) && !Number.isNaN(b);
            switch (step.cmp) {
              case 'eq': return num ? a === b : x === step.value;
              case 'ne': return num ? a !== b : x !== step.value;
              case 'lt': return num && a < b;
              case 'gt': return num && a > b;
              case 'in': return step.value.split(',').map((v) => v.trim()).some((v) => (num || !Number.isNaN(Number(v)) ? Number(x) === Number(v) : x === v));
            }
          };
          last = rows.filter((r) => cmp(r[step.column]));
        } else {
          const phen = value(step.phen);
          const has = this.ctx.hasPhenotype;
          last = phen && has ? rows.filter((r) => !!r[step.column] && has(r[step.column]!, phen)) : rows;
        }
      }
      done.set(step.id, last);
    }
    return last;
  }

  private query(ex: { queryId: string; params?: Record<string, string>; fixed?: Record<string, string | string[]> },
                slots: Record<string, string>, signal?: AbortSignal): Promise<Row[]> {
    if (!this.cq) throw new Error('This question needs flatmap-server (competency queries), which is not configured.');
    const params: Record<string, string | string[]> = {};
    for (const [slot, param] of Object.entries(ex.params ?? {}))
      if (slots[slot]) params[param] = slots[slot].split(LIST_SEP).map((v) => v.trim());
    for (const [param, value] of Object.entries(ex.fixed ?? {})) {
      const v = value === '$taxon' ? this.ctx.taxon : value;
      if (v === undefined) throw new Error(`This question needs the map's species, which is not known.`);
      params[param] = v;
    }
    params.source_id = this.ctx.sourceId;
    return this.cq.run(ex.queryId, params, signal);
  }
}
