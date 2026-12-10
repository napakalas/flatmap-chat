// Tests replay recorded flatmap-server responses (test/fixtures/cq-<map>.json).
// Re-record against a server with the pig and rat maps loaded:
//   CQ_SERVER=http://localhost:8765 npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadChat } from '../scripts/load.ts';
import { normalize, Lexicon, synonymPolicy } from '../src/lexicon.ts';
import { competencyRows, Executor } from '../src/executor.ts';
import { FlatmapChat } from '../src/chat.ts';
import type { Catalog } from '../src/types.ts';

const { chat, cq } = await loadChat('pig');
const rat = await loadChat('rat');
const reset = (c: FlatmapChat) => { c.session.state.focus = { slots: {}, resultIds: [] }; };
const KEAST_1 = 'ilxtr:neuron-type-keast-1';

// ---------- map index (query 42) ----------

test('map names come from query 42 with the map UUID as source', () => {
  const q42 = cq.calls.find((c) => c.queryId === '42');
  assert.equal(q42?.params.source_id, 'e23fe22d-e542-535e-8657-0d71fbb6c016');
  assert.equal(chat.index.populations().length, 334);
  assert.equal(chat.index.get('npokb:1066')?.kind, 'cell precision');
  assert.equal(chat.index.get('ILX:0793559')?.kind, 'nerve');
  assert.equal(chat.index.labelOf(KEAST_1), 'kblad 1');                                          // shown as the label says
});

test('names: labels, synonyms (rat, SCKAN 2026-11-11), short names, long labels', () => {
  const pick = (c: FlatmapChat, q: string) => c.lexicon.link(q).mentions[0]?.candidates[0]?.iri;
  assert.equal(pick(chat, 'neurons in the neck of urinary bladder'), 'UBERON:0001258');
  assert.equal(pick(rat.chat, 'what innervates the bladder neck'), 'UBERON:0001258');                // synonym
  assert.equal(pick(chat, 'tell me about keast 1'), KEAST_1);                                        // short name from the ID
  assert.equal(pick(chat, 'tell me about kblad 1'), KEAST_1);                                        // short name from the label
  assert.equal(pick(chat, "tell me about ventrolateral periaqueductal gray to Barrington's nucleus via midbrain via pons"),
               'ilxtr:neuron-type-keast-19');                                                       // long label
  assert.equal(pick(chat, 'neurons in the pelvik ganglion'), 'UBERON:0016508');                      // typo
  assert.equal(pick(chat, 'tell me about gastint 2'), 'gastint:2');
  assert.notEqual(pick(chat, 'tell me about gastint 1'), 'gastint:10');                             // typos never change numbers
  assert.equal(chat.lexicon.link('what nerves is this in').mentions.length, 0);                     // not "nerve IX"
  assert.equal(pick(chat, 'which neurons innervate the bladder'), 'UBERON:0001255');               // SCKAN synonym
});

test('a population that is not on the map: query 41 offers the similar names', async () => {
  reset(rat.chat);
  const a = await rat.chat.ask('what route does gastint 1 take');
  // the number is part of the name searched for, and none of the hits is gastint 1
  assert.ok(rat.cq.calls.some((c) => c.queryId === '41' && (c.params.name as string[])[0] === 'gastint 1'));
  assert.equal(a.text, '"gastint 1" isn\'t on this map. Similar names:');
  assert.equal(a.choices![0].query, 'what route does neuron type gastint 10 take');   // the whole name is replaced
  assert.ok((a.choices ?? []).length > 1);
});

test('the bladder includes its neck and fundus (43, children)', async () => {
  reset(chat);
  const a = await chat.ask('which neurons innervate the bladder');
  assert.equal(a.intentId, 'populations_terminating_in');
  assert.equal(a.slots?.loc, 'UBERON:0001255');
  assert.equal(a.resultIds?.length, 6);
});

// ---------- conversations ----------

test('follow-ups: refine by phenotype, then pronoun in one batched request', async () => {
  reset(chat);
  const a = await chat.ask('which neurons innervate the urinary bladder');
  const b = await chat.ask('only the parasympathetic ones');
  assert.equal(b.slots?.phen, 'phen:parasympathetic');
  assert.deepEqual(b.resultIds, [KEAST_1]);
  const before = cq.calls.length;
  const c = await chat.ask('where are their somas');
  assert.equal(c.intentId, 'soma_of');
  assert.equal(cq.calls.length - before, 1);
  assert.match(c.text, /^kblad 1 soma \(1\):\n• pelvic ganglion$/);
  assert.ok((a.resultIds ?? []).length > 1);
});

