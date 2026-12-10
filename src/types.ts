// Shared types for flatmap-chat.

/**
 * Entity types the linker can produce. Nerve is a kind of Location. All IDs are the
 * CURIEs competency queries use (UBERON:0001255, ilxtr:neuron-type-keast-1, npokb:982,
 * TEMPIND:Atf3, NCBITaxon:9606); phenotypes use the chat's own `phen:` concepts.
 * Evidence (PMID:…, DOI) is recognised by pattern, not by name.
 */
export type EntityType = 'Population' | 'Location' | 'Nerve' | 'Phenotype' | 'Species' | 'Set' | 'Cell' | 'Attribute' | 'Evidence';

/** Slot type compatibility: a slot of type key accepts entities of these types. */
export const SLOT_ACCEPTS: Record<EntityType, EntityType[]> = {
  Population: ['Population'],
  Location: ['Location', 'Nerve'],
  Nerve: ['Nerve'],
  Phenotype: ['Phenotype'],
  Species: ['Species'],
  Set: ['Set'],
  Cell: ['Cell'],
  Attribute: ['Attribute'],
  Evidence: ['Evidence'],
};

export interface LexiconEntry {
  iri: string;
  type: EntityType;
  label: string;        // preferred label, for display
  name: string;         // the surface form that was indexed (label, synonym, abbreviation)
  isPreferred: boolean; // name === preferred label
  onMap: boolean;       // drawn on / used by the current map
  /** Short abbreviations (DRG, SCG, gV, 10n) only match with the same letter case. */
  caseSensitive?: boolean;
}

export interface Mention {
  span: string;          // normalized surface text
  start: number;         // token offsets in the normalized query
  end: number;
  candidates: LexiconEntry[]; // ranked, best first
  fuzzy: boolean;
}

export interface LinkResult {
  tokens: string[];
  mentions: Mention[];
  masked: string;        // e.g. "which neurons innervate the {LOCATION}"
}

export interface SlotSpec { type: EntityType; required: boolean; }

export interface Intent {
  id: string;
  slots: Record<string, SlotSpec>;
  cues: string[];
  examples: string[];
  executor:
    /**
     * params: slot name -> competency parameter id; fixed: parameter -> value ("$taxon" = the
     * map's species). source_id (the map UUID) is always added.
     */
    | { kind: 'competency'; queryId: string; params?: Record<string, string>; fixed?: Record<string, string | string[]> }
    /** answered from the map index alone (phenotype lists, counts, highlighting) */
    | { kind: 'local' }
    /** several competency queries; the neuron populations (path_id) found by all of them */
    | { kind: 'intersect'; parts: { queryId: string; params?: Record<string, string>; fixed?: Record<string, string | string[]> }[] }
    /** a fixed plan of steps: competency queries and operations on their rows (ARCHITECTURE 8.1) */
    | { kind: 'script'; steps: ScriptStep[] };
  answer: string;
  fallback?: string;
  /** For population_nodes answers: what the nodes are (soma, terminals, route). */
  role?: string;
  /** For population lists from a query about one population: leave that population out. */
  exclude_self?: boolean;
  /** The query takes one ID only: follow-ups over several results run it once per ID. */
  single?: boolean;
}

/**
 * One step of a script. A query step's params map competency parameters to "$slot" (a slot of
 * the question) or "$step.column" (the distinct values of a column of an earlier step's rows).
 * Operation steps work on an earlier step's rows, in code:
 *   select:    keep rows whose column compares with a value (eq, ne, lt, gt; in: one of a comma list)
 *   phenotype: keep rows whose population column has the phenotype in "$slot"
 * The script's result is the last step's rows.
 */
export type ScriptStep =
  | { id: string; query: string; params: Record<string, string> }
  | { id: string; op: 'select'; from: string; column: string; cmp: 'eq' | 'ne' | 'lt' | 'gt' | 'in'; value: string }
  | { id: string; op: 'phenotype'; from: string; column: string; phen: string };

export interface Catalog { version: number; intents: Intent[]; }

export interface RouteCandidate {
  intent: Intent;
  score: number;
  slots: Record<string, string>;    // slot name -> IRI
  missing: string[];                // required slots not filled
  cueHits?: number;                 // cue words of the intent found in the question
}

export interface RouteResult {
  candidates: RouteCandidate[];     // ranked
  confident: boolean;
  via: 'rules' | 'embeddings' | 'llm' | 'followup';
}

export type Row = Record<string, string | undefined>;

export interface Answer {
  text: string;
  /** For a list: what the list is ("populations terminating in urinary bladder"), so follow-ups can refer to it. */
  setLabel?: string;
  /** For a filtered list: the list it was filtered from, and the phenotype filters applied to it. */
  setBase?: { ids: string[]; label?: string };
  setFilters?: string[];
  intentId?: string;
  slots?: Record<string, string>;
  rows?: Row[];
  /** For the map viewer: neuron populations (path IDs) and anatomical terms to highlight. */
  highlight?: { populations: string[]; terms: string[] };
  /** Shown as editable chips: what the system understood. */
  interpretation?: { label: string; value: string; iri?: string }[];
  /** When ambiguous: choices to show as buttons. Each choice is a full query to resend. */
  choices?: { label: string; query: string }[];
  /** IDs of the populations or cells in the answer, for follow-ups ("those", "they"). */
  resultIds?: string[];
  /** What resultIds are; default Population. */
  resultType?: 'Population' | 'Cell';
  /** The answer's list items (nerves, structures, …), so answers for several subjects can be combined. */
  items?: string[];
  /** For a yes/no question: the answer (shown first, "Yes. …" / "No. …"). */
  verdict?: boolean;
  /** The full result as a table, for download (the text shows a summary). */
  table?: ResultTable;
}

/** A result as rows and columns: every row of it, where the text only shows the first few. */
export interface ResultTable {
  /** file name without extension, e.g. "perturbation-vagus-nerve" */
  name: string;
  columns: string[];
  rows: string[][];
  /** What the table answers and how it was found (added by the chat; kept in the JSON download). */
  context?: TableContext;
}

export interface TableContext {
  question: string;
  /** the answer's first line, e.g. "Found 6 populations terminating in urinary bladder" */
  answer: string;
  map: { uuid: string; species?: string; taxon?: string; sckan_release?: string };
  /** names in the question and what they were read as */
  understood_as: { label: string; value: string; id?: string }[];
  method: { intent?: string; queries: string[]; plan?: string; set?: string };
  /** where the question sits in the conversation: the questions before it and, for a follow-up, the set it was about */
  conversation: {
    earlier: { question: string; answer?: string }[];
    /** for a question about the current set ("what do they express?"): what "they" were, and the questions that made them */
    refers_to?: { set: string; size: number; kind: string; made_by: string[]; ids: string[] };
  };
}
