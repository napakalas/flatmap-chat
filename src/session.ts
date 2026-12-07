// Conversation state owned by the app (not by any LLM). Works identically with
// or without WebLLM / Chrome AI. Persist with toJSON()/fromJSON() per map.

import type { Answer, LinkResult } from './types.ts';

export interface Turn { query: string; intentId?: string; slots?: Record<string, string>; resultIds?: string[]; }

export interface SessionState {
  mapIri: string;
  taxon: string;
  turns: Turn[];
  focus: { intentId?: string; slots: Record<string, string>; resultIds: string[]; resultType?: 'Population' | 'Cell' };
  mapSelection: { iri: string; type: 'Population' | 'Location' | 'Cell' }[];
}

const PRONOUNS = new Set(['they', 'them', 'those', 'these', 'their', 'it', 'its', 'ones', 'one']);
const DEICTIC = new Set(['this', 'selected', 'here', 'selection', 'clicked']);
const FOLLOW_START = ['and', 'what about', 'how about', 'also', 'only', 'just'];

export class Session {
  state: SessionState;

  constructor(mapIri: string, taxon: string, state?: SessionState) {
    this.state = state ?? { mapIri, taxon, turns: [], focus: { slots: {}, resultIds: [] }, mapSelection: [] };
  }

  /** Called by flatmapvuer when the user clicks a feature/path on the map. */
  select(iri: string, type: 'Population' | 'Location' | 'Cell'): void {
    this.state.mapSelection = [{ iri, type }];
  }

  record(query: string, answer: Answer): void {
    const t: Turn = { query, intentId: answer.intentId, slots: answer.slots, resultIds: answer.resultIds };
    this.state.turns.push(t);
    if (this.state.turns.length > 50) this.state.turns.shift();
    if (answer.intentId) {
      this.state.focus = {
        intentId: answer.intentId,
        slots: { ...(answer.slots ?? {}) },
        resultIds: answer.resultIds ?? this.state.focus.resultIds,
        resultType: answer.resultIds ? answer.resultType ?? 'Population' : this.state.focus.resultType,
      };
    }
  }

  /** Words the session rules understand (pronouns, "this", "only", "also", ...). */
  isSessionWord(t: string): boolean {
    return PRONOUNS.has(t) || DEICTIC.has(t) || FOLLOW_START.some((f) => f.split(' ').includes(t));
  }

    /** Signals used to resolve follow-ups. */
  analyse(link: LinkResult) {
    const toks = link.tokens;
    const text = toks.join(' ');
    return {
      pronoun: toks.some((t) => PRONOUNS.has(t)),
      deictic: toks.some((t) => DEICTIC.has(t)),
      followStart: FOLLOW_START.some((f) => text === f || text.startsWith(f + ' ')),
      short: toks.length <= 5,
    };
  }

  toJSON(): SessionState { return this.state; }
  static fromJSON(s: SessionState): Session { return new Session(s.mapIri, s.taxon, s); }
}
