// Template answers built only from competency query rows and the map index.
// The optional LLM may reword `text`; the facts always come from here.

import type { Answer, Intent, Row } from './types.ts';
import { MapIndex, SEVERAL } from './mapindex.ts';
import { LIST_SEP } from './executor.ts';
import { PHENOTYPES, ROLES, phenotypeLabel } from './vocabulary.ts';

const MAX_LIST = 12;

const RELATION: Record<string, string> = {
  populations_soma_in: 'with soma in',
  populations_terminating_in: 'terminating in',
  populations_via: 'passing through',
  populations_involving: 'involving',
  route_through: 'going',
  populations_from_to: 'with soma in',
  shared_nerves: 'sharing a nerve with',
  shared_edges: 'sharing part of their route with',
  populations_of_cell: 'sharing nodes with',
  populations_by_evidence: 'supported by',
};

function list(v?: string): string[] { return v ? v.split(LIST_SEP).filter(Boolean) : []; }

/** '["UBERON:0001135", ["UBERON:0001258"]]' -> "smooth muscle tissue in neck of urinary bladder" */
export function nodeLabel(index: MapIndex, node?: string, known: Record<string, string> = {}): string {
  if (!node) return '';
  const lab = (t: string) => known[t] ?? index.labelOf(t);
  try {
    const [t, ctx] = JSON.parse(node) as [string, string[]];
    return [lab(t), ...ctx.map(lab)].join(' in ');
  } catch { return node; }
}

export function nodeTerms(node?: string): string[] {
  try { const [t, ctx] = JSON.parse(node ?? '') as [string, string[]]; return [t, ...ctx]; } catch { return []; }
}

function knownLabels(rows: Row[]): Record<string, string> {
  const k: Record<string, string> = {};
  for (const r of rows) if (r.feature_id && r.feature_label) k[r.feature_id] = r.feature_label;
  return k;
}

const MAX_ROUTE = 100;   // list lines show the start of the route sentence; "tell me about" shows it all

export function populationAnswer(index: MapIndex, ids: string[], head: string, base: Partial<Answer>, bySpecies = true): Answer {
  const line = (p: string) => {
    const d = index.describePopulation(p);
    return `• ${d.length > MAX_ROUTE ? d.slice(0, d.lastIndexOf(' ', MAX_ROUTE)) + ' …' : d}`;
  };
  // populations recorded for the map's species first, then other species, then none recorded;
  // all are shown (the map is the same whatever species the knowledge came from)
  const summary = bySpecies ? index.speciesSummary(ids) : undefined;
  const groups = summary ? index.speciesGroups(ids)! : undefined;
  const ordered = groups ? groups.flatMap((g) => g.ids) : ids;
  const lines: string[] = [];
  let shown = 0;
  for (const g of groups ?? [{ kind: 'map' as const, label: '', ids }]) {
    if (shown >= MAX_LIST) break;
    if (groups) lines.push(g.kind === 'map' ? `Recorded in ${g.label}:` : g.kind === 'general' ? `Recorded for ${g.label} in general:`
      : g.kind === 'none' ? 'No species recorded:' : g.label === SEVERAL ? `In ${SEVERAL}:` : `Only in ${g.label}:`);
    const take = g.ids.slice(0, MAX_LIST - shown);
    lines.push(...take.map(line));
    shown += take.length;
  }
  const more = ids.length > shown ? `\n…and ${ids.length - shown} more (highlighted on the map).` : '';
  return { ...base, text: `${head}${summary ? ` (${summary})` : ''}:\n${lines.join('\n')}${more}`, resultIds: ordered, resultType: 'Population',
           highlight: { populations: ordered, terms: [] } } as Answer;
}

/** "\nSpecies: none recorded in rat; 61 only in mouse, …" for a list of cell types ('' when all are the map's species or unknown). */
function cellSpecies(index: MapIndex, ids: string[]): string {
  const s = index.speciesSummary(ids, 'cell types');
  return s ? `\nSpecies: ${s}.` : '';
}

