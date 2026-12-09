// What a question asks, read from its wording alone (no map data): the question form, whether
// it is negated, and which kinds of thing it names, in order. Parts of speech come from
// compromise (a small rule-based tagger, ~270 KB, no model download), so words like "within",
// "get", "these" or "does" are known to be grammar, not names to look up.
//
//   "motoric populations with gene expression" -> list,    target Population, linked GeneExpression
//   "do they have gene expression"             -> confirm, target GeneExpression
//   "how many cell types are in the DRG?"      -> count,   target Cell
//   "where are their somas?"                   -> where,   target Soma
//   "how does kblad 1 reach the bladder?"      -> how

import nlp from 'compromise/two';
import { normalize } from './lexicon.ts';

/** What kind of answer the question wants. */
export type Form = 'list' | 'where' | 'count' | 'confirm' | 'how' | 'describe';

/** Kinds of thing a question can ask about (the nodes of the schema graph in planner.ts). */
export type Concept = 'Population' | 'Cell' | 'Nerve' | 'Soma' | 'Location' | 'GeneExpression';

export interface Frame {
  form: Form;
  negated: boolean;
  /** the kinds named, in order; `linked` when introduced by "with", "having", "that express", … */
  concepts: { concept: Concept; at: number; linked: boolean }[];
  /** what is asked for: the first kind named that is not a constraint */
  target?: Concept;
  /** constraints on the target ("populations with gene expression") */
  linked: Concept[];
  /** normalised words that are grammar (prepositions, determiners, pronouns, verbs, …), never names */
  grammar: Set<string>;
  /** the same for verbs and adverbs: grammar unless a name on the map uses the word */
  verbs: Set<string>;
}

const CONCEPT_WORDS: [Concept, RegExp][] = [
  ['GeneExpression', /\b(?:gene expressions?|genes?|express(?:es|ed|ing|ion)?)\b/g],
  ['Cell', /\b(?:cell types?|cell precisions?|neuron precisions?|precisions?|cells?)\b/g],
  ['Soma', /\b(?:somas?|somata|cell bod(?:y|ies))\b/g],
  ['Nerve', /\bnerves?\b/g],
  ['Population', /\b(?:neuron populations?|populations?|neurons?|pathways?)\b/g],
];
const LINKERS = /\b(?:with|having|that have|which have|that has|which has|that express|which express|expressing|containing|carrying)\s+(?:\w+\s+){0,2}$/;
const CONFIRM_START = /^\s*(?:do|does|did|is|are|was|were|isn'?t|aren'?t|doesn'?t|don'?t|can|could|has|have|had|will|would|should)\b/i;
const GRAMMAR_TAGS = ['Preposition', 'Determiner', 'Conjunction', 'Pronoun', 'QuestionWord', 'Copula', 'Auxiliary', 'Negative', 'Modal'];
const CONTENT_TAGS = ['Noun', 'Adjective', 'Value', 'Acronym'];

export function parseFrame(query: string): Frame {
  const text = query.toLowerCase().replace(/[?!.]+\s*$/, '');
  const grammar = new Set<string>(), verbs = new Set<string>();
  let negated = false;
  let firstTags: string[] = [];
  const doc = nlp(query).terms().json() as { terms: { text: string; tags: string[] }[] }[];
  doc.forEach((t, i) => {
    const term = t.terms[0];
    if (!term) return;
    const tags = term.tags;
    if (i === 0) firstTags = tags;
    if (tags.includes('Negative')) negated = true;
    const content = CONTENT_TAGS.some((c) => tags.includes(c)) && !tags.includes('Pronoun');
    const words = normalize(term.text);
    if (!content && GRAMMAR_TAGS.some((g) => tags.includes(g))) words.forEach((w) => grammar.add(w));
    else if (!content && (tags.includes('Adverb') || (tags.includes('Verb') && !tags.includes('Gerund')))) words.forEach((w) => verbs.add(w));
  });
  if (/\b(?:not|no|none|never)\b|n'?t\b/.test(text)) negated = true;

  let form: Form = 'list';
  if (/^\s*how\s+(?:many|much)\b|\b(?:number of|count)\b/.test(text)) form = 'count';
  else if (/^\s*how\b/.test(text)) form = 'how';
  else if (/^\s*where\b|\bwhere\s+(?:are|is|do|does)\b/.test(text)) form = 'where';
  else if (CONFIRM_START.test(text) || (firstTags.includes('Copula') && !firstTags.includes('QuestionWord'))) form = 'confirm';
  else if (/^\s*(?:tell me about|describe|what is|what's|what are)\b/.test(text) && !CONCEPT_WORDS.some(([, re]) => text.match(re))) form = 'describe';

  const concepts: Frame['concepts'] = [];
  const taken: [number, number][] = [];
  for (const [concept, re] of CONCEPT_WORDS) {
    for (const m of text.matchAll(re)) {
      const at = m.index!, end = at + m[0].length;
      if (taken.some(([a, b]) => at < b && end > a)) continue;   // "cell bodies" is a soma, not a cell
      taken.push([at, end]);
      concepts.push({ concept, at, linked: LINKERS.test(text.slice(0, at)) });
    }
  }
  concepts.sort((a, b) => a.at - b.at);
  const target = concepts.find((c) => !c.linked)?.concept;
  const linked = [...new Set(concepts.filter((c) => c.linked && c.concept !== target).map((c) => c.concept))];
  return { form, negated, concepts, target, linked, grammar, verbs };
}

/** Short wording of a form for the interpretation chips (undefined for a plain list). */
export function formLabel(form: Form): string | undefined {
  return { list: undefined, where: 'where', count: 'how many', confirm: 'yes / no', how: 'how', describe: undefined }[form];
}
