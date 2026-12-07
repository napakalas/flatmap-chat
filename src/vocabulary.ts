// Small fixed vocabulary that is not map data: phenotype groups and species.
// Population phenotypes come from competency query 42 (e.g. ilxtr:neuron-phenotype-sym-pre);
// a phenotype concept matches a population when any of its `ids` is among them.

export interface PhenotypeConcept {
  id: string;            // concept key used as the slot value, e.g. 'phen:sympathetic'
  label: string;
  synonyms: string[];
  ids: string[];         // SCKAN phenotype IDs it covers
}

const SYM_PRE = 'ilxtr:neuron-phenotype-sym-pre';
const SYM_POST = 'ilxtr:neuron-phenotype-sym-post';
const PARA_PRE = 'ilxtr:neuron-phenotype-para-pre';
const PARA_POST = 'ilxtr:neuron-phenotype-para-post';

export const PHENOTYPES: PhenotypeConcept[] = [
  { id: 'phen:sym-pre', label: 'sympathetic preganglionic', synonyms: ['preganglionic sympathetic', 'sympathetic pre-ganglionic'], ids: [SYM_PRE] },
  { id: 'phen:sym-post', label: 'sympathetic postganglionic', synonyms: ['postganglionic sympathetic', 'sympathetic post-ganglionic'], ids: [SYM_POST] },
  { id: 'phen:para-pre', label: 'parasympathetic preganglionic', synonyms: ['preganglionic parasympathetic', 'parasympathetic pre-ganglionic'], ids: [PARA_PRE] },
  { id: 'phen:para-post', label: 'parasympathetic postganglionic', synonyms: ['postganglionic parasympathetic', 'parasympathetic post-ganglionic'], ids: [PARA_POST] },
  { id: 'phen:sympathetic', label: 'sympathetic', synonyms: ['symp'], ids: [SYM_PRE, SYM_POST] },
  { id: 'phen:parasympathetic', label: 'parasympathetic', synonyms: ['para'], ids: [PARA_PRE, PARA_POST] },
  { id: 'phen:preganglionic', label: 'preganglionic', synonyms: ['pre-ganglionic'], ids: [SYM_PRE, PARA_PRE] },
  { id: 'phen:postganglionic', label: 'postganglionic', synonyms: ['post-ganglionic', 'pos-ganglionic', 'pos ganglionic'], ids: [SYM_POST, PARA_POST] },
  { id: 'phen:autonomic', label: 'autonomic', synonyms: ['ANS', 'autonomic nervous system', 'visceral motor'], ids: [SYM_PRE, SYM_POST, PARA_PRE, PARA_POST] },
  { id: 'phen:sensory', label: 'sensory', synonyms: ['sensoric', 'afferent', 'primary afferent', 'visceral sensory'], ids: ['ilxtr:SensoryPhenotype'] },
  { id: 'phen:motor', label: 'motor', synonyms: ['motoric', 'somatic motor', 'efferent'], ids: ['ilxtr:MotorPhenotype'] },
  { id: 'phen:enteric', label: 'enteric', synonyms: ['myenteric', 'submucosal', 'intrinsic enteric', 'ENS'], ids: ['ilxtr:EntericPhenotype'] },
  { id: 'phen:intrinsic', label: 'intrinsic', synonyms: ['intracardiac', 'intrinsic cardiac'], ids: ['ilxtr:IntrinsicPhenotype'] },
  { id: 'phen:projection', label: 'projection', synonyms: ['projection neuron'], ids: ['ilxtr:ProjectionPhenotype'] },
];

/** Display label of a SCKAN phenotype ID; the most specific concept wins. */
export function phenotypeLabel(id: string): string {
  const c = PHENOTYPES.find((p) => p.ids.length === 1 && p.ids[0] === id);
  return c?.label ?? id.replace(/^ilxtr:(neuron-phenotype-)?/, '').replace(/Phenotype$/, '').toLowerCase();
}

export function phenotypeConcept(id: string): PhenotypeConcept | undefined {
  return PHENOTYPES.find((p) => p.id === id);
}

export interface SpeciesConcept { id: string; label: string; synonyms: string[] }

export const SPECIES: SpeciesConcept[] = [
  { id: 'NCBITaxon:9606', label: 'human', synonyms: ['Homo sapiens', 'man'] },
  { id: 'NCBITaxon:10116', label: 'rat', synonyms: ['Rattus norvegicus'] },
  { id: 'NCBITaxon:10114', label: 'rat', synonyms: ['Rattus'] },
  { id: 'NCBITaxon:10090', label: 'mouse', synonyms: ['Mus musculus', 'murine'] },
  { id: 'NCBITaxon:9823', label: 'pig', synonyms: ['Sus scrofa', 'swine', 'porcine'] },
  { id: 'NCBITaxon:9685', label: 'cat', synonyms: ['Felis catus', 'feline'] },
  { id: 'NCBITaxon:9615', label: 'dog', synonyms: ['Canis lupus familiaris', 'canine'] },
];

/** Both rat taxa (genus and species) count as the same animal for the chat. */
export function sameSpecies(a?: string, b?: string): boolean {
  if (!a || !b) return false;
  const rat = ['NCBITaxon:10114', 'NCBITaxon:10116'];
  return a === b || (rat.includes(a) && rat.includes(b));
}

export const ROLES: Record<string, string> = {
  'ilxtr:hasSomaLocatedIn': 'soma',
  'ilxtr:hasAxonLocatedIn': 'axon',
  'ilxtr:hasAxonPresynapticElementIn': 'axon terminal',
  'ilxtr:hasAxonSensorySubcellularElementIn': 'sensory terminal',
  'ilxtr:hasAxonLeadingToSensorySubcellularElementIn': 'axon to sensory terminal',
  'ilxtr:hasDendriteLocatedIn': 'dendrite',
  'UBERON:0001021': 'nerve',
};
