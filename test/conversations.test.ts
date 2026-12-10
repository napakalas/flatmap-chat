// Conversations, checked turn by turn. Each dialogue starts a fresh conversation on the map;
// add real transcripts here as they come in. A turn checks what the chat understood (intent,
// slots) and/or what it said (text: a regular expression), and optionally that it asked the
// server nothing (local: true).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadChat } from '../scripts/load.ts';

type Turn = {
  /** a feature clicked on the map before this turn */
  select?: { id: string; type: 'Population' | 'Location' | 'Cell' };
  say: string;
  intent?: string;
  slots?: Record<string, string>;
  text?: RegExp;
  noText?: RegExp;
  /** answered without a competency request */
  local?: boolean;
};
type Dialogue = { name: string; map?: 'rat' | 'pig'; turns: Turn[] };

const K = (...n: number[]) => n.map((x) => `ilxtr:neuron-type-keast-${x}`).join(' ; ');
const BLADDER = 'UBERON:0001255';
const BLADDER_SET = K(1, 10, 11, 2, 3, 4);
const PREGANGLIONIC_UPSTREAM = /^4 preganglionic populations project onto them:\n• kblad 5 \(parasympathetic preganglionic\) → kblad 1\n• kblad 6 \(sympathetic preganglionic\) → kblad 2\n• kblad 7 \(sympathetic preganglionic\) → kblad 3\n• kblad 8 \(sympathetic preganglionic\) → kblad 4$/m;