test('"what about X" swaps the location of the last question', async () => {
  reset(chat);
  await chat.ask('which neurons have their soma in the pelvic ganglion');
  const b = await chat.ask('what about the celiac ganglion');
  assert.equal(b.intentId, 'populations_soma_in');
  assert.equal(b.slots?.loc, 'UBERON:0002262');
});

test('connections fall back to soma-in-A and terminals-in-B when query 5 finds none', async () => {
  reset(chat);
  const a = await chat.ask('what connects the pelvic ganglion to the urinary bladder');
  assert.equal(a.intentId, 'populations_from_to');
  assert.deepEqual(a.resultIds?.sort(), [KEAST_1, 'ilxtr:neuron-type-keast-2']);
});

test('a slow or failing primary query is replaced by its fallback in time', async () => {
  const data = chat.index.data;
  const catalog = chat.router.catalog as Catalog;
  // query 5 never answers in time; query 43 answers at once
  const slow = { run: async (id: string, p: Record<string, string | string[]>) =>
    id === '5' ? new Promise<never>(() => {}) : cq.run(id, p) };
  const c1 = await FlatmapChat.create({ competency: slow as any, mapUuid: data.sourceId, taxon: 'NCBITaxon:9823', catalog, mapIndex: data, fallbackAfterMs: 50 });
  const t = performance.now();
  const a = await c1.ask('what connects the pelvic ganglion to the urinary bladder');
  assert.ok(performance.now() - t < 2000);
  assert.equal(a.intentId, 'populations_from_to');
  assert.deepEqual(a.resultIds?.sort(), [KEAST_1, 'ilxtr:neuron-type-keast-2']);
  // query 5 fails: the fallback still answers
  const failing = { run: async (id: string, p: Record<string, string | string[]>) => {
    if (id === '5') throw new Error('timeout'); return cq.run(id, p); } };
  const c2 = await FlatmapChat.create({ competency: failing as any, mapUuid: data.sourceId, taxon: 'NCBITaxon:9823', catalog, mapIndex: data });
  assert.equal((await c2.ask('what connects the pelvic ganglion to the urinary bladder')).intentId, 'populations_from_to');
  // query 5 answers in time with rows: its answer is used
  const quick = { run: async (id: string, p: Record<string, string | string[]>) =>
    id === '5' ? [{ path_start_0: KEAST_1, soma: '["UBERON:0016508", []]' }] : cq.run(id, p) };
  const c3 = await FlatmapChat.create({ competency: quick as any, mapUuid: data.sourceId, taxon: 'NCBITaxon:9823', catalog, mapIndex: data });
  const b = await c3.ask('what connects the pelvic ganglion to the urinary bladder');
  assert.equal(b.intentId, 'connections_between');
  assert.deepEqual(b.resultIds, [KEAST_1]);
});

test('describe a population: SCKAN label, phenotype, route sentence, nodes by role (43)', async () => {
  reset(chat);
  const a = await chat.ask('tell me about keast 1');
  assert.match(a.text, /^kblad 1 \(neuron type kblad 1, parasympathetic postganglionic\)/);
  assert.match(a.text, /\n• Soma: pelvic ganglion\n/);
  assert.deepEqual(a.highlight?.populations, [KEAST_1]);
});

test('map selection answers "this"', async () => {
  reset(chat);
  chat.session.select(KEAST_1, 'Population');
  const a = await chat.ask('what nerves is this in');
  assert.equal(a.intentId, 'nerves_of_population');
  assert.match(a.text, /bladder nerve/);
  chat.session.state.mapSelection = [];
});

test('drawn approximately (27): SCKAN node -> drawn as', async () => {
  reset(rat.chat);
  const a = await rat.chat.ask('is gastint 2 drawn exactly');
  assert.match(a.text, /Intermediolateral nucleus of fifth thoracic segment → drawn as T5 segment of thoracic spinal cord/);
});

test('phenotype lists and counts are answered from the map index without a request', async () => {
  const before = cq.calls.length;
  const a = await chat.ask('how many neurons are on this map');
  const b = await chat.ask('show all sympathetic preganglionic neurons');
  assert.equal(cq.calls.length, before);
  assert.match(a.text, /^334 populations on this map:\n• 89 sympathetic postganglionic\n• 61 sensory\n/);
  assert.match(b.text, /^Found 47 sympathetic preganglionic populations/);
});

test('evidence IDs are recognised by pattern (3)', async () => {
  reset(rat.chat);
  const a = await rat.chat.ask('which populations are supported by PMID:2571623');
  assert.equal(a.intentId, 'populations_by_evidence');
  assert.ok(a.resultIds?.includes(KEAST_1));
});

test('another species: open its map; the map\'s own species is ignored', async () => {
  reset(chat);
  const a = await chat.ask('which neurons innervate the urinary bladder in mouse');
  assert.match(a.text, /Open the mouse map/);
  const b = await chat.ask('which neurons innervate the urinary bladder in pig');
  assert.equal(b.intentId, 'populations_terminating_in');
});

