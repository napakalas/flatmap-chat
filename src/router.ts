// Intent router. Tiers:
//   1. type pruning: drop intents whose required slots cannot be filled by the linked entities
//   2. rule score: cue words + slot fit + example overlap on the masked query
//   3. optional embedder (e.g. transformers.js MiniLM) re-scores against examples
//   4. optional LLM picks among the top-3 with constrained JSON (see chat.ts)

import type { Catalog, Intent, LinkResult, Mention, RouteCandidate, RouteResult } from './types.ts';
import { SLOT_ACCEPTS } from './types.ts';
import { normalize } from './lexicon.ts';

/** Separator for a slot holding several IDs. */
export const MULTI_SEP = ' ; ';

export interface Embedder {
  embed(texts: string[]): Promise<Float32Array[]>;
}

export class Router {
  private exampleVecs = new Map<string, Float32Array[]>();
  readonly catalog: Catalog;
  private embedder?: Embedder;
  constructor(catalog: Catalog, embedder?: Embedder) {
    this.catalog = catalog;
    this.embedder = embedder;
  }

  /** Pre-embed example questions once (call after the embedding model is loaded). */
  async warmUp(embedder?: Embedder): Promise<void> {
    if (embedder) this.embedder = embedder;
    if (!this.embedder) return;
    for (const it of this.catalog.intents) {
      if (it.examples.length) this.exampleVecs.set(it.id, await this.embedder.embed(it.examples));
    }
  }

  intent(id: string): Intent | undefined {
    return this.catalog.intents.find((i) => i.id === id);
  }

  async route(link: LinkResult, carry: Record<string, string> = {}): Promise<RouteResult> {
    const maskedTokens = link.masked.split(' ');
    // cue words count only outside recognised names: "nerve" in "bladder nerve" or
    // "first thoracic spinal nerve" is part of the name, not a question about nerves
    const outside = link.tokens.map((t, i) => link.mentions.some((m) => i >= m.start && i < m.end) ? '\u00a7' : t);
    const raw = ' ' + outside.join(' ') + ' ';
    const cands: RouteCandidate[] = [];

    for (const intent of this.catalog.intents) {
      if (intent.executor.kind === 'competency' && !intent.examples.length) continue;
      if (!intent.examples.length && !intent.cues.length) continue; // internal/fallback intents
      const { slots, missing, unused } = fillSlots(intent, link.mentions, carry);
      if (missing.length) continue; // tier 1: type pruning

      let score = 0;
      let cueHits = 0;
      // cue words (normalized like the query); longer cues weigh more
      for (const cue of intent.cues) {
        const c = ' ' + normalize(cue).join(' ') + ' ';
        if (c.trim() && raw.includes(c)) { score += 1 + 0.5 * (c.trim().split(' ').length - 1); cueHits++; }
      }
      // slot fit: reward intents that use all mentions; penalize leftovers
      const nSlots = Object.keys(slots).length;
      score += 0.8 * nSlots - 0.6 * unused;
      // example overlap (bag of words on masked text)
      score += 1.5 * bestJaccard(maskedTokens, intent.examples);
      // tiny prior so 'populations_involving' is the generic fallback for one location
      if (intent.id === 'populations_involving') score -= 0.3;
      cands.push({ intent, score, slots, missing, cueHits });
    }

    if (this.embedder && this.exampleVecs.size && cands.length) {
      const [q] = await this.embedder.embed([link.masked]);
      for (const c of cands) {
        const vecs = this.exampleVecs.get(c.intent.id);
        if (vecs) c.score += 3 * Math.max(...vecs.map((v) => cosine(q, v)));
      }
    }

    cands.sort((a, b) => b.score - a.score);
    const margin = cands.length > 1 ? cands[0].score - cands[1].score : Infinity;
    return { candidates: cands, confident: cands.length > 0 && margin >= 0.75, via: this.embedder ? 'embeddings' : 'rules' };
  }
}

/** Assign linked entities (best candidate) to an intent's typed slots, in order. */
export function fillSlots(intent: Intent, mentions: Mention[], carry: Record<string, string> = {}) {
  const slots: Record<string, string> = {};
  const usedIdx = new Set<number>();
  for (const [name, spec] of Object.entries(intent.slots)) {
    const idx = mentions.findIndex((m, i) => !usedIdx.has(i) && SLOT_ACCEPTS[spec.type].includes(m.candidates[0].type));
    if (idx >= 0) {
      const m = mentions[idx];
      // An attribute name can have several IDs (e.g. a TEMPIND placeholder and an NCBIGene ID):
      // pass them all; competency queries accept several values.
      if (m.candidates[0].type === 'Species') {
        // a species question can name several species: take them all
        const all = mentions.map((x, i) => [x, i] as const).filter(([x, i]) => !usedIdx.has(i) && x.candidates[0].type === 'Species');
        slots[name] = [...new Set(all.map(([x]) => x.candidates[0].iri))].join(MULTI_SEP);
        all.forEach(([, i]) => usedIdx.add(i));
        continue;
      }
      slots[name] = m.candidates[0].type === 'Attribute'
        ? [...new Set(m.candidates.filter((c) => c.type === 'Attribute').map((c) => c.iri))].join(MULTI_SEP)
        : m.candidates[0].iri;
      usedIdx.add(idx);
    }
    else if (carry[name]) slots[name] = carry[name];
  }
  const missing = Object.entries(intent.slots).filter(([n, s]) => s.required && !slots[n]).map(([n]) => n);
  // Species mentions that no slot takes are handled by the chat (map switch), not counted as leftovers.
  const unused = mentions.filter((m, i) => !usedIdx.has(i) && m.candidates[0].type !== 'Species').length;
  return { slots, missing, unused };
}

function bestJaccard(q: string[], examples: string[]): number {
  const qs = new Set(q);
  let best = 0;
  for (const ex of examples) {
    const es = new Set(exampleTokens(ex));
    let inter = 0;
    for (const t of qs) if (es.has(t)) inter++;
    const j = inter / (qs.size + es.size - inter || 1);
    if (j > best) best = j;
  }
  return best;
}

const exCache = new Map<string, string[]>();
function exampleTokens(ex: string): string[] {
  let t = exCache.get(ex);
  if (!t) {
    t = ex.split(/(\{\w+\})/).flatMap((part) => (/^\{\w+\}$/.test(part) ? [part] : normalize(part)));
    exCache.set(ex, t);
  }
  return t;
}

function cosine(a: Float32Array, b: Float32Array): number {
  let d = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return d / (Math.sqrt(na * nb) || 1);
}
