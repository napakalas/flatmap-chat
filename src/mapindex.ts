// Names and facts of the open map, from competency query 42 (one request per map).
// Replaces the turtle/Oxigraph store: everything else comes from competency queries.

import type { EntityType, LexiconEntry, Row } from './types.ts';
import type { CompetencyClient } from './executor.ts';
import { LIST_SEP } from './executor.ts';
import { PHENOTYPES, ROLES, SPECIES, phenotypeLabel } from './vocabulary.ts';

export type TermKind = 'neuron population' | 'cell precision' | 'nerve' | 'attribute' | 'anatomical';

export interface TermInfo {
  id: string;
  label: string;
  longLabel?: string;
  kind: TermKind;
  synonyms: string[];
  phenotypes: string[];     // populations only
}

export interface MapIndexData {
  sourceId: string; sckanId?: string; terms: TermInfo[]; loadedAt: string;
  /** Where the cell precisions are (query 35), filled once per map; absent until loaded. */
  cellSites?: CellSite[];
  /** Neuron populations sharing nodes with cell precisions, and how many (query 36); absent until loaded. */
  cellPopulations?: Record<string, number>;
  /** The same as cell IDs: population -> cell precisions sharing nodes with it (absent in older caches). */
  cellPopulationCells?: Record<string, string[]>;
}

/** A structure with cell precisions, and how many have a node of a given role there. */
export interface CellSite { id: string; label: string; role: string; cells: number }

const KIND_TYPE: Record<TermKind, EntityType> = {
  'neuron population': 'Population',
  'cell precision': 'Cell',
  nerve: 'Nerve',
  attribute: 'Attribute',
  anatomical: 'Location',
};

export function termsFromRows(rows: Row[]): TermInfo[] {
  return rows.filter((r) => r.term_id).map((r) => ({
    id: r.term_id!,
    label: r.label || r.term_id!,
    longLabel: r.long_label && r.long_label !== r.label ? r.long_label : undefined,
    kind: (r.kind as TermKind) ?? 'anatomical',
    synonyms: r.synonym ? r.synonym.split(LIST_SEP).filter(Boolean) : [],
    phenotypes: r.phenotype ? r.phenotype.split(LIST_SEP).filter(Boolean) : [],
  }));
}

export async function loadMapIndex(cq: CompetencyClient, sourceId: string): Promise<MapIndexData> {
  const rows = await cq.run('42', { source_id: sourceId });
  return { sourceId, sckanId: rows[0]?.sckan_id, terms: termsFromRows(rows), loadedAt: new Date().toISOString() };
}

/** "ilxtr:neuron-type-keast-1" -> "keast 1", "gastint:2" -> "gastint 2" */
export function shortName(id: string): string {
  const m = id.match(/neuron-type-(.+)$/);
  return (m ? m[1] : id.replace(':', ' ')).replace(/-/g, ' ');
}

export class MapIndex {
  readonly data: MapIndexData;
  private byId = new Map<string, TermInfo>();

  constructor(data: MapIndexData) {
    this.data = data;
    for (const t of data.terms) this.byId.set(t.id, t);
  }

  get sourceId(): string { return this.data.sourceId; }
  get size(): number { return this.byId.size; }

  get(id: string): TermInfo | undefined { return this.byId.get(id); }

  /**
   * The short name shown for a population: from its label when that reads "neuron type X"
   * ("kblad 1"), so it matches what the map shows, otherwise from its ID ("keast 1", "pain1 1").
   * Labels can be renamed while IDs stay; the lexicon knows both names.
   */
  popName(id: string): string {
    const label = this.byId.get(id)?.label;
    const m = label?.match(/^neuron type\s+(.+)$/i);
    return m ? m[1] : shortName(id);
  }

  hasCells(): boolean { return this.data.terms.some((t) => t.kind === 'cell precision'); }

  /** Structures with cell precisions, most cells first (undefined until loaded). */
  get cellSites(): CellSite[] | undefined { return this.data.cellSites; }

  /** Structures where cell precisions have their soma, most cells first. */
  cellSomaSites(): CellSite[] { return (this.data.cellSites ?? []).filter((s) => s.role === 'soma'); }

