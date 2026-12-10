// Conversation state owned by the app (not by any LLM). Works identically with
// or without a language model. Persist with toJSON()/fromJSON() per map.

import type { Answer, LinkResult } from './types.ts';

export interface Turn {
  query: string; intentId?: string; slots?: Record<string, string>; resultIds?: string[];
  /** the answer's first line ("Found 6 populations terminating in urinary bladder") */
  answer?: string;
  /** whether the question referred to the set before it ("which of them …") */
  onSet?: boolean;
}

export interface Focus {
  intentId?: string;
  slots: Record<string, string>;
  /** the current set: the last list of results, and what it is ("populations terminating in urinary bladder") */
  resultIds: string[];
  resultType?: 'Population' | 'Cell';
  setLabel?: string;
  /** the set before any phenotype filter, and the filters applied to it (the current set = base ∩ filters) */
  base?: { ids: string[]; label?: string };
  filters?: string[];
  /** the questions that made the current set, first to last ("which neurons innervate the bladder", "only the sympathetic ones") */
  setQuestions?: string[];
}

export interface SessionState {
  mapIri: string;
  taxon: string;
  turns: Turn[];
  focus: Focus;
  mapSelection: { iri: string; type: 'Population' | 'Location' | 'Cell' }[];
  /** the focus before the last turn, and whether that turn referred to the set: a correction replaces it */
  previous?: { focus: Focus; onSet: boolean };
}

const PRONOUNS = new Set(['they', 'them', 'those', 'these', 'their', 'it', 'its', 'ones', 'one']);
const DEICTIC = new Set(['this', 'selected', 'here', 'selection', 'clicked']);
const FOLLOW_START = ['and', 'what about', 'how about', 'also', 'only', 'just'];
/** Words that refer to the current set as a whole ("which of them", "from these", "among those"). */
// (tokens are normalised, so "ones" arrives as "one": "which ones", "which one")
const SET_WORDS = new Set(['they', 'them', 'those', 'these', 'their', 'ones', 'one', 'among', 'above']);
/** A correction of the previous question ("I mean …", "no, …", "actually …"). */
const CORRECTION_WORDS = new Set(['mean', 'meant', 'nope', 'actually', 'sorry', 'rather', 'said', 'instead', 'now']);
const CORRECTION = /^\s*(?:i\s+mean[t]?|no|nope|actually|sorry|rather|i\s+said)\b[\s,:;.!-]*/i;

/** The question without its correction prefix, or undefined if it isn't a correction. */
export function stripCorrection(query: string): string | undefined {
  const m = query.match(CORRECTION);
  if (!m) return undefined;
  const rest = query.slice(m[0].length).trim();
  return rest || undefined;
}

/** What a list answer is about, from its first line: "Found 6 populations terminating in urinary bladder:". */
function setLabelOf(text: string): string | undefined {
  const first = text.split('\n')[0];
  const m = first.match(/^(?:Found\s+)?\d+\s+(.+?)\s*[:.]?\s*$/);
  return m ? m[1].replace(/\s+on this map$/, '').replace(/\s+\(.*\)$/, '') : undefined;
}

export class Session {
  state: SessionState;

  constructor(mapIri: string, taxon: string, state?: SessionState) {
    this.state = state ?? { mapIri, taxon, turns: [], focus: { slots: {}, resultIds: [] }, mapSelection: [] };
  }

  /** Called by flatmapvuer when the user clicks a feature/path on the map. */
  select(iri: string, type: 'Population' | 'Location' | 'Cell'): void {
    this.state.mapSelection = [{ iri, type }];
  }

  /**
   * After each answer. `before` is the focus the question was asked in and `onSet` whether it
   * referred to the current set; both are kept so that a correction can replace this turn.
   */
  record(query: string, answer: Answer, before?: Focus, onSet = false): void {
    const t: Turn = { query, intentId: answer.intentId, slots: answer.slots, resultIds: answer.resultIds,
                      answer: answer.text.split('\n')[0].replace(/:$/, ''), onSet };
    this.state.turns.push(t);
    if (this.state.turns.length > 50) this.state.turns.shift();
    this.state.previous = { focus: before ?? this.state.focus, onSet };
    if (answer.intentId) {
      // an answer about the same members ("where are their somas?") keeps the set as it was
      const prev = this.state.focus;
      const same = !!answer.resultIds?.length && !answer.setLabel && !answer.setBase && answer.resultIds.length === prev.resultIds?.length
        && (answer.resultType ?? 'Population') === (prev.resultType ?? 'Population')
        && answer.resultIds.every((id) => prev.resultIds.includes(id));
      const newSet = !!answer.resultIds?.length && !same;
      this.state.focus = {
        intentId: answer.intentId,
        slots: { ...(answer.slots ?? {}) },
        resultIds: newSet ? answer.resultIds! : this.state.focus.resultIds,
        resultType: newSet ? answer.resultType ?? 'Population' : this.state.focus.resultType,
        setLabel: newSet ? answer.setLabel ?? setLabelOf(answer.text) : this.state.focus.setLabel,
        base: newSet ? undefined : this.state.focus.base,
        filters: newSet ? undefined : this.state.focus.filters,
        // a set made from the set before it (a filter, "which of them …") keeps how that one was made
        setQuestions: newSet ? [...(onSet ? prev.setQuestions ?? [] : []), query] : prev.setQuestions,
      };
      if (newSet) {
        // a filtered list keeps the list it came from; any other list is its own base
        this.state.focus.base = answer.setBase ?? { ids: answer.resultIds!, label: this.state.focus.setLabel };
        this.state.focus.filters = answer.setBase ? answer.setFilters ?? [] : [];
      }
    }
  }

  /** Words the session rules understand (pronouns, "this", "only", "also", ...). */
  isSessionWord(t: string): boolean {
    return PRONOUNS.has(t) || DEICTIC.has(t) || SET_WORDS.has(t) || CORRECTION_WORDS.has(t)
      || FOLLOW_START.some((f) => f.split(' ').includes(t));
  }

    /** Signals used to resolve follow-ups. */
  analyse(link: LinkResult) {
    const toks = link.tokens;
    const text = toks.join(' ');
    return {
      setRef: toks.some((t) => SET_WORDS.has(t)),
      pronoun: toks.some((t) => PRONOUNS.has(t)),
      deictic: toks.some((t) => DEICTIC.has(t)),
      followStart: FOLLOW_START.some((f) => text === f || text.startsWith(f + ' ')),
      short: toks.length <= 5,
    };
  }

  toJSON(): SessionState { return this.state; }
  static fromJSON(s: SessionState): Session { return new Session(s.mapIri, s.taxon, s); }
}