const DIALOGUES: Dialogue[] = [
  {
    // every list answer has the same shape: summary line, one bullet per item; "express" shows genes
    name: 'common list shape: cell types in the skin → what do they express → their attributes',
    turns: [
      { say: 'which cell types are in the skin', intent: 'cells_at_location', text: /^9 cell types have their sensory terminals in the skin of body:\n• DRG Ab Field\.SA1\.LTMR \(Qi2024\)\n• DRG CGRP-alpha/ },
      { say: 'what do they express?', intent: 'cell_attributes',
        text: /^The 9 cell types express 13 genes, most often Piezo2 \(6\), Calca \(3\), Trpv1 \(3\), .*:\n• DRG Ab Field\.SA1\.LTMR \(Qi2024\): no genes recorded\n• DRG CGRP-alpha \(Qi2024\): Sstr2 \(indicator\), Calca, Trpv1\n(?:.*\n)*• DRG CGRP-theta1 \(Qi2024\): Trpv1 \(higher expression\), Mrgpra3, Piezo2\n/, noText: /ilxtr:HigherExpression/ },
      { say: 'what are their attributes?', intent: 'cell_attributes',
        text: /\n• DRG CGRP-alpha \(Qi2024\): genes: Sstr2 \(indicator\), Calca, Trpv1; axon: type C nerve fiber; functional: heat-sensitive phenotype; neurotransmitter: peptide; sensory ending: unencapsulated tactile receptor\n/ },
    ],
  },
  {
    // a perturbation answer: the populations through the place, then what they reach, by role, counted
    name: 'perturbation: damage to the vagus nerve, grouped by role, full list for download',
    turns: [
      { say: 'What might be affected by damage to the vagus nerve', intent: 'perturbation', slots: { loc: 'UBERON:0001759' },
        text: /^Damage to the vagus nerve could affect the 37 neuron populations that have a part in it \(12 recorded in rat, .*\), and through them 94 structures:\n• Where their axons end \(19\): nucleus of solitary tract \(14\), .*\n• What they sense from \(sensory endings\) \(23\): .*\n• Where their cell bodies are \(5\): inferior vagus X ganglion \(15\), dorsal motor nucleus of vagus nerve \(12\), .*\n• Nerves and ganglia along the way \(35\): .*\n\(Numbers are how many/ },
      { say: 'which of them are sensory', local: true },
    ],
  },
  {
    // species from query 42: the map's species first, the rest after; the set can be narrowed by species
    name: 'species: sympathetic populations → only the rat ones → which of them are human; cell types say none are rat',
    turns: [
      { say: 'show all sympathetic neurons', intent: 'populations_by_phenotype',
        text: /^Found 136 sympathetic populations \(38 recorded in rat, 32 for mammals in general, 48 only in human, 7 only in mouse, 4 only in cat, 4 in several species \(human, dog, pig\) and 3 only in dog\):\nRecorded in rat:\n• mmset4 9/ },
      { say: 'only the rat ones', local: true,
        text: /^38 of the 136 sympathetic populations are recorded in rat:\n• mmset4 9(?:.*\n)+…and 26 more \(highlighted on the map\)\.\n32 more are recorded for mammals in general\.$/ },
      { say: 'which of them are human?', local: true, text: /^1 of the 38 sympathetic populations recorded in rat is recorded in human:\n• mmset4 9/ },
      { say: 'which cell types are in the dorsal root ganglion', intent: 'cells_at_location',
        text: /\nSpecies: none recorded in rat, 63 only in human, 61 only in mouse, 14 in several species \(mouse, guinea pig, macaque, human\), 13 only in macaque and 10 only in guinea pig\.$/ },
    ],
  },
  {
    // two phenotypes joined by "connected": the ones at the place anchor, the others come through connections
    name: 'connected preganglionic and postganglionic neurons terminating at the bladder → their somas',
    turns: [
      { say: 'show me connected preganglionic and postganglionic neurons terminate at bladder', intent: 'connected_with_phenotype',
        text: /^Found 4 postganglionic populations terminating in urinary bladder:\n(?:.*\n){4}No preganglionic populations terminating in urinary bladder on this map\. They reach it through synapses on the postganglionic ones:\n4 preganglionic populations project onto them:\n• kblad 5 \(parasympathetic preganglionic\) → kblad 1\n• kblad 6 \(sympathetic preganglionic\) → kblad 2\n• kblad 7 \(sympathetic preganglionic\) → kblad 3\n• kblad 8 \(sympathetic preganglionic\) → kblad 4$/ },
      { say: 'where are their somas?', intent: 'soma_of', text: /^Somas of the 8 populations \(14 structures\):\n• kblad 1: pelvic ganglion\n(?:.*\n)*• kblad 8: lamina VII/ },
    ],
  },
  {
    // grammar words never go to the name search, and gene expression is planned through cell types
    name: 'motor populations with gene expression → their somas → do they have gene expression → within these, all cell types',
    turns: [
      // (no gene expression request: none of them shares nodes with a cell type)
      { say: 'motoric populations with gene expression', intent: 'gene_expression_of',
        text: /^None of the 12 motor populations share anatomical nodes with cell types that express genes\. They share no nodes with any cell type .*\n\(Gene expression is recorded for cell types, not populations: populations → cell types \(query 36\) → gene expression \(query 34\)\.\)\nThe 12 motor populations \(1 recorded in rat, 7 for mammals in general and 4 only in human\):\nRecorded in rat:\n• kblad 9/ },
      { say: 'Where are their somas?', intent: 'soma_of', text: /^Somas of the 12 populations \(11 structures\):\n• kblad 9: lamina IX/ },
      { say: 'do they have gene expression', intent: 'gene_expression_of', local: true, text: /^No\. None of the 12 motor populations/ },
      { say: 'within these populations, get all cell types', intent: 'cells_of_population', local: true,
        text: /^No cell types share anatomical nodes with the 12 populations/, noText: /isn't on this map/ },
    ],
  },
  {
    name: 'sensory populations with gene expression → how many of them express Calca → a yes/no about one population',
    turns: [
      { say: 'sensory populations with gene expression', intent: 'gene_expression_of',
        text: /^16 of the 61 sensory populations share anatomical nodes with cell types that express genes:\n• pain2 6: 154 cell types \(CALCA, PIEZO2, .*\(83 genes\)\)\n/ },
      { say: 'how many of them express Calca', intent: 'gene_expression_of', text: /^All 16 sensory populations with gene expression share anatomical nodes with cell types that express C[Aa][Ll][Cc][Aa]:/ },
      { say: 'does pain1 1 have gene expression', intent: 'gene_expression_of', slots: { pop: 'pain1:1' }, text: /^Yes\. pain1 1 shares anatomical nodes with cell types that express genes/ },
    ],
  },
  {
    name: 'question forms: yes/no over a set of cell types, a yes/no that finds nothing, and how',
    turns: [
      { say: 'which cell types are in the dorsal root ganglion', intent: 'cells_at_location' },
      { say: 'do they express Trpv1', intent: 'gene_expression_of', text: /^Yes\. 4 of the 161 cell types express Trpv1:/ },
      { say: 'is there any cell type in the liver', intent: 'cells_at_location', text: /^No\. No cell types are recorded at the liver/ },
      { say: 'how does keast 1 reach the bladder', intent: 'describe_population', slots: { pop: 'ilxtr:neuron-type-keast-1' } },
    ],
  },
  {
    name: 'bladder → "which ones preganglion" (word form) → correction → their somas',
    turns: [
      { say: 'which neurons innervate the bladder', intent: 'populations_terminating_in', slots: { loc: BLADDER }, text: /^Found 6 populations terminating in urinary bladder:/ },
      // filtered in the browser: none are preganglionic, so it explains and looks upstream (query 26)
      { say: 'which ones preganglion', intent: 'connected_with_phenotype',
        text: /^None of the 6 populations terminating in urinary bladder are preganglionic \(they are 3 sympathetic postganglionic, 2 sensory and 1 parasympathetic postganglionic\)\./ },
      // a correction replaces the previous turn: same set, same answer
      { say: 'i mean which neurons are preganglionic', intent: 'connected_with_phenotype', text: PREGANGLIONIC_UPSTREAM },
      // the 4 preganglionic populations are now the set
      { say: 'where are their somas', intent: 'soma_of', slots: { pop: K(5, 6, 7, 8) } },
    ],
  },
  {
    name: 'pig: bladder → "which ones preganglion"',
    map: 'pig',
    turns: [
      { say: 'which neurons innervate the bladder', intent: 'populations_terminating_in', text: /^Found 6 populations terminating in urinary bladder \(none recorded in pig and 6 only in rat\):\nOnly in rat:\n/ },
      { say: 'which ones preganglion', intent: 'connected_with_phenotype', text: PREGANGLIONIC_UPSTREAM },
    ],
  },
  {
    name: 'bladder → "from these bladder related neurons, which ones are preganglionic" (subject restated)',
    turns: [
      { say: 'which neurons innervate the bladder', intent: 'populations_terminating_in' },
      { say: 'from these bladder related neurons, which ones are preganglionic', intent: 'connected_with_phenotype', text: PREGANGLIONIC_UPSTREAM },
    ],
  },
  {
    name: 'bladder → asking for the connection directly',
    turns: [
      { say: 'which neurons innervate the bladder', intent: 'populations_terminating_in' },
      { say: 'which preganglionic neurons project onto them', intent: 'connected_with_phenotype',
        slots: { pop: BLADDER_SET, phen: 'phen:preganglionic' }, text: /^4 preganglionic populations project onto them:/, noText: /None of/ },
    ],
  },
  {
    name: 'bladder → "which of them are sensory" filters the set, without a request',
    turns: [
      { say: 'which neurons innervate the bladder', intent: 'populations_terminating_in' },
      { say: 'which of them are sensory', text: /^2 of the 6 populations terminating in urinary bladder are sensory:\n• kblad 10: .*\n• kblad 11: /, local: true },
      // ... a phenotype that can't go with "sensory" switches the filter, on the 6 (not on the 2 sensory)
      { say: 'only the sympathetic ones', text: /^3 of the 6 populations terminating in urinary bladder are sympathetic(?: \(.*\))?:/, local: true },
    ],
  },
  {
    name: 'bladder → "only the sympathetic ones"',
    turns: [
      { say: 'which neurons innervate the bladder', intent: 'populations_terminating_in' },
      { say: 'only the sympathetic ones', text: /^3 of the 6 populations terminating in urinary bladder are sympathetic(?: \(.*\))?:/, local: true },
    ],
  },
  {
    name: 'T1: filters switch on the base set ("now the parasympathetic ones"), and narrow when they overlap',
    turns: [
      { say: 'Which neurons have their soma in the T1 segment of thoracic spinal cord?', intent: 'populations_soma_in', slots: { loc: 'UBERON:0006457' },
        text: /^Found 5 populations with soma in T1 segment of thoracic spinal cord \(3 for mammals in general, 1 only in human and 1 in several species \(human, dog, pig\)\):\nRecorded for mammals in general:\n/ },
      { say: 'Only the sympathetic ones', text: /^All 5 populations with soma in T1 segment of thoracic spinal cord are sympathetic(?: \(.*\))?:/, local: true },
      // sympathetic and parasympathetic can't co-occur: the filter is replaced, on the 5 found in T1
      { say: 'now the parasympathetic ones',
        text: /^None of the 5 populations with soma in T1 segment of thoracic spinal cord are parasympathetic \(they are 5 sympathetic preganglionic\)\.$/ },
      // back to sympathetic, then narrow: sympathetic and preganglionic overlap
      { say: 'and the sympathetic ones', text: /^All 5 populations with soma in T1 segment of thoracic spinal cord are sympathetic(?: \(.*\))?:/, local: true },
      { say: 'which of them are preganglionic', text: /^All 5 populations with soma in T1 segment of thoracic spinal cord are sympathetic preganglionic(?: \(.*\))?:/, local: true },
    ],
  },
  {
    name: 'bladder: narrow, switch one filter, keep the compatible one, then "instead"',
    turns: [
      { say: 'which neurons innervate the bladder', intent: 'populations_terminating_in' },
      { say: 'only the sympathetic ones', text: /^3 of the 6 populations terminating in urinary bladder are sympathetic(?: \(.*\))?:/, local: true },
      { say: 'which of them are postganglionic', text: /^3 of the 6 populations terminating in urinary bladder are sympathetic postganglionic(?: \(.*\))?:/, local: true },
      // parasympathetic replaces sympathetic; postganglionic stays
      { say: 'now the parasympathetic ones', text: /^1 of the 6 populations terminating in urinary bladder is parasympathetic postganglionic:\n• kblad 1: /, local: true },
      // "instead" replaces all filters
      { say: 'the sensory ones instead', text: /^2 of the 6 populations terminating in urinary bladder are sensory(?: \(.*\))?:/, local: true },
    ],
  },
  {
    name: 'a phenotype with its own question words is a new question, not a filter',
    turns: [
      { say: 'which neurons innervate the bladder', intent: 'populations_terminating_in' },
      { say: 'show all sympathetic neurons', intent: 'populations_by_phenotype', text: /^Found 136 sympathetic populations \(38 recorded in rat, 32 for mammals in general, 48 only in human, .*\):\nRecorded in rat:\n/ },
      { say: 'only the preganglionic ones', text: /^47 of the 136 sympathetic populations are preganglionic(?: \(.*\))?:/, local: true },
    ],
  },
  {
    name: 'kblad 1 → a question that names nothing keeps the population → a question that stands alone does not',
    turns: [
      { say: 'kblad 1', intent: 'describe_population', slots: { pop: K(1) } },
      { say: 'what nerves related', intent: 'nerves_of_population', slots: { pop: K(1) }, text: /^1 nerve for kblad 1:\n• bladder nerve$/ },
      { say: 'how many neurons are on this map', intent: 'count_all' },
      { say: 'list the cell precisions', intent: 'cells_all', local: true },
    ],
  },
  {
    name: 'bladder → "what about in liver" → "do they have related cells" names the whole set',
    turns: [
      { say: 'populations terminating in bladder', intent: 'populations_terminating_in', slots: { loc: BLADDER } },
      { say: 'what about in liver', intent: 'populations_terminating_in', slots: { loc: 'UBERON:0002107' },
        text: /^Found 3 populations terminating in liver \(1 recorded in rat and 2 only in human\):\nRecorded in rat:\n• liver 113/ },
      // all three go into the lookup (and none shares nodes with cell types), so all three are named
      { say: 'then, do they have related cells', intent: 'cells_of_population', slots: { pop: 'liver:113 ; liver:121 ; liver:126' },
        text: /^No cell types share anatomical nodes with liver 113, liver 121 and liver 126\. On this map, 16 populations do:/, local: true },
    ],
  },
  {
    name: 'map selection → "tell me about this" → "does it have cell types?" ranks by what is shared',
    turns: [
      { select: { id: 'pain1:1', type: 'Population' }, say: 'Tell me about this', intent: 'describe_population', slots: { pop: 'pain1:1' },
        text: /^pain1 1 \(neuron type pain1 1, sensory\)/ },
      { say: 'does it have cell types?', intent: 'cells_of_population', slots: { pop: 'pain1:1' },
        text: /^Yes\. 161 cell types share anatomical nodes with pain1 1:\n• 5 share 3 nodes \(dorsal root ganglion, lamina I of gray matter of spinal cord, skin of body\): DRG CGRP-alpha \(Qi2024\), .*\n• 4 share 2 nodes \(dorsal root ganglion, skin of body\): .*\n• 152 share only the dorsal root ganglion\n/ },
      // after a list of cells, "it" is still the population
      { say: 'what cell types does it have', intent: 'cells_of_population', slots: { pop: 'pain1:1' } },
    ],
  },
  {
    name: 'cell types at a place say which part of the cell is there',
    turns: [
      { say: 'which cell types are in the skin', intent: 'cells_at_location', slots: { loc: 'UBERON:0002097' },
        text: /^9 cell types have their sensory terminals in the skin of body:\n• DRG Ab Field\.SA1\.LTMR \(Qi2024\)\n• /, noText: /\(at: / },
      { say: 'which cell types are in the dorsal root ganglion', intent: 'cells_at_location',
        text: /^161 cell types have their soma in the dorsal root ganglion:\n/, noText: /\(at: / },
    ],
  },
  {
    name: 'a correction with nothing to correct is just a question',
    turns: [
      { say: 'actually, which neurons innervate the bladder', intent: 'populations_terminating_in', slots: { loc: BLADDER } },
    ],
  },
];

for (const d of DIALOGUES) {
  test(`conversation: ${d.name}`, async () => {
    const { chat, cq } = await loadChat(d.map ?? 'rat');
    (chat.session.state as any).focus = { slots: {}, resultIds: [] };
    chat.session.state.previous = undefined;
    for (const [i, t] of d.turns.entries()) {
      const where = `turn ${i + 1} "${t.say}"`;
      if (t.select) chat.session.select(t.select.id, t.select.type);
      const before = cq.calls.length;
      const a = await chat.ask(t.say);
      if (t.intent) assert.equal(a.intentId, t.intent, `${where}: intent (answer: ${a.text.split('\n')[0]})`);
      if (t.slots) for (const [k, v] of Object.entries(t.slots)) assert.equal(a.slots?.[k], v, `${where}: slot ${k}`);
      if (t.text) assert.match(a.text, t.text, where);
      if (t.noText) assert.doesNotMatch(a.text, t.noText, where);
      if (t.local) assert.equal(cq.calls.length, before, `${where}: answered without a request`);
    }
  });
}