  /** Do any cell precisions have a node at this structure? (undefined when not known yet) */
  hasCellsAt(id: string): boolean | undefined {
    return this.data.cellSites ? this.data.cellSites.some((s) => s.id === id) : undefined;
  }

  /** Populations sharing nodes with cell precisions, most cells first (empty until loaded). */
  cellPopulations(): { id: string; cells: number }[] {
    return Object.entries(this.data.cellPopulations ?? {})
      .map(([id, cells]) => ({ id, cells }))
      .sort((a, b) => b.cells - a.cells || a.id.localeCompare(b.id, undefined, { numeric: true }));
  }

  /** Does this population share nodes with any cell precision? (undefined when not known yet) */
  hasCellsInPopulation(id: string): boolean | undefined {
    return this.data.cellPopulations ? id in this.data.cellPopulations : undefined;
  }

  /** Cell precisions sharing nodes with a population (undefined when not loaded, or an older cache). */
  cellsOfPopulation(id: string): string[] | undefined {
    if (!this.data.cellPopulationCells) return undefined;
    return this.data.cellPopulationCells[id] ?? [];
  }

  /** "dorsal root ganglion (161, soma), trigeminal ganglion (62, soma), ..." */
  describeCellSites(): string {
    return (this.data.cellSites ?? []).map((s) => `${s.label} (${s.cells}, ${s.role})`).join(', ');
  }

  /** Display name: populations by their short ID name, everything else by label. */
  labelOf(id: string): string {
    const t = this.byId.get(id);
    if (!t) return SPECIES.find((s) => s.id === id)?.label ?? PHENOTYPES.find((p) => p.id === id)?.label ?? id;
    return t.kind === 'neuron population' ? this.popName(id) : t.label;
  }

  /** "keast 19: ventrolateral periaqueductal gray to Barrington's nucleus via midbrain via pons" */
  describePopulation(id: string): string {
    const t = this.byId.get(id);
    return t?.longLabel ? `${this.popName(id)}: ${t.longLabel}` : this.labelOf(id);
  }

  populations(): TermInfo[] {
    return this.data.terms.filter((t) => t.kind === 'neuron population');
  }

  /** Does a population have any of the SCKAN phenotypes of a concept (phen:...)? */
  hasPhenotype(popId: string, conceptId: string): boolean {
    const c = PHENOTYPES.find((p) => p.id === conceptId);
    const t = this.byId.get(popId);
    return !!c && !!t && t.phenotypes.some((p) => c.ids.includes(p));
  }

  /** Main phenotype label of a population (the autonomic/sensory/... one, not 'projection'). */
  mainPhenotype(popId: string): string | undefined {
    const ph = this.byId.get(popId)?.phenotypes ?? [];
    const main = ph.find((p) => p !== 'ilxtr:ProjectionPhenotype') ?? ph[0];
    return main ? phenotypeLabel(main) : undefined;
  }

  /** Every name the chat should recognise: map terms, phenotypes and species. */
  lexiconEntries(): LexiconEntry[] {
    const out: LexiconEntry[] = [];
    for (const t of this.data.terms) {
      const type = KIND_TYPE[t.kind] ?? 'Location';
      const push = (name: string, isPreferred: boolean) => out.push({ iri: t.id, type, label: t.label, name, isPreferred, onMap: true });
      push(t.label, true);
      for (const s of t.synonyms) push(s, false);
      // the ID itself, for experts: "UBERON:0001759", "uberon_0001759" and a full IRI all
      // normalise to the same words ("uberon 0001759")
      push(t.id, false);
      if (t.kind === 'neuron population') {
        push(shortName(t.id), false);                      // "keast 1" (from the ID)
        const fromLabel = t.label.replace(/^neuron type\s+/i, '');
        if (fromLabel !== t.label) push(fromLabel, false); // "kblad 1" (labels can be renamed while IDs stay)
        if (t.longLabel) push(t.longLabel, false);         // a pasted route sentence
      }
      if (t.kind === 'cell precision' || t.kind === 'attribute') {
        const bare = t.label.replace(/\s*\([^)]*\)\s*$/, '').trim();   // without "(Qi2024)" / "(indicator)"
        if (bare && bare !== t.label) push(bare, false);
      }
    }
    for (const p of PHENOTYPES) {
      out.push({ iri: p.id, type: 'Phenotype', label: p.label, name: p.label, isPreferred: true, onMap: true });
      const seen = new Set([normalizeKey(p.label)]);
      for (const name of [p.label, ...p.synonyms].flatMap(wordForms)) {
        const k = normalizeKey(name);
        if (seen.has(k)) continue;
        seen.add(k);
        out.push({ iri: p.id, type: 'Phenotype', label: p.label, name, isPreferred: false, onMap: true });
      }
    }
    for (const s of SPECIES) {
      out.push({ iri: s.id, type: 'Species', label: s.label, name: s.label, isPreferred: true, onMap: false });
      for (const n of s.synonyms) out.push({ iri: s.id, type: 'Species', label: s.label, name: n, isPreferred: false, onMap: false });
    }
    return out;
  }
}

