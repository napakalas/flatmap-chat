// FlatmapChat: the orchestrator used by flatmapvuer. All map knowledge comes from
// flatmap-server competency queries with source_id = the open map's UUID.
//
//   open map  -> query 42: names of every term of the map -> lexicon
//   question  -> link names (query 41 for names the lexicon lacks) -> follow-ups -> route
//             -> (LLM tie-break) -> competency query -> template answer + highlight

import type { Answer, Catalog, Intent, LexiconEntry, LinkResult, Mention, RouteCandidate, Row, TableContext } from './types.ts';
import { SLOT_ACCEPTS } from './types.ts';
import { Lexicon, normalize, editDistance } from './lexicon.ts';
import { Router, type Embedder } from './router.ts';
import { Executor, type CompetencyClient } from './executor.ts';
import { buildAnswer, bullets, populationAnswer, populationTable } from './answers.ts';
import { MapIndex, loadMapIndex, loadCellSites, loadCellPopulations, termsFromRows, type MapIndexData, type TermKind } from './mapindex.ts';
import { Session, stripCorrection, type Focus, type SessionState } from './session.ts';
import { PHENOTYPES, SPECIES, isGeneralTaxon, phenotypeConcept, sameSpecies, speciesLabel } from './vocabulary.ts';
import type { LLMAdapter } from './llm/adapter.ts';
import { parseFrame, formLabel, type Frame } from './frame.ts';
import { fileName } from './download.ts';
import { schemaPath, describePath } from './planner.ts';

export interface ChatOptions {
  competency: CompetencyClient;   // flatmap-server competency queries
  mapUuid: string;                // the open map; competency source_id
  taxon?: string;                 // the map's species (index.json `taxon`), e.g. NCBITaxon:10114
  catalog: Catalog;
  mapIndex?: MapIndexData;        // cached query 42 result (e.g. sessionStorage) to skip the request
  llm?: LLMAdapter | null;        // optional model (see src/llm/adapter.ts); null = rules only
  embedder?: Embedder;            // optional, e.g. transformers.js MiniLM
  phraseWithLLM?: boolean;        // let the LLM reword template answers
  session?: SessionState;         // restore from sessionStorage
  /** Called when the user names another species; the host may open that species' map. */
  onSpeciesRequest?: (taxon: string, label: string) => void;
  /**
   * An intent with a fallback runs both at once; the fallback answers when the primary
   * query finds nothing or hasn't answered within this many ms (default 3000).
   */
  fallbackAfterMs?: number;
  /** Stop waiting for a competency query after this many ms and say so (default 8000). */
  queryTimeoutMs?: number;
}

const MAX_MULTI = 25;
const FALLBACK_AFTER_MS = 3000;
const TIMED_OUT = Symbol('timed out');
const QUERY_TIMEOUT_MS = 8000;
const SEARCH_TIMEOUT_MS = 4000;

