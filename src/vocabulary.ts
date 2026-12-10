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
  { id: 'NCBITaxon:9544', label: 'macaque', synonyms: ['Macaca mulatta', 'rhesus macaque', 'rhesus monkey'] },
  { id: 'NCBITaxon:10141', label: 'guinea pig', synonyms: ['Cavia porcellus'] },
];

/** Taxa the chat treats as one animal: a map may name the genus (Rattus) while SCKAN records the
 *  species (Rattus norvegicus), so a direct comparison of IDs would match nothing. */
const SAME_ANIMAL: string[][] = [
  ['NCBITaxon:10114', 'NCBITaxon:10116'],                     // Rattus, Rattus norvegicus
  ['NCBITaxon:10088', 'NCBITaxon:10090'],                     // Mus, Mus musculus
  ['NCBITaxon:9823', 'NCBITaxon:9825'],                       // Sus scrofa, domestic pig
  ['NCBITaxon:9615', 'NCBITaxon:9612'],                       // dog, Canis lupus
];
export function sameSpecies(a?: string, b?: string): boolean {
  if (!a || !b) return false;
  return a === b || SAME_ANIMAL.some((g) => g.includes(a) && g.includes(b));
}

/** Taxa above species that SCKAN records knowledge for: it holds for every map's animal (all mammals). */
const GENERAL_TAXA: Record<string, string> = {
  'NCBITaxon:40674': 'mammals',
  'NCBITaxon:9347': 'placental mammals',
  'NCBITaxon:7742': 'vertebrates',
};
export function isGeneralTaxon(id: string): boolean { return id in GENERAL_TAXA; }

/** Does knowledge recorded for `taxon` hold for the map's animal (the same animal, or all mammals)? */
export function appliesTo(taxon: string, mapTaxon: string): boolean {
  return sameSpecies(taxon, mapTaxon) || isGeneralTaxon(taxon);
}

/** Everyday name of a taxon ("NCBITaxon:10116" -> "rat", "NCBITaxon:40674" -> "mammals"). */
export function speciesLabel(id: string): string {
  return GENERAL_TAXA[id] ?? SPECIES.find((s) => sameSpecies(s.id, id))?.label ?? id.replace(/^NCBITaxon:/, 'taxon ');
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