/**
 * Where the map's cell precisions are: one query 35 request with all their IDs, summarised
 * by structure and role. Cell types are added to SCKAN over time, so this is read from the
 * server rather than assumed (for now: dorsal root and trigeminal ganglia).
 */
export async function loadCellSites(cq: CompetencyClient, index: MapIndex, signal?: AbortSignal): Promise<CellSite[]> {
  const ids = index.data.terms.filter((t) => t.kind === 'cell precision').map((t) => t.id);
  if (!ids.length) return [];
  const rows = await cq.run('35', { source_id: index.sourceId, cell_id: ids }, signal);
  const sites = new Map<string, CellSite & { set: Set<string> }>();
  for (const r of rows) {
    if (!r.feature_id || !r.cell_id) continue;
    const role = ROLES[r.type_id ?? ''] ?? 'node';
    const key = `${r.feature_id} ${role}`;
    const site = sites.get(key) ?? { id: r.feature_id, label: r.feature_label ?? index.labelOf(r.feature_id), role, cells: 0, set: new Set<string>() };
    site.set.add(r.cell_id);
    site.cells = site.set.size;
    sites.set(key, site);
  }
  const roleOrder = (r: string) => (r === 'soma' ? 0 : 1);
  return [...sites.values()]
    .sort((a, b) => roleOrder(a.role) - roleOrder(b.role) || b.cells - a.cells)
    .map(({ set, ...s }) => s);
}

/**
 * Which neuron populations share anatomical nodes with cell precisions (query 36 with all the
 * map's populations), as population -> the cell precisions. For now only a few sensory
 * populations do (those with a node at the dorsal root or trigeminal ganglion itself).
 */
export async function loadCellPopulations(cq: CompetencyClient, index: MapIndex, signal?: AbortSignal): Promise<Record<string, string[]>> {
  const pops = index.populations().map((p) => p.id);
  if (!pops.length || !index.hasCells()) return {};
  const rows = await cq.run('36', { source_id: index.sourceId, path_id: pops }, signal);
  const cells = new Map<string, Set<string>>();
  for (const r of rows) {
    if (!r.path_id || !r.cell_id) continue;
    const s = cells.get(r.path_id) ?? new Set<string>();
    s.add(r.cell_id);
    cells.set(r.path_id, s);
  }
  return Object.fromEntries([...cells].map(([p, s]) => [p, [...s]]));
}

const normalizeKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Everyday forms of a phenotype word, so the vocabulary needn't list them: the name itself,
 * its plural ("postganglionics"), the form without "-ic" ("preganglion"), and the adverb
 * ("sympathetically"). Only the last word changes ("sympathetic preganglion").
 */
export function wordForms(name: string): string[] {
  const words = name.split(' ');
  const last = words[words.length - 1];
  const head = words.slice(0, -1).join(' ');
  const forms = new Set([last]);
  if (!/y$/.test(last)) forms.add(`${last}s`);
  // without "-ic" only when it leaves a long word ("preganglion"), never an everyday one ("enter")
  if (/ic$/.test(last) && last.length - 2 >= 8) forms.add(last.slice(0, -2));
  if (/ic$/.test(last)) forms.add(`${last}ally`);
  if (/ory$/.test(last)) forms.add(last.replace(/ory$/, 'ories'));
  return [...forms].map((f) => (head ? `${head} ${f}` : f));
}
