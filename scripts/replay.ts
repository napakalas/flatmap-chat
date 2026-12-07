// Record / replay competency query responses, so tests and the eval run without a server.
//   CQ_SERVER=http://localhost:8765 npm test   -> calls the server and records into the fixture
//   npm test                                   -> replays from the fixture (no network)
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { CompetencyClient } from '../src/executor.ts';
import { HttpCompetencyClient } from '../src/executor.ts';
import type { Row } from '../src/types.ts';

export class ReplayCompetency implements CompetencyClient {
  calls: { queryId: string; params: Record<string, string | string[]> }[] = [];
  private live?: CompetencyClient;
  private store: Record<string, Row[] | { error: string }>;
  private file: string;
  constructor(file: string, serverUrl = process.env.CQ_SERVER) {
    this.file = file;
    this.live = serverUrl ? new HttpCompetencyClient(serverUrl) : undefined;
    const stored: Record<string, Row[] | { error: string }> = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
    this.store = {};
    for (const [k, v] of Object.entries(stored)) {          // re-key: value order doesn't matter
      const i = k.indexOf(' ');
      this.store[ReplayCompetency.key(k.slice(0, i), Object.fromEntries(JSON.parse(k.slice(i + 1))))] = v;
    }
  }
  /** Request key: parameter names and values sorted, as the server treats value lists as sets. */
  static key(queryId: string, params: Record<string, string | string[]>): string {
    const p = Object.keys(params).sort().map((k) => [k, ([] as string[]).concat(params[k]).slice().sort()]);
    return `${queryId} ${JSON.stringify(p)}`;
  }
  async run(queryId: string, params: Record<string, string | string[]>): Promise<Row[]> {
    this.calls.push({ queryId, params });
    const key = ReplayCompetency.key(queryId, params);
    if (this.live) {
      try {
        const rows = await this.live.run(queryId, params);
        this.store[key] = rows; this.save();
        return rows;
      } catch (err) {
        this.store[key] = { error: (err as Error).message }; this.save();
        throw err;
      }
    }
    const hit = this.store[key];
    if (hit === undefined) throw new Error(`no recorded response for ${key} (record with CQ_SERVER=...)`);
    if (!Array.isArray(hit)) throw new Error(hit.error);
    return hit;
  }
  private save() { mkdirSync(dirname(this.file), { recursive: true }); writeFileSync(this.file, JSON.stringify(this.store)); }
}