/** A term ID as a CURIE ("UBERON:0001759"), with "_" instead of ":", or at the end of an IRI. */
const TERM_ID = /(?:https?:\/\/\S*?[\/#])?\b([A-Za-z][A-Za-z0-9]*)[:_]([A-Za-z0-9][A-Za-z0-9.-]*[A-Za-z0-9])/g;
/** Usual capitalisation of ID prefixes, so "uberon_0001759" and "ilx:0793559" can be looked up. */
const PREFIX_CASE: Record<string, string> = Object.fromEntries(
  ['UBERON', 'ILX', 'FMA', 'CL', 'GO', 'PATO', 'CHEBI', 'PR', 'NCBITaxon', 'NCBIGene', 'ilxtr', 'npokb', 'TEMPIND', 'JAX']
    .map((p) => [p.toLowerCase(), p]));
function canonicalId(prefix: string, local: string): string {
  return `${PREFIX_CASE[prefix.toLowerCase()] ?? prefix}:${local}`;
}
const CELL_POPULATIONS_TIMEOUT_MS = 30000;   // background request, nothing waits on it
/** query 34 attribute type of gene expression ("Calca", "Trpv1 (indicator)") */
const GENE_EXPRESSION = 'ilxtr:hasNucleicAcidExpressionPhenotype';

/** A competency query that didn't answer in time. */
export class QueryTimeoutError extends Error {
  readonly ms: number;
  constructor(ms: number) { super(`no answer within ${Math.round(ms / 1000)} s`); this.name = 'QueryTimeoutError'; this.ms = ms; }
}

/** Rejects with QueryTimeoutError (and aborts the request) when `run` takes longer than `ms`. */
function withTimeout<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ac = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const work = run(ac.signal);
  work.catch(() => undefined);
  const limit = new Promise<never>((_, reject) => { timer = setTimeout(() => { reject(new QueryTimeoutError(ms)); ac.abort(); }, ms); });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}
const MIN_SCORE = 0.5;
const KIND_TYPE: Record<TermKind, LexiconEntry['type']> = {
  'neuron population': 'Population', 'cell precision': 'Cell', nerve: 'Nerve', attribute: 'Attribute', anatomical: 'Location',
};
const EVIDENCE_RE = /\b(PMID:\s?\d+|https?:\/\/(?:dx\.)?doi\.org\/\S+|doi:\s?10\.\d{4,}\/\S+|10\.\d{4,}\/[^\s,;]+)/gi;
const STOP = new Set(['the', 'a', 'an', 'of', 'in', 'on', 'to', 'from', 'and', 'or', 'with', 'by', 'for', 'is', 'are', 'what', 'which',
  'where', 'who', 'how', 'many', 'do', 'doe', 'does', 'that', 'this', 'there', 'their', 'they', 'them', 'it', 'its', 'me', 'show', 'list',
  'tell', 'about', 'neuron', 'population', 'map', 'all', 'any', 'some', 'can', 'could', 'might', 'please', 'find', 'also', 'only']);

export class FlatmapChat {
  readonly index: MapIndex;
  readonly lexicon: Lexicon;
  readonly router: Router;
  readonly session: Session;
  private executor: Executor;
  private opts: ChatOptions;
  private cueWords: Set<string>;
  private questionWords: string[];
  llm: LLMAdapter | null;

  private constructor(opts: ChatOptions, data: MapIndexData) {
    this.opts = opts;
    this.index = new MapIndex(data);
    this.index.mapTaxon = opts.taxon;
    this.lexicon = new Lexicon(this.index.lexiconEntries());
    this.router = new Router(opts.catalog, opts.embedder);
    this.executor = new Executor(opts.competency, { sourceId: opts.mapUuid, taxon: opts.taxon,
      hasPhenotype: (id, phen) => this.index.hasPhenotype(id, phen) });
    this.session = opts.session ? Session.fromJSON(opts.session) : new Session(opts.mapUuid, opts.taxon ?? '');
    this.llm = opts.llm ?? null;
    this.cueWords = new Set(opts.catalog.intents.flatMap((i) => [...i.cues, ...i.examples]).flatMap((c) => normalize(c.replace(/\{\w+\}/g, ' '))));
    this.questionWords = [...new Set([...this.cueWords, ...STOP])].filter((w) => w.length >= 4 && !/\d/.test(w));
  }

  /** Loads the map's names (query 42) unless a cached copy is given. */
  static async create(opts: ChatOptions): Promise<FlatmapChat> {
    const data = opts.mapIndex ?? await loadMapIndex(opts.competency, opts.mapUuid);
    const chat = new FlatmapChat(opts, data);
    // where the cell types are: fetched in the background, needed only for cell questions
    // and suggestions; the first question waits for it (it is usually done by then)
    chat.cellSitesReady = chat.loadCellSites();
    // which populations share nodes with cell types: a larger request (~2 s), needed only for
    // cell questions about a population, so nothing waits for it except those
    chat.cellPopulationsReady = chat.cellSitesReady.then(() => chat.loadCellPopulations());
    if (opts.embedder) await chat.router.warmUp();
    return chat;
  }

  /** Resolves once the cell sites are known (or could not be loaded). */
  cellSitesReady: Promise<void> = Promise.resolve();
  /** Resolves once the populations sharing nodes with cell types are known (or could not be loaded). */
  cellPopulationsReady: Promise<void> = Promise.resolve();

  private async loadCellPopulations(): Promise<void> {
    if ((this.index.data.cellPopulations && this.index.data.cellPopulationCells) || !this.index.hasCells()) return;
    try {
      const cells = await withTimeout(CELL_POPULATIONS_TIMEOUT_MS,
        (signal) => loadCellPopulations(this.opts.competency, this.index, signal));
      this.index.data.cellPopulationCells = cells;
      this.index.data.cellPopulations = Object.fromEntries(Object.entries(cells).map(([p, c]) => [p, c.length]));
    } catch { /* unknown: population cell questions go to the server as before */ }
  }

  private async loadCellSites(): Promise<void> {
    if (this.index.data.cellSites || !this.index.hasCells()) return;
    try {
      this.index.data.cellSites = await withTimeout(this.opts.queryTimeoutMs ?? QUERY_TIMEOUT_MS,
        (signal) => loadCellSites(this.opts.competency, this.index, signal));
    } catch { /* unknown: suggestions fall back to not offering cell questions by place */ }
  }

  setLLM(llm: LLMAdapter | null): void { this.llm = llm; }

  async ask(query: string): Promise<Answer> {
    // A correction ("I mean …", "no, …", "actually …") replaces the previous turn: it is answered
    // in the context that turn was asked in, and refers to the same set if that turn did.
    const corrected = stripCorrection(query);
    const prev = this.session.state.previous;
    const lastQuery = this.session.state.turns[this.session.state.turns.length - 1]?.query;
    this.carrySet = false;
    if (corrected && prev) {
      this.session.state.focus = prev.focus;
      this.carrySet = prev.onSet;
    }
    const before = this.session.state.focus;
    this.frame = parseFrame(corrected ?? query);
    const fixed = this.correctQuestionWords(corrected ?? query);
    if (fixed.changes.length) this.frame = parseFrame(fixed.query);
    this.turnOnSet = false;
    const answer = await this.answer(fixed.query);
    // a yes/no question gets its answer first: whether anything was found
    if (this.frame.form === 'confirm' && answer.intentId && Array.isArray(answer.resultIds) && !/^(yes|no)[.,]/i.test(answer.text)) {
      answer.verdict ??= answer.resultIds.length > 0;
      answer.text = `${answer.verdict ? 'Yes' : 'No'}. ${answer.text}`;
    }
    const asks = formLabel(this.frame.form);
    const notes = fixed.changes.map(([from, to]) => ({ label: 'Read as', value: `${from} → ${to}` }));
    if (asks && answer.intentId) notes.push({ label: 'Asks', value: asks });
    if (corrected && prev && lastQuery) notes.unshift({ label: 'Instead of', value: `instead of “${lastQuery}”` });
    if (notes.length) answer.interpretation = [...notes, ...(answer.interpretation ?? [])];
    if (answer.table) answer.table.context = this.tableContext(query, answer, before);
    this.session.record(query, answer, before, this.turnOnSet);
    return answer;
  }

  /** What a downloaded table answers and how it was found, so the file makes sense on its own. */
  private tableContext(query: string, answer: Answer, before: Focus): TableContext {
    const intent = answer.intentId ? this.router.intent(answer.intentId) : undefined;
    const ex = intent?.executor;
    const queries = !ex ? [] : ex.kind === 'competency' ? [ex.queryId]
      : ex.kind === 'intersect' ? ex.parts.map((p) => p.queryId)
      : ex.kind === 'script' ? ex.steps.flatMap((st) => ('query' in st ? [st.query] : []))
      : ['map index (query 42)'];
    const chips = answer.interpretation ?? [];
    const plan = chips.find((c) => c.label === 'Plan')?.value;
    const set = chips.find((c) => c.label === 'applied to' || c.label === 'Of')?.value;
    const taxon = this.opts.taxon;
    return {
      question: query,
      answer: answer.text.split('\n')[0].replace(/:$/, ''),
      map: { uuid: this.opts.mapUuid, ...(taxon ? { taxon, species: speciesLabel(taxon) } : {}),
             ...(this.index.data.sckanId ? { sckan_release: this.index.data.sckanId } : {}) },
      understood_as: chips.filter((c) => c.label !== 'via' && c.label !== 'Plan')
        .map((c) => ({ label: c.label, value: c.value, ...(c.iri ? { id: c.iri } : {}) })),
      method: {
        ...(answer.intentId ? { intent: answer.intentId } : {}),
        queries: queries.length ? queries.map((q) => (/^\d+$/.test(q) ? `competency query ${q}` : q)) : plan ? [] : ['map index'],
        ...(plan ? { plan } : {}),
        ...(set ? { set } : {}),
      },
      conversation: {
        // the questions before this one on this map, oldest first (at most 10)
        earlier: this.session.state.turns.slice(-10).map((t) => ({ question: t.query, ...(t.answer ? { answer: t.answer } : {}) })),
        // a follow-up on the set: what the set was and how it was made
        ...((this.turnOnSet || chips.some((c) => c.label === 'applied to')) && before.resultIds?.length ? { refers_to: {
          set: before.setLabel ?? (before.resultType === 'Cell' ? 'cell types' : 'populations'),
          size: before.resultIds.length,
          kind: before.resultType === 'Cell' ? 'cell types' : 'neuron populations',
          made_by: before.setQuestions ?? [],
          ids: before.resultIds,
        } } : {}),
      },
    };
  }

  /** Set while answering: the question refers to the current set (or corrects one that did). */
  private turnOnSet = false;
  /** What the question being answered asks (form, kinds named, grammar words). */
  private frame: Frame = parseFrame('');
  /** Gene expression of every cell type of the map (query 34), fetched on first use. */
  private geneExpression?: Promise<Map<string, { id: string; label: string }[]>>;

  /** Grammar, not a name: prepositions, determiners, pronouns, …, and verbs no name on the map uses. */
  private isGrammar(t: string): boolean {
    return this.frame.grammar.has(t) || (this.frame.verbs.has(t) && !this.lexicon.hasWord(t));
  }
  private carrySet = false;

  /**
   * Filter the current set by phenotype, in the browser ("which of them are sensory?"). Filters
   * apply to the base set (what the question found): a phenotype that can't co-occur with a
   * current filter replaces it ("only the sympathetic ones", then "now the parasympathetic
   * ones"), one that overlaps narrows ("… the preganglionic ones" → sympathetic preganglionic),
   * and "instead" replaces all. If none has it, say what they are instead, and look along forward
   * connections for populations that do (the connected_with_phenotype script): preganglionic
   * neurons don't end in organs, but they project onto the postganglionic ones that do.
   */
  private async filterSet(focus: Focus, phens: string[], replaceAll = false): Promise<Answer> {
    const base = focus.base ?? { ids: focus.resultIds ?? [], label: focus.setLabel };
    let filters = replaceAll ? [] : [...(focus.filters ?? [])];
    for (const ph of phens) {
      filters = filters.filter((f) => f !== ph && !disjointPhenotypes(f, ph));
      filters.push(ph);
    }
    const all = base.ids;
    const ids = all.filter((p) => filters.every((ph) => this.index.hasPhenotype(p, ph)));
    const phenLabel = combinedPhenotypeLabel(filters, (ph) => this.index.labelOf(ph));
    const what = base.label ?? 'previous results';
    const slots = { ...focus.slots, phen: filters[filters.length - 1] };
    const setInfo = { setBase: base, setFilters: filters };
    const base_: Partial<Answer> = {
      intentId: focus.intentId, slots,
      interpretation: [{ label: 'Of', value: `of the ${all.length} ${what}` }, { label: 'Filter', value: phenLabel }],
    };
    if (ids.length) {
      const head = ids.length === all.length
        ? `${all.length === 1 ? 'The' : `All ${all.length}`} ${what} ${all.length === 1 ? 'is' : 'are'} ${phenLabel}`
        : `${ids.length} of the ${all.length} ${what} ${ids.length === 1 ? 'is' : 'are'} ${phenLabel}`;
      return { ...populationAnswer(this.index, ids, head, base_), setLabel: `${phenLabel} ${what}`, ...setInfo };
    }
    // none: what they are, then the populations with the phenotype connected to them
    const kinds = new Map<string, number>();
    for (const p of all) { const k = this.index.mainPhenotype(p) ?? 'unclassified'; kinds.set(k, (kinds.get(k) ?? 0) + 1); }
    const are = [...kinds].sort((x, y) => y[1] - x[1]).map(([k, n]) => `${n} ${k}`);
    const none = `None of the ${all.length} ${what} ${all.length === 1 ? 'is' : 'are'} ${phenLabel}`
      + ` (${all.length === 1 ? 'it is' : 'they are'} ${are.length > 1 ? `${are.slice(0, -1).join(', ')} and ${are[are.length - 1]}` : are[0]}).`;
    const script = this.router.intent('connected_with_phenotype');
    if (script && focus.resultType !== 'Cell') {
      const exp = await this.execute(script, { pop: all.join(' ; '), phen: filters[filters.length - 1] }, 'set expansion');
      if (exp.resultIds?.length) return { ...exp, verdict: false, text: `${none}\n${exp.text}`, interpretation: [...(base_.interpretation ?? []), { label: 'Then', value: `then: ${phenLabel} populations connected to them` }] };
    }
    // nothing found: the set and its filters stay as they were
    return { ...base_, text: none, resultIds: [] };
  }

  /**
   * Gene expression of populations, or of the current set ("motoric populations with gene
   * expression", "do they have gene expression?", "how many of them express Calca?").
   * Populations carry no gene expression; cell types do. So the plan follows the schema graph:
   * populations → the cell types sharing anatomical nodes with them (map index, query 36) → their
   * gene expression (query 34, one request for the whole map). Undefined when the question isn't
   * about gene expression, or names no populations or set to ask it of (then intents answer it).
   */
  private async planGeneExpression(mentions: Mention[], focus: Focus, refersToSet: boolean): Promise<Answer | undefined> {
    const f = this.frame;
    if (!f.concepts.some((c) => c.concept === 'GeneExpression')) return undefined;
    const of = (t: string) => mentions.filter((m) => m.candidates[0].type === t);
    if (of('Location').length || of('Nerve').length || of('Evidence').length) return undefined;
    // particular genes ("Calca"): all IDs of the name (a gene has IDs in several species)
    const geneIds = new Set(of('Attribute').flatMap((m) => m.candidates.filter((c) => c.type === 'Attribute').map((c) => c.iri)));
    const geneWhat = geneIds.size ? [...new Set(of('Attribute').map((m) => m.candidates[0].label))].join(' or ') : 'genes';

    // the subject: populations or cell types named, a phenotype group, or the current set
    let ids: string[] = [], kind: 'Population' | 'Cell' = 'Population', label = '', newSet = true;
    const phens = of('Phenotype').map((m) => m.candidates[0].iri);
    if (of('Population').length) {
      ids = of('Population').map((m) => m.candidates[0].iri);
      label = ids.length === 1 ? '' : 'named populations';
    } else if (of('Cell').length) {
      if (f.form !== 'confirm' && f.form !== 'count' && !geneIds.size) return undefined;   // "what does npokb:1063 express" is an intent
      ids = of('Cell').map((m) => m.candidates[0].iri); kind = 'Cell'; label = 'cell types';
    } else if (refersToSet && (focus.resultIds?.length || focus.slots?.pop)) {
      newSet = false;
      if (focus.resultType === 'Cell' && focus.resultIds?.length) {
        // "what do they express" lists each cell type's genes (an intent); yes/no, counts and particular genes are planned
        if (f.form !== 'confirm' && f.form !== 'count' && !geneIds.size) return undefined;
        ids = focus.resultIds; kind = 'Cell'; label = 'cell types';
      }
      else {
        ids = focus.resultType !== 'Cell' && focus.resultIds?.length ? focus.resultIds : (focus.slots.pop ?? '').split(' ; ').filter(Boolean);
        label = focus.setLabel ?? 'populations';
      }
    } else if (f.target === 'Population' || (phens.length && f.target !== 'Cell')) {
      ids = this.index.populations().map((p) => p.id).filter((p) => phens.every((ph) => this.index.hasPhenotype(p, ph)));
      label = phens.length ? `${combinedPhenotypeLabel(phens, (ph) => this.index.labelOf(ph))} populations` : 'populations on this map';
    } else return undefined;
    if (!ids.length) return undefined;
    if (ids.length === 1 && kind === 'Population') label = this.index.popName(ids[0]);


    // which cell types count for each subject
    const cellsOf = new Map<string, string[]>();
    if (kind === 'Cell') for (const c of ids) cellsOf.set(c, [c]);
    else {
      await this.cellPopulationsReady;
      const missing = ids.filter((p) => !this.index.cellsOfPopulation(p) && this.index.hasCellsInPopulation(p) !== false);
      let rows: Row[] = [];
      if (missing.length) {
        try { rows = await this.runIntent(this.router.intent('cells_of_population')!, { pop: missing.join(' ; ') }); }
        catch (err) { return this.errorAnswer(this.router.intent('cells_of_population')!, { pop: missing.join(' ; ') }, 'plan', err); }
      }
      for (const p of ids) cellsOf.set(p, this.index.cellsOfPopulation(p)
        ?? [...new Set(rows.filter((r) => r.path_id === p && r.cell_id).map((r) => r.cell_id!))]);
    }
    // (one request for the whole map, and only when some of the subject's cell types could express anything)
    let genes = new Map<string, { id: string; label: string }[]>();
    if ([...cellsOf.values()].some((c) => c.length)) try {
      this.geneExpression ??= withTimeout(this.opts.queryTimeoutMs ?? QUERY_TIMEOUT_MS,
        (signal) => this.opts.competency.run('34', { source_id: this.opts.mapUuid, type_id: [GENE_EXPRESSION] }, signal))
        .then((rows) => {
          const m = new Map<string, { id: string; label: string }[]>();
          for (const r of rows) if (r.cell_id && r.feature_id) m.set(r.cell_id, [...(m.get(r.cell_id) ?? []), { id: r.feature_id, label: r.feature_label ?? r.feature_id }]);
          return m;
        });
      genes = await this.geneExpression;
    } catch (err) {
      this.geneExpression = undefined;
      return this.errorAnswer(this.router.intent('cell_attributes')!, {}, 'plan', err);
    }
    const expressed = (cell: string) => (genes.get(cell) ?? []).filter((g) => !geneIds.size || geneIds.has(g.id));
    const hits = ids.filter((x) => cellsOf.get(x)!.some((c) => expressed(c).length));
    // one gene in several species or as an indicator ("Calca", "CALCA", "Calca (indicator)") counts once
    const geneName = (label: string) => label.replace(/\s*\(indicator\)$/i, '');
    const topGenes = (cells: string[]) => {
      const n = new Map<string, { name: string; cells: number }>();
      for (const c of cells) for (const g of new Set(expressed(c).map((e) => geneName(e.label)))) {
        const k = g.toLowerCase();
        const e = n.get(k) ?? { name: g, cells: 0 };
        e.cells++; n.set(k, e);
      }
      const sorted = [...n.values()].sort((a, b) => b.cells - a.cells || a.name.localeCompare(b.name));
      return sorted.slice(0, 4).map((g) => g.name).join(', ') + (sorted.length > 4 ? `, … (${sorted.length} genes)` : '');
    };

    const N = ids.length;
    const one = N === 1;
    const the = one ? (kind === 'Cell' ? this.index.labelOf(ids[0]) : label) : `${newSet ? '' : 'the '}${N} ${label}`;
    const confirm = f.form === 'confirm';
    const path = schemaPath(kind, 'GeneExpression')!;
    const interpretation = [
      { label: 'Of', value: one ? the : `${N} ${kind === 'Cell' && focus.setLabel && !newSet ? focus.setLabel : label}` },
      { label: 'Plan', value: describePath(kind, path) },
      ...(geneIds.size ? [{ label: 'Genes', value: geneWhat }] : []),
    ];
    const lines: string[] = [];
    let text: string;
    if (hits.length) {
      const how = kind === 'Cell' ? `express ${geneWhat}` : `share anatomical nodes with cell types that express ${geneWhat}`;
      text = one ? `${the} ${kind === 'Cell' ? 'expresses' : 'shares anatomical nodes with cell types that express'} ${geneWhat}`
        : `${hits.length === N ? `All ${N}` : `${hits.length} of the ${N}`} ${label} ${how}`;
      for (const x of hits.slice(0, 15)) {
        const cells = cellsOf.get(x)!.filter((c) => expressed(c).length);
        lines.push(kind === 'Cell' ? `• ${this.index.labelOf(x)}: ${topGenes([x])}`
          : `• ${this.index.popName(x)}: ${cells.length} cell type${cells.length > 1 ? 's' : ''} (${topGenes(cells)})`);
      }
      if (hits.length > 15) lines.push(`…and ${hits.length - 15} more (all in the download).`);
    } else {
      text = one ? `${the} ${kind === 'Cell' ? `doesn't express ${geneWhat}` : `shares no nodes with cell types that express ${geneWhat}`}`
        : `None of the ${N} ${label} ${kind === 'Cell' ? `express ${geneWhat}` : `share anatomical nodes with cell types that express ${geneWhat}`}`;
      if (kind === 'Population' && ids.every((p) => !cellsOf.get(p)!.length)) {
        const withCells = this.index.cellPopulations().map((p) => this.index.popName(p.id));
        text += `. ${one ? 'It shares' : 'They share'} no nodes with any cell type`
          + (this.index.cellSites?.length ? ` (cell types are recorded at ${this.index.cellSomaSites().map((x) => x.label).join(' and ') || 'only a few places'}`
             + (withCells.length ? `, and share nodes with ${withCells.length} populations: ${withCells.slice(0, 5).join(', ')}${withCells.length > 5 ? ', …' : ''})` : ')') : '');
      }
    }
    // populations don't carry gene expression: say what the answer went through
    if (kind === 'Population') text += `.\n(Gene expression is recorded for cell types, not populations: ${describePath(kind, path)}.)`;
    else text += hits.length ? ':' : '.';
    if (kind === 'Population' && hits.length) text = text.replace(/\.\n\(/, ':\n' + lines.join('\n') + '\n(');
    else if (lines.length) text += '\n' + lines.join('\n');
    // a new set (a phenotype group, or all populations) is listed when nothing matched, so it can be followed up
    const keep = confirm || !hits.length ? ids : hits;
    if (newSet && !hits.length && kind === 'Population' && N > 1) {
      text += `\n${populationAnswer(this.index, ids, `The ${N} ${label}`, {}).text}`;
    }
    const answer: Answer = {
      text, intentId: 'gene_expression_of', verdict: hits.length > 0,
      slots: kind === 'Cell' ? { cell: ids.join(' ; ') } : { pop: ids.join(' ; ') },
      resultIds: keep, resultType: kind,
      setLabel: keep === hits && hits !== ids ? `${label} with gene expression` : label,
      highlight: { populations: kind === 'Population' ? keep : [], terms: [] },
      interpretation,
      // one row per subject and cell type with the genes it expresses
      table: {
        name: fileName(`gene expression ${label}`),
        columns: kind === 'Cell' ? ['cell_id', 'cell_type', 'genes'] : ['population_id', 'population', 'cell_id', 'cell_type', 'genes'],
        rows: ids.flatMap((x) => (kind === 'Cell' ? [[x, this.index.labelOf(x), expressed(x).map((g) => g.label).join('; ')]]
          : cellsOf.get(x)!.filter((c) => expressed(c).length).map((c) => [x, this.index.popName(x), c, this.index.labelOf(c), expressed(c).map((g) => g.label).join('; ')]))),
      },
    };
    if (keep === hits && hits.length !== N) { answer.setBase = { ids, label }; answer.setFilters = []; }
    if (confirm && !/^(yes|no)[.,]/i.test(answer.text)) answer.text = `${hits.length ? 'Yes' : 'No'}. ${answer.text}`;
    return answer;
  }

  /** Populations with one phenotype at a place, and those with another phenotype directly connected to them. */
  private async planConnectedPhenotypes(L: LinkResult, phens: string[]): Promise<Answer | undefined> {
    const route = await this.router.route(L);
    const top = route.candidates.find((c) => c.intent.slots.phen && c.intent.id !== 'connected_with_phenotype' && c.intent.id !== 'populations_by_phenotype');
    const script = this.router.intent('connected_with_phenotype');
    if (!top || !script || Object.entries(top.intent.slots).some(([k, d]) => d.required && k !== 'phen' && !top.slots[k])) return undefined;
    const name = (ph: string) => this.index.labelOf(ph) || ph.replace(/^phen:/, '');
    const found = await Promise.all(phens.map((ph) => this.execute(top.intent, { ...top.slots, phen: ph }, 'rules')));
    const anchors = phens.filter((_, i) => found[i].resultIds?.length);
    const others = phens.filter((p) => !anchors.includes(p));
    if (!anchors.length) {
      return { ...found[0], text: `${found.map((a) => a.text).join('\n')}\nSo there are no connected pairs to show.`, resultIds: [] };
    }
    const parts: string[] = [];
    const ids = new Set<string>();
    const where = top.intent.id.replace(/^populations_/, "").replace(/_/g, " ");
    for (const a of anchors) {
      const ans = found[phens.indexOf(a)];
      ans.resultIds!.forEach((id) => ids.add(id));
      parts.push(ans.text);
    }
    const anchorIds = [...ids];
    const plan: string[] = [];
    for (const o of others) {
      const none = found[phens.indexOf(o)].text;
      const exp = await this.execute(script, { pop: anchorIds.join(' ; '), phen: o }, 'connections');
      exp.resultIds?.forEach((id) => ids.add(id));
      parts.push(`${none} They reach it through synapses on the ${anchors.map(name).join(' and ')} ones:\n${exp.text}`);
      plan.push(`${name(o)} populations connected to them (query 26)`);
    }
    if (!others.length) {
      // both kinds are at the place: show how the second set connects to the first
      const exp = await this.execute(script, { pop: found[0].resultIds!.join(' ; '), phen: phens[1] }, 'connections');
      const inSet = new Set(found[1].resultIds);
      if (exp.resultIds?.some((id) => inSet.has(id))) parts.push(exp.text);
      plan.push(`connections between them (query 26)`);
    }
    const all = [...ids];
    return {
      ...found[phens.indexOf(anchors[0])],
      text: parts.join('\n'), intentId: 'connected_with_phenotype',
      slots: { pop: anchorIds.join(' ; '), phen: others[0] ?? phens[1] },
      resultIds: all, resultType: 'Population',
      setLabel: `${phens.map(name).join(' and ')} populations connected at ${top.slots.loc ? this.index.labelOf(top.slots.loc) : 'that place'}`,
      setBase: undefined, setFilters: undefined,
      highlight: { populations: all, terms: top.slots.loc ? [top.slots.loc] : [] },
      table: populationTable(this.index, all, `${phens.map(name).join(' and ')} populations connected at ${top.slots.loc ? this.index.labelOf(top.slots.loc) : 'that place'}`),
      interpretation: [
        { label: 'Asks', value: 'connected pairs' },
        { label: 'Plan', value: [`${anchors.map(name).join(' and ')} populations ${where}${top.slots.loc ? ` ${this.index.labelOf(top.slots.loc)}` : ''}`, ...plan].join(' → ') },
      ],
    };
  }

  /** The current set narrowed to populations or cell types recorded for some species. */
  private speciesFilter(focus: Focus, taxa: string[]): Answer {
    const ids = focus.resultIds ?? [];
    const kind = focus.resultType ?? 'Population';
    const label = focus.setLabel ?? (kind === 'Cell' ? 'cell types' : 'populations');
    const name = [...new Set(taxa.map(speciesLabel))].join(' or ');
    // recorded for the species itself; knowledge recorded for mammals in general is mentioned, not counted
    const hits = ids.filter((id) => taxa.some((t) => this.index.inSpeciesItself(id, t)));
    const general = ids.filter((id) => !hits.includes(id) && this.index.taxaOf(id).some(isGeneralTaxon));
    const generalNote = general.length ? ` ${general.length} more ${general.length > 1 ? 'are' : 'is'} recorded for mammals in general.` : '';
    const N = ids.length;
    const base: Partial<Answer> = {
      intentId: focus.intentId ?? 'species_filter', slots: focus.slots ?? {}, verdict: hits.length > 0,
      interpretation: [{ label: 'Of', value: `${N} ${label}` }, { label: 'Species', value: name }],
    };
    if (!hits.length) {
      const summary = this.index.speciesSummary(ids, kind === 'Cell' ? 'cell types' : 'populations');
      return { ...base, text: `None of the ${N} ${label} are recorded in ${name}${summary ? ` (${summary})` : ''}.`, resultIds: [] } as Answer;
    }
    const head = `${hits.length === N ? `All ${N}` : `${hits.length} of the ${N}`} ${label} ${hits.length === 1 && N > 1 ? 'is' : 'are'} recorded in ${name}`;
    const ans: Answer = kind === 'Cell'
      ? { ...base, text: bullets(head, hits.map((c) => this.index.labelOf(c))),
          resultIds: hits, resultType: 'Cell' } as Answer
      : populationAnswer(this.index, hits, head, base, false);
    if (generalNote) ans.text += `\n${generalNote.trim()}`;
    ans.setLabel = `${label} recorded in ${name}`;
    ans.setBase = { ids, label };
    ans.setFilters = [];
    return ans;
  }

  private runIntent(intent: Intent, slots: Record<string, string>): Promise<Row[]> {
    if (intent.executor.kind === 'local') return this.executor.run(intent, slots);
    return withTimeout(this.opts.queryTimeoutMs ?? QUERY_TIMEOUT_MS, (signal) => this.executor.run(intent, slots, signal));
  }

  /**
   * Typos in question words ("populatio", "inervate", "exprss"): a word that is neither part
   * of a recognised name, a word of any name on the map, nor a known question word is replaced
   * by the one question word it is closest to. Names have their own typo matching in the lexicon,
   * which runs first, so a misspelled name is never turned into a question word.
   */
  private correctQuestionWords(query: string): { query: string; changes: [string, string][] } {
    const link = this.lexicon.link(query);
    const covered = new Set(link.mentions.flatMap((m) => Array.from({ length: m.end - m.start }, (_, i) => m.start + i)));
    const loose = new Set(link.tokens.filter((_, i) => !covered.has(i)));
    const changes: [string, string][] = [];
    const out = query.replace(/[A-Za-z]{4,}/g, (word) => {
      const t = normalize(word)[0];
      if (!t || t.length < 4 || !loose.has(t) || this.isKnownWord(t) || this.frame.grammar.has(t)) return word;
      const max = t.length >= 8 ? 2 : 1;
      const prefix = (w: string) => { let n = 0; while (n < w.length && w[n] === t[n]) n++; return n; };
      let best: string | undefined, bestD = max + 1, tie = false;
      for (const w of this.questionWords) {
        if (w[0] !== t[0]) continue;                       // typos rarely change the first letter
        // 4-letter words are only corrected to function words ("wich" -> which), never to a
        // word that changes the question ("node" must not become "note")
        if (t.length < 5 && !STOP.has(w)) continue;
        const d = editDistance(t, w, max);
        if (d > max) continue;
        if (d < bestD) { best = w; bestD = d; tie = false; continue; }
        if (d > bestD) continue;
        // equally close. Two function words read the same to the router: take the longer
        // (a dropped letter, "wich" -> which). Otherwise the one sharing the longer beginning
        // ("terminat" -> terminate, not terminal); if that doesn't decide, leave the word alone.
        if (STOP.has(w) && STOP.has(best!)) { if (w.length > best!.length) best = w; }
        else if (prefix(w) > prefix(best!)) { best = w; tie = false; }
        else if (prefix(w) === prefix(best!)) tie = true;
      }
      if (!best || tie) return word;
      changes.push([word, best]);
      return best;
    });
    return { query: out, changes };
  }

  private isKnownWord(t: string): boolean {
    return this.cueWords.has(t) || STOP.has(t) || this.lexicon.hasWord(t) || this.session.isSessionWord(t);
  }

  private link(query: string): LinkResult {
    const link = this.lexicon.link(query);
    // Evidence IDs are recognised by pattern (PMID:…, DOIs)
    for (const m of query.matchAll(EVIDENCE_RE)) {
      const id = m[1].replace(/\s+/g, '').replace(/^doi:/i, '');
      link.mentions.push({ span: id, start: link.tokens.length, end: link.tokens.length, fuzzy: false,
        candidates: [{ iri: id, type: 'Evidence', label: id, name: id, isPreferred: true, onMap: true }] });
    }
    return link;
  }

  /**
   * Term IDs in the question ("UBERON:0001759", "uberon_0001759", "ILX:0793559", or an
   * OBO / InterLex IRI) that are not terms of this map. IDs that are on the map are already
   * names in the lexicon, so they are linked like any other name.
   */
  private unknownTermIds(query: string): string[] {
    const out: string[] = [];
    for (const m of query.matchAll(TERM_ID)) {
      const id = canonicalId(m[1], m[2]);
      if (/^(pmid|doi|http|https|www)$/i.test(m[1]) || !/\d/.test(m[2])) continue;   // evidence, URLs, ordinary words
      if (!PREFIX_CASE[m[1].toLowerCase()] && !/^\d/.test(m[2])) continue;          // "L6_S1" is not an ID
      if (!this.index.get(id) && !out.includes(id)) out.push(id);
    }
    return out;
  }

  /** "UBERON:0002107 (liver) is not on this map", named with query 39 when the SCKAN release knows it. */
  private async missingIdsAnswer(query: string, ids: string[]): Promise<Answer> {
    let rows: Row[] = [];
    try {
      rows = await withTimeout(SEARCH_TIMEOUT_MS, (signal) => this.opts.competency.run('39', { term_id: ids, source_id: this.opts.mapUuid }, signal));
    } catch { /* not named: still say it isn't on the map */ }
    const label = new Map(rows.filter((r) => r.term_id && r.label).map((r) => [r.term_id!, r.label!]));
    const release = this.index.data.sckanId ? ` (${this.index.data.sckanId})` : '';
    const lines = ids.map((id) => label.has(id)
      ? `${id} (${label.get(id)}) is in SCKAN but not on this map.`
      : `${id} is not on this map, and no neuron population in its SCKAN release${release} refers to it.`);
    // a known term may still have related names on the map ("liver" -> parts of the liver)
    const choices = ids.filter((id) => label.has(id)).slice(0, 3).map((id) => ({
      label: `Search this map for "${label.get(id)}"`, query: label.get(id)!,
    }));
    return { text: lines.join('\n'), choices: choices.length ? choices : undefined,
             interpretation: ids.map((id) => ({ label: 'Not on this map', value: id })) };
  }

  /**
   * Words of the question that are neither recognised names, stop words nor cue words:
   * look them up with query 41 (search by name) and add what it finds to the lexicon.
   * Returns the terms found, so an ambiguous name can be offered as choices.
   */
  private async searchUnknownNames(link: LinkResult): Promise<{ span: string; terms: LexiconEntry[]; matched: boolean } | undefined> {
    const covered = new Set(link.mentions.flatMap((m) => Array.from({ length: m.end - m.start }, (_, i) => m.start + i)));
    let best: string[] = [], run: string[] = [];
    link.tokens.forEach((t, i) => {
      // numbers belong to the name ("kblad 1", not "kblad" and a stray "1")
      // (grammar words, "within", "get", "these", are never part of a name)
      const content = !covered.has(i) && !STOP.has(t) && !this.cueWords.has(t) && !this.session.isSessionWord(t) && !this.isGrammar(t)
        && (t.length >= 3 || (/^\d+$/.test(t) && run.length > 0));
      if (content) run.push(t); else { if (run.join(' ').length > best.join(' ').length) best = run; run = []; }
    });
    if (run.join(' ').length > best.join(' ').length) best = run;
    const span = best.join(' ');
    if (span.length < 4) return undefined;
    let rows;
    try { rows = await withTimeout(SEARCH_TIMEOUT_MS, (signal) => this.opts.competency.run('41', { name: [span], source_id: this.opts.mapUuid }, signal)); } catch { return undefined; }
    if (!rows.length) return undefined;
    // Best matches: a name equal to the text; else the shortest labels containing it as whole
    // words ("bladder" -> "urinary bladder", not "neck of urinary bladder" or a population)
    const exact = rows.filter((r) => normalize(r.matched_name ?? '').join(' ') === span);
    const words = (s?: string) => ` ${normalize(s ?? '').join(' ')} `;
    // (the head noun is last in English names: "urinary bladder" is a bladder, "bladder nerve" a nerve)
    // (populations count only through their own label, not a route sentence that mentions the place)
    const inLabel = rows.filter((r) => (r.kind !== 'neuron population' || r.matched_field === 'label') && words(r.label).includes(` ${span} `));
    const headed = inLabel.filter((r) => words(r.label).endsWith(` ${span} `));
    const pool = headed.length ? headed : inLabel;
    const len = (r: { label?: string }) => normalize(r.label ?? '').join(' ').length;
    const shortest = Math.min(...pool.map(len));
    const pick = exact.length ? exact : pool.length ? pool.filter((r) => len(r) === shortest) : rows;
    const terms = termsFromRows(pick);
    const seen = new Set<string>();
    const entries: LexiconEntry[] = [];
    for (const t of terms) {
      if (seen.has(t.id)) continue;
      seen.add(t.id);
      entries.push({ iri: t.id, type: KIND_TYPE[t.kind] ?? 'Location', label: t.label, name: span, isPreferred: false, onMap: true });
    }
    if (entries.length === 1 || exact.length) for (const e of entries) this.lexicon.add(e);   // remember for the session
    // did any name really match ("kblad 1" in "neuron type kblad 1"), or are these only similar
    // names ("gastint 1" isn't on the map; "gastint 10" contains the text)?
    return { span, terms: entries, matched: exact.length > 0 || pool.length > 0 };
  }

  private async answer(query: string): Promise<Answer> {
    await this.cellSitesReady;
    let link = this.link(query);
    const sig = this.session.analyse(link);
    const focus = this.session.state.focus;
    // does the question refer to the current set ("which of them", "from these", "which ones")?
    const setIds = focus.resultIds ?? [];          // (older saved sessions may lack it)
    const onSet = (sig.setRef || this.carrySet) && setIds.length > 0;
    this.turnOnSet = sig.setRef || this.carrySet;

    // 1. Term IDs that are not on this map ("UBERON:0002107"): say what they are, rather than
    //    searching for them by name
    const missing = this.unknownTermIds(query);
    if (missing.length) return this.missingIdsAnswer(query, missing);

    // 2. Names the lexicon doesn't know: search by name (query 41)
    const found = await this.searchUnknownNames(link);
    if (found) {
      const distinct = [...new Map(found.terms.map((t) => [t.iri, t])).values()];
      if (distinct.length === 1 || this.lexicon.lookup(normalize(found.span).join(' '))) link = this.link(query);
      else if (distinct.length > 1 && !link.mentions.length) {
        return {
          text: found.matched ? `Which "${found.span}" do you mean?` : `"${found.span}" isn't on this map. Similar names:`,
          choices: distinct.slice(0, 5).map((t) => ({ label: t.label, query: query.replace(new RegExp(found.span.split(' ').join('\\W+'), 'i'), t.label) })),
        };
      }
    }

    // 2b. The current set by species: "only the rat ones", "which of them are human?"
    const setSpecies = link.mentions.filter((m) => m.candidates[0].type === 'Species').map((m) => m.candidates[0].iri);
    if (onSet && setSpecies.length && this.index.hasSpecies()) return this.speciesFilter(focus, setSpecies);

    // 3. Species: the map's own species is just context; another one is either the subject
    //    of a species question (query 16) or a request to open that species' map.
    link = { ...link, mentions: link.mentions.filter((m) => !(m.candidates[0].type === 'Species' && sameSpecies(m.candidates[0].iri, this.opts.taxon))) };
    const sp = link.mentions.find((m) => m.candidates[0].type === 'Species');
    if (sp) {
      const r = await this.router.route(link);
      if (!r.candidates[0] || !Object.values(r.candidates[0].intent.slots).some((s) => s.type === 'Species')) {
        const c = sp.candidates[0];
        this.opts.onSpeciesRequest?.(c.iri, c.label);
        return { text: `This map is for ${this.index.labelOf(this.opts.taxon ?? '') || 'another species'}. Open the ${c.label} map to ask about ${c.label}.`,
                 interpretation: [{ label: 'Species', value: c.label, iri: c.iri }] };
      }
    }

    // 4. Ambiguous name -> ask, one button per meaning
    const amb = link.mentions.find(isAmbiguous);
    if (amb) {
      const opts = amb.candidates.filter((c) => c.type === amb.candidates[0].type).slice(0, 4);
      return { text: `Which "${amb.span}" do you mean?`, choices: opts.map((c) => ({ label: c.label, query: replaceSpan(link, amb, c.label) })) };
    }

    // 5. Map selection fills "this / selected"
    const mentions: Mention[] = [...link.mentions];
    const sel = this.session.state.mapSelection[0];
    if (sig.deictic && sel && !mentions.some((m) => SLOT_ACCEPTS[sel.type].includes(m.candidates[0].type))) {
      mentions.push({ span: 'selection', start: link.tokens.length, end: link.tokens.length, fuzzy: false,
        candidates: [{ iri: sel.iri, type: sel.type, label: this.index.labelOf(sel.iri), name: 'selection', isPreferred: true, onMap: true }] });
    }
    // naming the set's own subject again is a restatement, not a new question:
    // "from these bladder neurons, which ones are preganglionic?"
    if (onSet) {
      const subject = new Set(Object.values(focus.slots ?? {}).flatMap((v) => v.split(' ; ')));
      for (let i = mentions.length - 1; i >= 0; i--) if (subject.has(mentions[i].candidates[0].iri) && mentions[i].candidates[0].type !== 'Phenotype') mentions.splice(i, 1);
    }
    const L: LinkResult = { ...link, mentions };
    const types = mentions.map((m) => m.candidates[0].type);
    const lastIntent = focus.intentId ? this.router.intent(focus.intentId) : undefined;

    // 5b. Questions no single query answers, planned over the schema graph (planner.ts):
    //     gene expression of populations goes through the cell types that share nodes with them
    const planned = await this.planGeneExpression(mentions, focus, sig.pronoun || onSet);
    if (planned) return planned;

    // 6. Follow-ups (rules; the same with or without an LLM)
    // 6a. Operations on the current set. Phenotypes alone filter it, in the browser, when the
    //     question refers to the set ("which of them are sensory?", "only the sympathetic ones")
    //     or has no question words of its own; "show all sympathetic neurons" is a new question.
    // (a question about connections, "which preganglionic ones project onto them?", goes to 6c)
    if (setIds.length && focus.resultType !== 'Cell' && types.length && types.every((t) => t === 'Phenotype')
        && (onSet || sig.followStart || !hasCue(L, this.router)) && !hasCue(L, this.router, 'connected_with_phenotype')) {
      return this.filterSet(focus, mentions.map((m) => m.candidates[0].iri), link.tokens.some((t) => t === 'instead' || t === 'rather'));
    }
    if (lastIntent) {
      // 6b. "what about X": the same question about another name of the same kind
      if ((sig.followStart || (sig.short && !hasCue(L, this.router))) && mentions.length === 1) {
        const t = types[0];
        const slot = Object.entries(lastIntent.slots).find(([, s]) => SLOT_ACCEPTS[s.type].includes(t));
        if (slot) return this.execute(lastIntent, { ...focus.slots, [slot[0]]: mentions[0].candidates[0].iri }, 'followup');
      }
    }

    // "how does keast 1 reach the bladder?": the answer is the population's route
    const howPop = mentions.find((m) => m.candidates[0].type === 'Population');
    if (this.frame.form === 'how' && howPop && !sig.setRef) {
      const d = this.router.intent('describe_population');
      if (d) return this.execute(d, { pop: howPop.candidates[0].iri }, 'how');
    }

    // "connected preganglionic and postganglionic neurons terminating at the bladder": two phenotypes
    // linked by connections. Ask the place question for each; the ones found there anchor the answer,
    // the others are found through their direct connections to them (preganglionic neurons end in
    // ganglia, not organs, so they only reach the bladder through the postganglionic ones)
    const linkPhens = mentions.filter((m) => m.candidates[0].type === 'Phenotype').map((m) => m.candidates[0].iri);
    if (linkPhens.length >= 2 && !onSet && /\b(?:connect(?:ed|s|ing|ion|ions)?|linked|pair(?:s|ed)?|synaps\w*|circuits?)\b/i.test(query)) {
      const linked = await this.planConnectedPhenotypes(L, [...new Set(linkPhens)]);
      if (linked) return linked;
    }

    // 7. Route
    const route = await this.router.route(L);
    const cands = route.candidates;

    // pronoun -> previous results ("where are their somas?", "what do they express?")
    const prevIds = focus.resultIds ?? [];
    const prevType = focus.resultType ?? 'Population';
    const prevSlot = prevType === 'Cell' ? 'cell' : 'pop';
    // 6c. Project the set ("where are their somas?") or restrict it ("which of them have their soma
    //     in the pelvic ganglion?"); the question must have question words for what it asks
    if ((sig.pronoun || onSet) && prevIds.length && !types.includes(prevType)) {
      const refRoute = await this.router.route(L, { [prevSlot]: prevIds[0] });
      const refCand = refRoute.candidates.find((c) => c.intent.slots[prevSlot]?.type === prevType && c.cueHits);
      if (refCand && (!cands.length || refCand.score >= cands[0].score - 0.5)) {
        // one request takes the whole set; intents that take one ID at a time are capped, and say so
        const capped = refCand.intent.single && prevIds.length > MAX_MULTI;
        const many = await this.executeMany(refCand.intent, capped ? prevIds.slice(0, MAX_MULTI) : prevIds, prevSlot, refCand.slots);
        if (capped) many.text += `\n(Only the first ${MAX_MULTI} of the ${prevIds.length} were looked up, one request each.)`;
        return many;
      }
      if (cands.length && cands[0].intent.answer === 'populations') {
        return this.execute(cands[0].intent, cands[0].slots, route.via, prevIds);
      }
    }

    // "it" / "its" with nothing in the previous results that fits ("does it have cell types?"
    // after a description, an error or a list of cells): the current subject
    if (sig.pronoun && !sig.setRef && !mentions.length && Object.keys(focus.slots ?? {}).length) {
      const ctx = await this.router.route(L, focus.slots);
      const fit = ctx.candidates.find((c) => c.cueHits && c.score >= MIN_SCORE
        && Object.keys(c.intent.slots).some((k) => k in focus.slots));
      if (fit) return this.execute(fit.intent, fit.slots, 'context');
    }

    // A question that names nothing ("what nerves are related?", "where is the soma?") is about
    // the current subject: fill its name from the last question (kblad 12, the bladder, ...)
    // (not when it refers to the set: "which ones …" is about the results, not the subject)
    if (!sig.setRef && !this.carrySet && !mentions.length && Object.keys(focus.slots ?? {}).length) {
      const ctx = await this.router.route(L, focus.slots);
      const fit = ctx.candidates.find((c) => c.cueHits && c.score >= MIN_SCORE);
      // only when the question can't be answered on its own ("list the cell types" stays map-wide)
      if (fit && (!cands.length || cands[0].score < MIN_SCORE)) {
        return this.execute(fit.intent, fit.slots, 'context');
      }
    }

    if (!cands.length || cands[0].score < MIN_SCORE) return this.fallback(L);
    // A name with no question words ("bladder", "keast 1", "Calca"): every question type that
    // takes it scores the same, so don't guess one: give an overview and offer the specific questions.
    if (mentions.length === 1 && !cands[0].cueHits && !sig.pronoun && !sig.followStart) return this.fallback(L);

    // 8. Not confident: LLM tie-break among the top 3, else offer the alternatives
    let chosen: RouteCandidate = cands[0];
    let via = route.via as string;
    if (!route.confident && cands.length > 1 && this.llm) {
      const top = cands.slice(0, 3);
      const id = await this.llm.chooseIntent(query, top.map((c) => ({ id: c.intent.id, description: this.describe(c) })));
      const pick = top.find((c) => c.intent.id === id);
      if (pick) { chosen = pick; via = 'llm'; }
    }
    const ans = await this.execute(chosen.intent, chosen.slots, via);
    if (!route.confident && via !== 'llm' && cands.length > 1)
      ans.choices = cands.slice(1, 3).map((c) => ({ label: this.describe(c), query: this.describe(c) }));
    return ans;
  }

  private async execute(intent: Intent, slots: Record<string, string>, via: string, restrictTo?: string[]): Promise<Answer> {
    const fb = intent.fallback ? this.router.intent(intent.fallback) : undefined;
    if (fb) return this.executeWithFallback(intent, fb, slots, via, restrictTo);
    // no cell types share nodes with this population: answer (and name some that do) without asking the server
    if (intent.id === 'cells_of_population' && slots.pop) {
      await this.cellPopulationsReady;
      if (slots.pop.split(' ; ').every((p) => this.index.hasCellsInPopulation(p) === false))
        return this.answerFrom(intent, slots, [], 'known cell populations', restrictTo);
    }
    // no cell types are recorded at this place: answer (and say where they are) without asking the server
    if (intent.id === 'cells_at_location' && slots.loc && slots.loc.split(' ; ').every((l) => this.index.hasCellsAt(l) === false)) {
      return this.answerFrom(intent, slots, [], 'known cell sites', restrictTo);
    }
    let rows;
    try {
      rows = await this.runIntent(intent, slots);
    } catch (err) {
      return this.errorAnswer(intent, slots, via, err);
    }
    return this.answerFrom(intent, slots, rows, via, restrictTo);
  }

  /**
   * Primary and fallback queries run at once (e.g. query 5 can take tens of seconds and
   * often finds nothing). The primary's rows are used when they arrive in time and aren't
   * empty; otherwise the fallback answers.
   */
  private async executeWithFallback(intent: Intent, fb: Intent, slots: Record<string, string>, via: string, restrictTo?: string[]): Promise<Answer> {
    const primary = this.runIntent(intent, slots);
    const fallback = this.runIntent(fb, slots);
    primary.catch(() => undefined);    // whichever is not used must not raise an unhandled rejection
    fallback.catch(() => undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<typeof TIMED_OUT>((resolve) => { timer = setTimeout(() => resolve(TIMED_OUT), this.opts.fallbackAfterMs ?? FALLBACK_AFTER_MS); });
    let first: Awaited<typeof primary> | typeof TIMED_OUT | undefined;
    try {
      first = await Promise.race([primary, timeout]);
    } catch {
      first = undefined;                 // the primary failed: try the fallback
    } finally {
      clearTimeout(timer);
    }
    if (first !== TIMED_OUT && first && first.length) return this.answerFrom(intent, slots, first, via, restrictTo);
    try {
      return this.answerFrom(fb, slots, await fallback, `${via}, fallback`, restrictTo);
    } catch (err) {
      return this.errorAnswer(fb, slots, via, err);
    }
  }

  private errorAnswer(intent: Intent, slots: Record<string, string>, via: string, err: unknown): Answer {
    if (err instanceof QueryTimeoutError) {
      const choices = this.overviewChoices(slots, intent.id).slice(0, 3);
      return { text: `The map server didn't answer within ${Math.round(err.ms / 1000)} s, so I stopped waiting. This kind of question can be slow on the server.`
                 + (choices.length ? ' You could try:' : ''),
               choices: choices.length ? choices : undefined, intentId: intent.id, slots,
               interpretation: [{ label: 'Intent', value: intent.id.replace(/_/g, ' ') }, { label: 'via', value: via }] };
    }
    return { text: `I couldn't get that from the map server: ${(err as Error).message}`, intentId: intent.id, slots,
             interpretation: [{ label: 'Intent', value: intent.id.replace(/_/g, ' ') }, { label: 'via', value: via }] };
  }

  private async answerFrom(intent: Intent, slots: Record<string, string>, rows: Row[], via: string, restrictTo?: string[]): Promise<Answer> {
    if (restrictTo) { const keep = new Set(restrictTo); rows = rows.filter((r) => r.path_id && keep.has(r.path_id)); }
    const ans = buildAnswer(this.index, intent, slots, rows, { genes: this.frame.concepts.some((c) => c.concept === 'GeneExpression') });
    ans.interpretation?.push({ label: 'via', value: via });
    if (this.llm && this.opts.phraseWithLLM && rows.length) {
      try { ans.text = await this.llm.phrase(this.session.state.turns.at(-1)?.query ?? '', ans.text); } catch { /* keep template */ }
    }
    return ans;
  }

  private async executeMany(intent: Intent, ids: string[], slot = 'pop', other: Record<string, string> = {}): Promise<Answer> {
    // the question's other slots ("which preganglionic ones project onto them": the phenotype) stay
    const rest = Object.fromEntries(Object.entries(other).filter(([k]) => k !== slot));
    // Most competency queries (and scripts) take several IDs: one request for all previous results
    if (!intent.single && (intent.executor.kind === 'competency' || intent.executor.kind === 'script')) {
      const ans = await this.execute(intent, { ...rest, [slot]: ids.join(' ; ') }, 'followup');
      ans.interpretation = [{ label: 'Intent', value: intent.id.replace(/_/g, ' ') }, { label: 'applied to', value: `${ids.length} previous results` }];
      return ans;
    }
    const parts: Answer[] = [];
    for (const p of ids) parts.push(await this.execute(intent, { ...rest, [slot]: p }, 'followup'));
    const resultIds = [...new Set(parts.flatMap((a) => a.resultIds ?? []))];
    // the common list shape: one bullet per subject with its items; failures named once at the end
    const ok = ids.filter((_, i) => parts[i].items);
    const failed = ids.filter((_, i) => !parts[i].items && /^I couldn't|^No answer/.test(parts[i].text));
    const what = intent.id.replace(/_of_population$|_of$/, '').replace(/_/g, ' ');
    const text = ok.length
      ? bullets(`${what.charAt(0).toUpperCase()}${what.slice(1)} of the ${ids.length} populations`,
          ok.map((p) => { const it = parts[ids.indexOf(p)].items!; return `${this.index.labelOf(p)}: ${it.length ? it.join(', ') : 'none recorded'}`; }))
        + (failed.length ? `\nCouldn't get ${failed.map((p) => this.index.labelOf(p)).join(', ')} from the map server.` : '')
      : parts.map((a) => a.text).join('\n');
    const tableRows = ok.flatMap((p) => parts[ids.indexOf(p)].items!.map((x) => [p, this.index.labelOf(p), x]));
    return {
      intentId: intent.id,
      slots: { [slot]: ids[0] },
      resultType: parts.find((a) => a.resultType)?.resultType,
      text,
      ...(tableRows.length ? { table: { name: fileName(`${what} of ${ids.length} populations`), columns: ['population_id', 'population', what.split(' ')[0]], rows: tableRows } } : {}),
      resultIds,
      highlight: {
        populations: [...new Set(parts.flatMap((a) => a.highlight?.populations ?? []))],
        terms: [...new Set(parts.flatMap((a) => a.highlight?.terms ?? []))],
      },
      interpretation: [{ label: 'Intent', value: intent.id.replace(/_/g, ' ') }, { label: 'applied to', value: `${ids.length} previous results` }],
    };
  }

  /** Nothing routed: do something useful with what was recognised. */
  private async fallback(link: LinkResult): Promise<Answer> {
    const m = link.mentions[0];
    const byType: Record<string, string> = { Population: 'describe_population', Location: 'populations_involving', Nerve: 'populations_via',
      Phenotype: 'populations_by_phenotype', Cell: 'describe_cell', Attribute: 'cells_with_attribute', Evidence: 'populations_by_evidence' };
    if (m && byType[m.candidates[0].type]) {
      const it = this.router.intent(byType[m.candidates[0].type])!;
      const slot = Object.keys(it.slots)[0];
      const c = m.candidates[0];
      const iri = c.type === 'Attribute' ? [...new Set(m.candidates.filter((x) => x.type === 'Attribute').map((x) => x.iri))].join(' ; ') : c.iri;
      const ans = await this.execute(it, { [slot]: iri }, 'overview');
      // an overview is a starting point: offer the specific questions about this name
      if (!ans.choices?.length) {
        const more = this.overviewChoices({ [slot]: c.iri }, it.id);
        if (more.length) ans.choices = more;
      }
      return ans;
    }
    // "neuron populations", "neurons": nothing named, so summarise what the map has
    if (!m && link.tokens.some((t) => t === 'neuron' || t === 'population')) {
      const ans = await this.execute(this.router.intent('count_all')!, {}, 'overview');
      ans.choices = [
        { label: 'Show all sympathetic preganglionic neurons', query: 'show all sympathetic preganglionic neurons' },
        { label: 'Which neurons innervate the bladder?', query: 'which neurons innervate the bladder' },
      ];
      return ans;
    }
    return {
      text: `I couldn't match that to anything on this map. Try one of these:`,
      choices: [
        { label: 'How many neurons are on this map?', query: 'how many neurons are on this map' },
        { label: 'Which neurons innervate the bladder?', query: 'which neurons innervate the bladder' },
        { label: 'Show sympathetic preganglionic neurons', query: 'show sympathetic preganglionic neurons' },
      ],
    };
  }

  /** Specific questions about the name in `slots` (skipping the one just asked). */
  private overviewChoices(slots: Record<string, string>, askedIntent?: string): { label: string; query: string }[] {
    const first = (v?: string) => v?.split(' ; ')[0];
    const out: [string, string][] = [];   // [intent id, question]
    const loc = first(slots.loc), pop = first(slots.pop);
    if (loc && this.index.get(loc)) {
      const name = this.index.labelOf(loc);
      out.push(['populations_involving', `Which neurons are related to the ${name}?`],
               ['populations_terminating_in', `Which neurons innervate the ${name}?`],
               ['populations_soma_in', `Which neurons have their soma in the ${name}?`],
               ['nerves_to_location', `Which nerves project to the ${name}?`]);
      if (this.index.hasCellsAt(loc)) out.push(['cells_at_location', `Which cell types are in the ${name}?`]);
    } else if (pop && this.index.get(pop)) {
      const name = this.index.get(pop)!.kind === 'neuron population' ? this.index.popName(pop) : this.index.labelOf(pop);
      out.push(['describe_population', `Tell me about ${name}`], ['terminals_of', `What does ${name} innervate?`],
               ['nerves_of_population', `Which nerves does ${name} travel in?`]);
      if (this.index.hasCellsInPopulation(pop)) out.push(['cells_of_population', `Which cell types make up ${name}?`]);
    }
    return out.filter(([id]) => id !== askedIntent).map(([, q]) => ({ label: q, query: q }));
  }

  private describe(c: RouteCandidate): string {
    const ex = c.intent.examples[0] ?? c.intent.id;
    const labels = Object.values(c.slots).map((id) => this.index.labelOf(id.split(' ; ')[0]));
    let i = 0;
    return ex.replace(/\{\w+\}/g, () => labels[i++] ?? '…');
  }
}

function isAmbiguous(m: Mention): boolean {
  const [a, b] = m.candidates;
  return !!b && a.type !== 'Species' && a.type !== 'Attribute' && a.iri !== b.iri && a.type === b.type
    && a.onMap === b.onMap && a.isPreferred === b.isPreferred;
}

function replaceSpan(link: LinkResult, m: Mention, label: string): string {
  return [...link.tokens.slice(0, m.start), label, ...link.tokens.slice(m.end)].join(' ');
}

/**
 * The name of several phenotype filters together: a known concept when they amount to one
 * (parasympathetic + postganglionic = "parasympathetic postganglionic"), else the names joined.
 */
function combinedPhenotypeLabel(filters: string[], label: (id: string) => string): string {
  if (filters.length > 1) {
    const sets = filters.map((f) => phenotypeConcept(f)?.ids);
    if (sets.every(Boolean)) {
      const both = sets.reduce((a, b) => a!.filter((x) => b!.includes(x)))!;
      const named = PHENOTYPES.find((p) => p.ids.length === both.length && p.ids.every((x) => both.includes(x)));
      if (named) return named.label;
    }
  }
  return filters.map(label).join(' ');
}

/** Two phenotype concepts no population can have together (sympathetic / parasympathetic). */
function disjointPhenotypes(a: string, b: string): boolean {
  const ia = phenotypeConcept(a)?.ids, ib = phenotypeConcept(b)?.ids;
  return !!ia && !!ib && !ia.some((x) => ib.includes(x));
}

function hasCue(link: LinkResult, router: Router, only?: string): boolean {
  const raw = ' ' + link.tokens.join(' ') + ' ';
  return router.catalog.intents.some((it) => (!only || it.id === only)
    && it.cues.some((c) => c.length > 3 && raw.includes(' ' + normalize(c).join(' ') + ' ')));
}

export { SPECIES };
