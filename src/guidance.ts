// Guidance for users: starter questions built from the open map's own names, and
// follow-up suggestions for each answer. Every suggestion is a question the chat
// understands (tested in test/guidance.test.ts).

import type { Answer } from './types.ts';
import { MapIndex } from './mapindex.ts';

export interface QuestionGroup { title: string; questions: string[] }

// Prefer well-known structures that many maps have; fall back to whatever the map has.
const ORGANS = ['UBERON:0001255', 'UBERON:0000948', 'UBERON:0000945', 'UBERON:0001155', 'UBERON:0002107', 'UBERON:0002048'];
const GANGLIA = ['UBERON:0016508', 'UBERON:0002262', 'UBERON:0001989', 'UBERON:0000044'];
const POPULATIONS = ['ilxtr:neuron-type-keast-1', 'ilxtr:neuron-type-aacar-1', 'ilxtr:neuron-type-sstom-1'];

function firstPresent(index: MapIndex, ids: string[]): string | undefined {
  return ids.find((id) => index.get(id));
}

/** Example questions for the empty chat, using names that exist on this map. */
export function starterQuestions(index: MapIndex): QuestionGroup[] {
  const organ = firstPresent(index, ORGANS) ?? index.data.terms.find((t) => t.kind === 'anatomical')?.id;
  const ganglion = firstPresent(index, GANGLIA);
  const pop = firstPresent(index, POPULATIONS) ?? index.populations().find((p) => p.longLabel)?.id;
  const groups: QuestionGroup[] = [];
  const places: string[] = [];
  if (organ) places.push(`Which neurons innervate the ${index.labelOf(organ)}?`);
  if (ganglion) places.push(`Which neurons have their soma in the ${index.labelOf(ganglion)}?`);
  if (places.length) groups.push({ title: 'Neurons and places', questions: places });
  if (pop) groups.push({ title: 'One neuron population', questions: [`Tell me about ${index.popName(pop)}`, `Where does ${index.popName(pop)} terminate?`] });
  groups.push({ title: 'This map', questions: ['How many neurons are on this map?', 'Show all sympathetic preganglionic neurons'] });
  if (index.hasCells()) {
    const cellQs = ['Which cell types are available?'];
    // the structures where cell types have their soma (dorsal root and trigeminal ganglia, for now)
    for (const s of index.cellSomaSites().slice(0, 2)) cellQs.push(`Which cell types are in the ${s.label}?`);
    groups.push({ title: 'Cell types (neuron precisions)', questions: cellQs });
  }
  return groups;
}

/** What can be asked, in plain words, for the help panel. */
export const HELP_TOPICS: { title: string; text: string; example: string }[] = [
  { title: 'Places', text: 'Neurons that innervate, start in, pass through or involve a structure.', example: 'Which neurons innervate the bladder?' },
  { title: 'Connections', text: 'What connects two structures, or goes from one via another to a third.', example: 'What connects the pelvic ganglion to the bladder?' },
  { title: 'A neuron population', text: 'Its route, soma, terminals, nerves, forward connections, evidence and experts.', example: 'Tell me about keast 1' },
  { title: 'Types and counts', text: 'Sympathetic, parasympathetic, pre/postganglionic, sensory, enteric, motor.', example: 'Show all sensory neurons' },
  { title: 'Cell types', text: 'Cell precisions (neuron precisions): all of them by study, at a structure, in a population, expressing a gene, or one cell type in detail.', example: 'Which cells express Calca?' },
  { title: 'Follow-ups', text: 'Refine or continue: “only the sympathetic ones”, “where are their somas?”, “what about the colon?”. Click a map feature and ask “tell me about this”. In the box, ↑ and ↓ bring back earlier questions to edit.', example: 'Only the sympathetic ones' },
];

/** Up to three follow-up questions that make sense after this answer. */
export function followUps(answer: Answer, index: MapIndex): string[] {
  const ids = answer.resultIds ?? [];
  const out: string[] = [];
  const slots = answer.slots ?? {};
  if (answer.intentId === 'cells_all') return cellExamples(index);
  if (!answer.intentId || !ids.length) {
    if (slots.loc) out.push(`Which neurons are related to the ${index.labelOf(slots.loc)}?`);
    return out.slice(0, 3);
  }
  if (answer.resultType === 'Cell') {
    if (ids.length > 1) out.push('What do they express?', 'Where are they located?');
    else out.push(`Which neuron populations does ${index.labelOf(ids[0])} belong to?`, `What does ${index.labelOf(ids[0])} express?`);
    return out.slice(0, 3);
  }
  if (ids.length > 1) {
    // refine by a phenotype that some, but not all, results have
    for (const [concept, label] of [['phen:sympathetic', 'sympathetic'], ['phen:parasympathetic', 'parasympathetic'], ['phen:sensory', 'sensory']] as const) {
      const n = ids.filter((p) => index.hasPhenotype(p, concept)).length;
      if (n > 0 && n < ids.length && !slots.phen) { out.push(`Only the ${label} ones`); break; }
    }
    if (answer.intentId !== 'soma_of') out.push('Where are their somas?');
    // only if some of them share nodes with cell types (or that isn't known yet)
    if (ids.some((p) => index.hasCellsInPopulation(p) !== false)) out.push('Which cell types could they be?');
  } else {
    const p = index.popName(ids[0]);
    const next: Record<string, string[]> = {
      describe_population: [`What does ${p} connect to?`, `Which nerves does ${p} travel in?`,
                            ...(index.hasCellsInPopulation(ids[0]) !== false ? [`Which cell types make up ${p}?`] : [])],
      soma_of: [`What does ${p} innervate?`, `Tell me about ${p}`],
      terminals_of: [`Where is the soma of ${p}?`, `Tell me about ${p}`],
    };
    out.push(...(next[answer.intentId] ?? [`Tell me about ${p}`, `What does ${p} innervate?`]));
  }
  if (slots.loc && answer.intentId !== 'perturbation') out.push(`What might be affected by damage to the ${index.labelOf(slots.loc)}?`);
  return [...new Set(out)].slice(0, 3);
}

/** One question each by place, population and gene, using what the map's cell types really have. */
function cellExamples(index: MapIndex): string[] {
  const out: string[] = [];
  const site = index.cellSomaSites()[0];
  out.push(`Which cell types are in the ${site ? site.label : 'dorsal root ganglion'}?`);
  const pop = index.cellPopulations()[0];
  if (pop) out.push(`Which cell types make up ${index.popName(pop.id)}?`);
  const gene = index.get('NCBIGene:796') ?? index.data.terms.find((t) => t.kind === 'attribute');   // CALCA, else any attribute
  if (gene) out.push(`Which cells express ${index.labelOf(gene.id)}?`);
  return out;
}