// ---------- cell precisions ----------

test('cell precisions: at a location (35), of a population (36), what they express (34)', async () => {
  reset(rat.chat);
  const a = await rat.chat.ask('which cell types are in the dorsal root ganglion');
  assert.equal(a.intentId, 'cells_at_location');
  assert.equal(a.resultType, 'Cell');
  const b = await rat.chat.ask('which cell types make up pain2 6');
  assert.equal(b.intentId, 'cells_of_population');
  assert.match(b.text, /^161 cell types share anatomical nodes with pain2 6:\n• 9 share 2 nodes \(dorsal root ganglion, skin of body\): .*\n• 152 share only the dorsal root ganglion\n/);
  const c = await rat.chat.ask('what do they express');
  assert.equal(c.intentId, 'cell_attributes');
});

test('cell names, gene symbols with several IDs (34), and a cell\'s populations (37)', async () => {
  reset(rat.chat);
  const a = await rat.chat.ask('which cells express Calca');
  assert.equal(a.intentId, 'cells_with_attribute');
  assert.ok((a.slots?.attr ?? '').split(' ; ').length >= 1);
  assert.match(a.text, /^Found \d+ cell precisions with Calca/i);   // label of the first ID (Calca or CALCA)
  const b = await rat.chat.ask('tell me about DRG CGRP-gamma');
  assert.equal(b.intentId, 'describe_cell');
  assert.match(b.text, /npokb:1066/);
  const c = await rat.chat.ask('which neuron populations does DRG CGRP-gamma belong to');
  assert.equal(c.intentId, 'populations_of_cell');
});

// ---------- plumbing ----------

test('server errors and missing server are reported, not thrown', async () => {
  const failing = { run: async () => { throw new Error('boom'); } };
  const c = await FlatmapChat.create({ competency: failing as any, mapUuid: 'x', catalog: chat.router.catalog as Catalog, mapIndex: chat.index.data });
  const a = await c.ask('tell me about keast 1');
  assert.match(a.text, /map server: boom/);
});

test('fixed "$taxon" parameter needs the map species', async () => {
  const ex = new Executor({ run: async () => [] }, { sourceId: 'x' });
  const it = chat.router.intent('evidence_for')!;
  await assert.rejects(ex.run(it, { pop: KEAST_1 }), /species/);
});

test('competency response parsing', () => {
  const rows = competencyRows({ query_id: '33', results: { keys: ['cell_id', 'taxon_id'], values: [['npokb:1', ['NCBITaxon:10090', 'NCBITaxon:9606']]] } });
  assert.equal(rows[0].taxon_id, 'NCBITaxon:10090 ; NCBITaxon:9606');
  assert.throws(() => competencyRows({ error: 'bad parameter' }), /bad parameter/);
});

test('normalisation and synonym policy', () => {
  assert.deepEqual(normalize('Post-ganglionic neurons of the bladder'), ['postganglionic', 'neuron', 'bladder']);
  assert.equal(synonymPolicy('m', false), null);
  // abbreviations of 3+ characters match in any case ("drg"), unless the lowercase form is an
  // everyday word ("son"); 2-letter forms keep their case
  assert.deepEqual(synonymPolicy('DRG', false), { caseSensitive: false });
  assert.deepEqual(synonymPolicy('RVLM', false), { caseSensitive: false });
  assert.deepEqual(synonymPolicy('10n', false), { caseSensitive: false });
  assert.deepEqual(synonymPolicy('SON', false), { caseSensitive: true });
  assert.deepEqual(synonymPolicy('DiE', false), { caseSensitive: true });
  assert.deepEqual(synonymPolicy('PALS', false), { caseSensitive: true });
  assert.deepEqual(synonymPolicy('LH', false), { caseSensitive: true });
  assert.deepEqual(synonymPolicy('Pa', false), { caseSensitive: true });
  assert.deepEqual(synonymPolicy('T5', false), { caseSensitive: false });
  assert.deepEqual(synonymPolicy('Atf3', false, 'Attribute'), { caseSensitive: false });
  const lx = new Lexicon([{ iri: 'x:son', type: 'Location', label: 'supraoptic nucleus', name: 'SON', isPreferred: false, onMap: true }]);
  assert.equal(lx.link('my son asked').mentions.length, 0);
  assert.equal(lx.link('cells in the SON').mentions.length, 1);
});

test('session round-trips through JSON', () => {
  const s = JSON.parse(JSON.stringify(chat.session.toJSON()));
  assert.equal(s.mapIri, 'e23fe22d-e542-535e-8657-0d71fbb6c016');
  assert.ok(s.turns.length > 0);
});