export function buildAnswer(index: MapIndex, intent: Intent, slots: Record<string, string>, rows: Row[]): Answer {
  // A slot can hold several IDs. Several populations or cell types (a follow-up on a list) are
  // all named; other kinds (a gene's IDs in several species) are one concept and keep one name.
  const lab = (id?: string) => {
    if (!id) return '';
    const ids = [...new Set(id.split(LIST_SEP).map((x) => x.trim()).filter(Boolean))];
    const kind = index.get(ids[0])?.kind;
    if (ids.length === 1 || (kind !== 'neuron population' && kind !== 'cell precision')) return index.labelOf(ids[0]);
    const names = ids.map((x) => index.labelOf(x));
    if (names.length <= 3) return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
    return `the ${names.length} ${kind === 'cell precision' ? 'cell types' : 'populations'} (${names.slice(0, 3).join(', ')}, …)`;
  };
  const interpretation = [
    { label: 'Intent', value: intent.id.replace(/_/g, ' ') },
    ...Object.entries(slots).map(([k, v]) => ({ label: k, value: lab(v), iri: v })),
  ];
  const base = { intentId: intent.id, slots, rows, interpretation };
  const phen = slots.phen ? `${lab(slots.phen)} ` : '';
  const filterPhen = (ids: string[]) => (slots.phen ? ids.filter((p) => index.hasPhenotype(p, slots.phen)) : ids);

  switch (intent.answer) {
    // ---------- lists of neuron populations ----------
    case 'populations': {
      let ids = [...new Set(rows.map((r) => r.path_id).filter((x): x is string => !!x))];
      if (intent.exclude_self) ids = ids.filter((p) => p !== slots.pop);
      ids = filterPhen(ids);
      const target = intent.id === 'route_through'
        ? `from ${lab(slots.loc)} via ${lab(slots.via)} to ${lab(slots.locB)}`
        : intent.id === 'populations_from_to' ? `${lab(slots.loc)} and terminals in ${lab(slots.locB)}`
        : lab(slots.loc ?? slots.pop ?? slots.cell ?? slots.evidence);
      const rel = `${phen}populations ${RELATION[intent.id] ?? 'matching'} ${target}`.trim();
      if (!ids.length) return { ...base, text: `No ${rel} on this map.`, resultIds: [] };
      return populationAnswer(index, ids, `Found ${ids.length} ${rel}`, base);
    }
    case 'connections': {
      // query 5: each row is a pair of connected routes through a common soma
      const ids = filterPhen([...new Set(rows.flatMap((r) => [r.path_start_0, r.path_destination_0, r.path_start_1, r.path_destination_1,
        ...list(r.connected_paths_0), ...list(r.connected_paths_1)]).filter((x): x is string => !!x))]);
      const rel = `${phen}populations connecting ${lab(slots.loc)} and ${lab(slots.locB)}`;
      if (!ids.length) return { ...base, text: `No ${rel} on this map.`, resultIds: [] };
      const somas = [...new Set(rows.map((r) => nodeLabel(index, r.soma)).filter(Boolean))];
      const ans = populationAnswer(index, ids, `Found ${ids.length} ${rel}${somas.length ? ` (via somas in ${somas.slice(0, 4).join('; ')})` : ''}`, base);
      return ans;
    }
    case 'phenotype_list': {
      const ids = index.populations().filter((t) => index.hasPhenotype(t.id, slots.phen)).map((t) => t.id);
      if (!ids.length) return { ...base, text: `No ${lab(slots.phen)} populations on this map.`, resultIds: [] };
      return populationAnswer(index, ids, `Found ${ids.length} ${lab(slots.phen)} populations`, base);
    }
    case 'counts': {
      const ids = filterPhen(intent.executor.kind === 'local' ? index.populations().map((t) => t.id)
        : [...new Set(rows.map((r) => r.path_id).filter((x): x is string => !!x))]);
      const counts = new Map<string, number>();
      for (const id of ids) { const p = index.mainPhenotype(id) ?? 'unclassified'; counts.set(p, (counts.get(p) ?? 0) + 1); }
      const where = slots.loc ? ` involving ${lab(slots.loc)}` : ' on this map';
      if (!ids.length) return { ...base, text: `No ${phen}populations${where}.` };
      return { ...base, text: `${ids.length} ${phen}populations${where}: ${[...counts].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n} ${k}`).join(', ')}.`, resultIds: ids,
               highlight: slots.loc ? { populations: ids, terms: [] } : undefined };
    }

    // ---------- about one population ----------
    case 'describe_population': {
      const t = index.get(slots.pop);
      const byRole = groupNodes(index, rows);
      const parts = ['soma', 'axon', 'nerve', 'axon terminal', 'sensory terminal', 'dendrite']
        .filter((k) => byRole.has(k)).map((k) => `${k}: ${[...byRole.get(k)!].join(', ')}`);
      const ph = (t?.phenotypes ?? []).filter((p) => p !== 'ilxtr:ProjectionPhenotype').map(phenotypeLabel);
      const head = `${index.popName(slots.pop)} (${t?.label ?? slots.pop}${ph.length ? `, ${ph.join(', ')}` : ''})`;
      return { ...base, text: `${head}${t?.longLabel ? `\n${t.longLabel}.` : ''}${parts.length ? `\n\n${parts.join('\n')}` : ''}`,
               resultIds: [slots.pop], highlight: { populations: [slots.pop], terms: [] } };
    }
    case 'population_nodes': {
      const pops = slots.pop.split(LIST_SEP).map((p) => p.trim());
      const lines = pops.map((p) => {
        const byRole = groupNodes(index, rows.filter((r) => r.path_id === p));
        const only = byRole.size === 1 && [...byRole.keys()][0] === intent.role;
        return byRole.size ? `${index.labelOf(p)} ${intent.role ?? 'locations'}: ${[...byRole].map(([k, v]) => `${only ? '' : `${k}: `}${[...v].join(', ')}`).join('; ')}.`
          : `No ${intent.role ?? 'locations'} recorded for ${index.labelOf(p)}.`;
      });
      return { ...base, text: lines.join('\n'), resultIds: pops,
               highlight: { populations: pops, terms: [...new Set(rows.flatMap((r) => nodeTerms(r.node_id).slice(0, 1)))] } };
    }
    case 'nerves': {
      const nerves = new Map(rows.filter((r) => r.nerve_id).map((r) => [r.nerve_id!, r.label ?? index.labelOf(r.nerve_id!)]));
      const subject = lab(slots.pop ?? slots.loc);
      if (!nerves.size) return { ...base, text: `No nerves found for ${subject}.` };
      return { ...base, text: `${nerves.size} nerve${nerves.size > 1 ? 's' : ''} for ${subject}: ${[...nerves.values()].join(', ')}.`,
               highlight: { populations: [], terms: [...nerves.keys()] } };
    }
    case 'nodes': {
      const nodes = [...new Set(rows.map((r) => r.label ?? nodeLabel(index, r.node_id)).filter(Boolean))];
      if (!nodes.length) return { ...base, text: `Nothing found that a perturbation of ${lab(slots.loc)} might affect.` };
      return { ...base, text: `A perturbation of ${lab(slots.loc)} might affect ${nodes.length} structure${nodes.length > 1 ? 's' : ''}: ${nodes.slice(0, 25).join(', ')}${nodes.length > 25 ? ', …' : ''}.`,
               highlight: { populations: [], terms: [...new Set(rows.flatMap((r) => nodeTerms(r.node_id).slice(0, 1)))] } };
    }
    case 'forward': {
      const down = [...new Set(rows.filter((r) => Number(r.distance) > 0).map((r) => r.dest_path_id!))];
      const up = [...new Set(rows.filter((r) => Number(r.distance) < 0).map((r) => r.dest_path_id!))];
      const other = [...new Set(rows.filter((r) => !r.distance || Number(r.distance) === 0).map((r) => r.dest_path_id!))].filter((p) => p && p !== slots.pop);
      const name = lab(slots.pop);
      const ids = [...new Set([...down, ...up, ...other])].filter((p) => p !== slots.pop);
      if (!ids.length) return { ...base, text: `${name} has no recorded forward or backward connections.`, resultIds: [] };
      const fmt = (xs: string[]) => xs.map((p) => index.popName(p)).join(', ');
      const s = [down.length ? `forwards to ${fmt(down)}` : '', up.length ? `receives from ${fmt(up)}` : '', other.length ? `connected with ${fmt(other)}` : ''].filter(Boolean).join('; ');
      return { ...base, text: `${name} ${s}.`, resultIds: ids, resultType: 'Population', highlight: { populations: [slots.pop, ...ids], terms: [] } };
    }
    case 'connected_populations': {
      // script result (query 26, filtered): populations with the phenotype linked to the given ones
      const set = (slots.pop ?? '').split(LIST_SEP).map((x) => x.trim()).filter(Boolean);
      const up = new Map<string, Set<string>>(), down = new Map<string, Set<string>>();
      for (const r of rows) {
        if (!r.dest_path_id || !r.base_path_id) continue;
        const d = Number(r.distance), m = d < 0 ? up : down;
        if (!m.has(r.dest_path_id)) m.set(r.dest_path_id, new Set());
        m.get(r.dest_path_id)!.add(r.base_path_id);
      }
      const who = set.length === 1 ? index.popName(set[0]) : 'them';
      const line = (id: string, to: Set<string>, dir: string) =>
        `• ${index.popName(id)} (${index.mainPhenotype(id) ?? 'unclassified'}) ${dir} ${[...to].map((p) => index.popName(p)).join(', ')}`;
      const byName = (a: [string, Set<string>], b: [string, Set<string>]) =>
        index.popName(a[0]).localeCompare(index.popName(b[0]), undefined, { numeric: true });
      // the new set in the order shown: those projecting onto them, then those receiving from them
      const ids = [...new Set([...[...up].sort(byName), ...[...down].sort(byName)].map(([id]) => id))];
      if (!ids.length) return { ...base, text: `No ${phen}populations are connected to ${who} on this map.`, resultIds: [] };
      const parts: string[] = [];
      if (up.size) parts.push(`${up.size} ${phen}population${up.size > 1 ? 's' : ''} project${up.size > 1 ? '' : 's'} onto ${who}:\n${[...up].sort(byName).map(([id, to]) => line(id, to, '→')).join('\n')}`);
      if (down.size) parts.push(`${down.size} ${phen}population${down.size > 1 ? 's' : ''} receive${down.size > 1 ? '' : 's'} from ${who}:\n${[...down].sort(byName).map(([id, to]) => line(id, to, '←')).join('\n')}`);
      return { ...base, text: parts.join('\n'), resultIds: ids, resultType: 'Population',
               setLabel: `${phen}populations connected to ${set.length === 1 ? who : 'the previous ones'}`,
               highlight: { populations: [...set, ...ids], terms: [] } };
    }
    case 'mapping': {
      const diff = rows.filter((r) => r.sckan_node_id && r.node_id && r.sckan_node_id !== r.node_id);
      const name = lab(slots.pop);
      if (!rows.length) return { ...base, text: `No node mapping recorded for ${name}.` };
      if (!diff.length) return { ...base, text: `All ${rows.length} SCKAN nodes of ${name} are drawn as themselves on this map.` };
      return { ...base, text: `${diff.length} of ${rows.length} SCKAN nodes of ${name} are drawn as a different structure: ${diff.map((r) => `${r.sckan_node_label ?? r.sckan_node_id} → drawn as ${r.node_label ?? r.node_id}`).join('; ')}.` };
    }
    case 'experts': {
      const ex = [...new Set(rows.map((r) => r.expert_id).filter(Boolean))];
      return { ...base, text: ex.length ? `Expert consultants for ${lab(slots.pop)}: ${ex.join(', ')}.` : `No expert consultants recorded for ${lab(slots.pop)}.` };
    }
    case 'evidence': {
      const ev = [...new Set(rows.map((r) => r.evidence_id).filter(Boolean))];
      return { ...base, text: ev.length ? `Evidence for ${lab(slots.pop)} in ${index.labelOf(rows[0]?.taxon_id ?? '') || 'this species'}: ${ev.join(', ')}.` : `No evidence recorded for ${lab(slots.pop)} in this map's species.` };
    }
    case 'notes': {
      const subject = lab(slots.pop ?? slots.cell);
      const notes = [...new Set(rows.map((r) => r.note).filter(Boolean))];
      if (!notes.length) return { ...base, text: `No curator notes for ${subject}.` };
      return { ...base, text: `Curator notes for ${subject}:\n${notes.map((n) => `• ${n}`).join('\n')}` };
    }
    case 'species_diff': {
      const byTaxon = new Map<string, Set<string>>();
      for (const r of rows) if (r.path_id) (byTaxon.get(r.taxon_id ?? '?') ?? byTaxon.set(r.taxon_id ?? '?', new Set()).get(r.taxon_id ?? '?')!).add(r.path_id);
      if (!byTaxon.size) return { ...base, text: `No differences found for ${lab(slots.species)}.` };
      const ids = [...new Set(rows.map((r) => r.path_id!).filter(Boolean))];
      return { ...base, text: [...byTaxon].map(([t, ps]) => `${index.labelOf(t)}: ${ps.size} population${ps.size > 1 ? 's' : ''} (${[...ps].slice(0, 8).map((p) => index.popName(p)).join(', ')}${ps.size > 8 ? ', …' : ''})`).join('\n'),
               resultIds: ids, resultType: 'Population' };
    }
    case 'highlight': {
      return { ...base, text: `Highlighting ${lab(slots.loc)}.`, highlight: { populations: [], terms: [slots.loc] } };
    }

    // ---------- cell precisions ----------
    case 'cell_list': {
      const byCell = new Map<string, Set<string>>();
      const known = knownLabels(rows);
      for (const r of rows) {
        if (!r.cell_id) continue;
        const why = byCell.get(r.cell_id) ?? new Set<string>();
        if (r.node_id) why.add(nodeLabel(index, r.node_id, known));
        else if (r.feature_label || r.feature_id) why.add(r.feature_label ?? r.feature_id!);
        byCell.set(r.cell_id, why);
      }
      const subject = lab(slots.pop ?? slots.loc ?? slots.attr);
      const rel = intent.id === 'cells_of_population' ? `sharing nodes with ${subject}`
        : intent.id === 'cells_with_attribute' ? `with ${subject}` : `located in ${subject}`;
      if (!byCell.size) {
        const somas = index.cellSomaSites();
        if (intent.id === 'cells_at_location' && index.cellSites?.length) {
          // explain where cell types are recorded, rather than a bare "none"
          return { ...base, resultIds: [], resultType: 'Cell',
                   text: `No cell types are recorded at the ${subject}. On this map, cell types are recorded at: ${index.describeCellSites()}.`,
                   choices: somas.slice(0, 3).map((s) => ({ label: `Which cell types are in the ${s.label}?`, query: `Which cell types are in the ${s.label}?` })) };
        }
        const withCells = index.cellPopulations();
        if (intent.id === 'cells_of_population' && withCells.length) {
          const names = withCells.map((p) => index.popName(p.id));
          return { ...base, resultIds: [], resultType: 'Cell',
                   text: `No cell types share anatomical nodes with ${subject}. On this map, ${withCells.length} population${withCells.length > 1 ? 's' : ''} do${withCells.length > 1 ? '' : 'es'}: ${names.slice(0, 8).join(', ')}${names.length > 8 ? ` and ${names.length - 8} more` : ''}.`,
                   choices: names.slice(0, 2).map((n) => ({ label: `Which cell types make up ${n}?`, query: `Which cell types make up ${n}?` })) };
        }
        return { ...base, text: `No cell precisions ${rel}.`, resultIds: [], resultType: 'Cell' };
      }
      if (intent.id === 'cells_of_population') {
        // Group by what is shared: sharing only a generic soma site (the dorsal root ganglion,
        // where every cell type of the map is) says little; sharing terminals as well says more.
        const groups = new Map<string, string[]>();          // shared nodes (sorted) -> cells
        for (const [id, nodes] of byCell) {
          const key = [...nodes].filter(Boolean).sort().join(' + ');
          groups.set(key, [...(groups.get(key) ?? []), id]);
        }
        for (const [k, cells] of groups) groups.set(k, index.bySpecies(cells));
        const ordered = [...groups].sort((a, b) => b[0].split(' + ').length - a[0].split(' + ').length || a[1].length - b[1].length);
        const ids = ordered.flatMap(([, cells]) => cells);
        const top = ordered[0][0].split(' + ').length;
        const parts = ordered.map(([nodes, cells], i) => {
          const list = nodes.split(' + ');
          const s_ = cells.length > 1 ? '' : 's';
          const names = cells.length <= 8 || i === 0 ? `: ${cells.slice(0, 12).map((c) => index.labelOf(c)).join(', ')}${cells.length > 12 ? ', …' : ''}` : '';
          if (list.length === 1 && top > 1) return `• ${cells.length} share${s_} only the ${list[0]}`;
          return `• ${cells.length} share${s_} ${list.length > 1 ? `${list.length} nodes (${list.join(', ')})` : `the ${list[0]}`}${names}`;
        });
        const total = `${ids.length} cell type${ids.length > 1 ? 's' : ''} share${ids.length > 1 ? '' : 's'} anatomical nodes with ${subject}`;
        return { ...base, resultIds: ids, resultType: 'Cell',
                 text: `${total}:\n${parts.join('\n')}${cellSpecies(index, ids)}\nShared nodes suggest, but do not prove, that a cell type belongs to a population; sharing more of them is a closer match.` };
      }
      if (intent.id === 'cells_at_location') {
        // Say which part of the cell is at the place: the skin holds the sensory terminals of
        // DRG cell types, not the cells themselves ("at: skin of body" read as if they were there).
        const byRole = new Map<string, string[]>();
        for (const r of rows) {
          if (!r.cell_id) continue;
          const role = ROLES[r.type_id ?? ''] ?? 'a node';
          const cells = byRole.get(role) ?? [];
          if (!cells.includes(r.cell_id)) cells.push(r.cell_id);
          byRole.set(role, cells);
        }
        for (const [role, cells] of byRole) byRole.set(role, index.bySpecies(cells));
        const ids = [...new Set([...byRole.values()].flat())];
        const plural = (role: string) => (role === 'soma' ? 'soma' : `${role}s`);
        const names = (cells: string[]) => `${cells.slice(0, MAX_LIST).map((c) => index.labelOf(c)).join(', ')}${cells.length > MAX_LIST ? `, … (${cells.length - MAX_LIST} more)` : ''}`;
        const groups = [...byRole].sort((a, b) => b[1].length - a[1].length);
        const text = groups.length === 1
          ? `${ids.length} cell type${ids.length > 1 ? 's have their' : ' has its'} ${plural(groups[0][0])} in the ${subject}:\n${names(groups[0][1])}`
          : `${ids.length} cell types have a part in the ${subject}:\n${groups.map(([role, cells]) => `• ${plural(role)} (${cells.length}): ${names(cells)}`).join('\n')}`;
        return { ...base, text: text + cellSpecies(index, ids), resultIds: ids, resultType: 'Cell' };
      }
      const ids = index.bySpecies([...byCell.keys()]);
      const lines = ids.slice(0, MAX_LIST).map((id) => {
        const why = [...byCell.get(id)!].filter(Boolean);
        return `• ${index.labelOf(id)}${why.length && intent.id !== 'cells_with_attribute' ? ` (${intent.id === 'cells_of_population' ? 'shares' : 'at'}: ${why.slice(0, 3).join('; ')}${why.length > 3 ? '; …' : ''})` : ''}`;
      });
      const more = ids.length > MAX_LIST ? `\n…and ${ids.length - MAX_LIST} more.` : '';
      const note = intent.id === 'cells_of_population' ? '\nShared anatomical nodes suggest, but do not prove, that a cell type belongs to the population.' : '';
      return { ...base, text: `Found ${ids.length} cell precision${ids.length > 1 ? 's' : ''} ${rel}:\n${lines.join('\n')}${more}${cellSpecies(index, ids)}${note}`, resultIds: ids, resultType: 'Cell' };
    }
    case 'cell_overview': {
      // map-wide: the cell precisions of the map's SCKAN release, grouped by the study in their label
      const cells = index.data.terms.filter((t) => t.kind === 'cell precision');
      if (!cells.length) return { ...base, text: 'No cell precisions are available for this map.', resultIds: [], resultType: 'Cell' };
      const byStudy = new Map<string, number>();
      for (const t of cells) {
        const study = t.label.match(/\(([^)]*)\)\s*$/)?.[1] ?? 'other';
        byStudy.set(study, (byStudy.get(study) ?? 0) + 1);
      }
      const studies = [...byStudy].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} (${n})`).join(', ');
      const where = index.cellSites?.length ? `\nThey are recorded at: ${index.describeCellSites()}.` : '';
      // example questions are offered as follow-up buttons (guidance.followUps)
      return { ...base, resultIds: [], resultType: 'Cell',
               text: `${cells.length} cell precisions (neuron precisions) are known for this map's SCKAN release, from ${byStudy.size} ${byStudy.size > 1 ? 'studies' : 'study'}: ${studies}.${where}${cellSpecies(index, cells.map((t) => t.id))}\n`
                 + 'You can ask about them by place, by neuron population or by gene:' };
    }
    case 'cell_properties': {
      if (!rows.length) return { ...base, text: `No details found for ${lab(slots.cell)}.` };
      const r = rows[0];
      const gather = (k: string) => [...new Set(rows.flatMap((x) => list(x[k])))];
      const parts = [
        gather('taxon_id').length ? `Species: ${gather('taxon_id').map((t) => index.labelOf(t)).join(', ')}` : '',
        r.biological_sex ? `Sex: ${index.labelOf(r.biological_sex)}` : '',
        gather('phenotype').length ? `Phenotype: ${gather('phenotype').map(phenotypeLabel).join(', ')}` : '',
        gather('superclass_id').length ? `Subclass of: ${gather('superclass_id').map((c) => index.labelOf(c)).join(', ')}` : '',
        gather('subclass_id').length ? `Subclasses: ${gather('subclass_id').map((c) => index.labelOf(c)).join(', ')}` : '',
        gather('reference').length ? `References: ${gather('reference').join(', ')}` : '',
        gather('dataset_id').length ? `Datasets: ${gather('dataset_id').join(', ')}` : '',
      ].filter(Boolean);
      const notes = [r.alert ? `⚠ ${r.alert}` : '', ...gather('curator_note').map((n) => `Curator note: ${n}`)].filter(Boolean);
      const long = r.long_label && r.long_label !== r.cell_label ? `\n${r.long_label}` : '';
      return { ...base, text: `${r.cell_label ?? lab(slots.cell)} (${r.cell_id ?? slots.cell})${long}\n${parts.join('\n')}${notes.length ? '\n' + notes.join('\n') : ''}`, resultIds: [slots.cell], resultType: 'Cell' };
    }
    case 'cell_locations': {
      const byRole = new Map<string, Set<string>>();
      const terms = new Set<string>();
      const known = knownLabels(rows);
      for (const r of rows) {
        const role = ROLES[r.type_id ?? ''] ?? (r.type_id ?? 'location').replace(/^ilxtr:/, '');
        const s = byRole.get(role) ?? new Set<string>();
        s.add(r.node_id ? nodeLabel(index, r.node_id, known) : r.feature_label ?? r.feature_id ?? '');
        byRole.set(role, s);
        const first = nodeTerms(r.node_id)[0] ?? r.feature_id;
        if (first) terms.add(first);
      }
      if (!byRole.size) return { ...base, text: `No locations recorded for ${lab(slots.cell)} on this map.` };
      return { ...base, text: `${lab(slots.cell)}: ${[...byRole].map(([k, v]) => `${k}: ${[...v].join(', ')}`).join('; ')}.`,
               resultIds: [slots.cell], resultType: 'Cell', highlight: { populations: [], terms: [...terms] } };
    }
    case 'attribute_list': {
      const cells = slots.cell.split(LIST_SEP).map((c) => c.trim());
      const lines = cells.map((cell) => {
        const byType = new Map<string, Set<string>>();
        for (const r of rows.filter((x) => x.cell_id === cell)) {
          const t = (r.type_id ?? 'attribute').replace(/^ilxtr:has/, '').replace(/Phenotype$/, '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
          const s = byType.get(t) ?? new Set<string>();
          if (r.feature_id) s.add(index.get(r.feature_id)?.label ?? r.feature_label ?? r.feature_id);
          byType.set(t, s);
        }
        return byType.size ? `${index.labelOf(cell)}: ${[...byType].map(([k, v]) => `${k}: ${[...v].join(', ')}`).join('; ')}.`
          : `No descriptive attributes recorded for ${index.labelOf(cell)}.`;
      });
      return { ...base, text: lines.join('\n'), resultIds: cells, resultType: 'Cell' };
    }
    default: {
      if (!rows.length) return { ...base, text: 'No results.' };
      const cols = Object.keys(rows[0]).filter((c) => c !== 'source_id' && c !== 'sckan_id');
      return { ...base, text: rows.slice(0, MAX_LIST).map((r) => cols.map((c) => r[c] ?? '-').join(' | ')).join('\n') };
    }
  }
}

/** Query 43 rows -> role -> node labels. */
function groupNodes(index: MapIndex, rows: Row[]): Map<string, Set<string>> {
  const byRole = new Map<string, Set<string>>();
  for (const r of rows) {
    const role = ROLES[r.type_id ?? ''] ?? (r.type_id ?? 'location');
    const s = byRole.get(role) ?? new Set<string>();
    s.add(r.node_label || nodeLabel(index, r.node_id));
    byRole.set(role, s);
  }
  return byRole;
}

export { PHENOTYPES };
