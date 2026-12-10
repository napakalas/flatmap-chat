import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadChat, MAPS } from '../scripts/load.ts';
import { FlatmapChat } from '../src/chat.ts';
import { editDistance } from '../src/lexicon.ts';
import type { Catalog, Row } from '../src/types.ts';
import { ReplayCompetency } from '../scripts/replay.ts';

const fresh = (chat: FlatmapChat) => { (chat.session.state as any).focus = { slots: {} }; };
const readAs = (a: { interpretation?: { label: string; value: string }[] }) => (a.interpretation ?? []).filter((i) => i.label === 'Read as').map((i) => i.value);

test('typos in question words are corrected before routing', async () => {
  const { chat, cq } = await loadChat('rat');
  const cases: [string, string, string][] = [
    ['wich neurons inervate the bladder', 'populations_terminating_in', 'wich → which + inervate → innervate'],
    ['which neurons terminat in the bladder', 'populations_terminating_in', 'terminat → terminate'],
    ['which cels exprss Calca', 'cells_with_attribute', 'exprss → express'],
    ['what conects the pelvic ganglion to the urinary bladder', 'populations_from_to', 'conects → connect'],
    ['how many neurns are on this map', 'count_all', 'neurns → neuron'],
  ];
  for (const [q, intent, fix] of cases) {
    fresh(chat);
    const before = cq.calls.filter((c) => c.queryId === '41').length;
    const a = await chat.ask(q);
    assert.equal(a.intentId, intent, q);
    assert.deepEqual(readAs(a), fix.split(' + '), q);
    assert.equal(cq.calls.filter((c) => c.queryId === '41').length, before, `${q}: no name search for a misspelled question word`);
  }
  // 4-letter words only become function words: "nodes" is not read as "notes"
  fresh(chat);
  assert.deepEqual(readAs(await chat.ask('show node of keast 1')), []);
  // correctly spelled questions and names are left alone
  fresh(chat);
  assert.deepEqual(readAs(await chat.ask('which neurons innervate the urinary bladder')), []);
  assert.equal(editDistance('populatio', 'population'), 1);
  assert.equal(editDistance('inervate', 'innervate'), 1);
  assert.equal(editDistance('exrpess', 'express'), 1);     // a swap counts once
});

test('"neuron populatio": nothing named, so the map is summarised', async () => {
  const { chat } = await loadChat('rat');
  const a = await chat.ask('neuron populatio');
  assert.equal(a.intentId, 'count_all');
  assert.match(a.text, /^334 populations on this map/);
  assert.deepEqual(readAs(a), ['populatio → population']);
  assert.ok(a.choices?.length);
});

test('a name on its own gets an overview with the specific questions as choices', async () => {
  const { chat, cq } = await loadChat('rat');
  for (const q of ['bladder', 'urinary bladder', 'the bladder?']) {
    fresh(chat);
    const a = await chat.ask(q);
    assert.equal(a.intentId, 'populations_involving', q);       // query 29, not nerves (query 10)
    assert.match(a.text, /^Found 6 populations involving urinary bladder/);
    const labels = a.choices!.map((c) => c.label);
    assert.deepEqual(labels.slice(0, 3), ['Which neurons innervate the urinary bladder?', 'Which neurons have their soma in the urinary bladder?', 'Which nerves project to the urinary bladder?']);
  }
  assert.ok(!cq.calls.some((c) => c.queryId === '10'), 'the slow nerve query is not run for a bare name');
  // every offered choice is a question the chat routes as intended
  fresh(chat);
  assert.equal((await chat.ask('Which neurons have their soma in the urinary bladder?')).intentId, 'populations_soma_in');
  fresh(chat);
  assert.equal((await chat.ask('Which nerves project to the urinary bladder?')).intentId, 'nerves_to_location');
  // other kinds of names
  fresh(chat);
  const k = await chat.ask('keast 1');
  assert.equal(k.intentId, 'describe_population');
  assert.ok(k.choices!.some((c) => c.label === 'What does kblad 1 innervate?'));
  fresh(chat);
  assert.equal((await chat.ask('Calca')).intentId, 'cells_with_attribute');
  fresh(chat);
  assert.equal((await chat.ask('sympathetic')).intentId, 'populations_by_phenotype');
  // a name after a question is still a follow-up, not an overview
  fresh(chat);
  await chat.ask('which neurons innervate the urinary bladder');
  assert.equal((await chat.ask('what about the neck of urinary bladder')).intentId, 'populations_terminating_in');
});

test('a query that takes too long is abandoned with a message and faster choices', async () => {
  const replay = new ReplayCompetency('test/fixtures/cq-rat.json');
  let aborted = false;
  const slow = {
    calls: [] as string[],
    run(id: string, params: Record<string, string | string[]>, signal?: AbortSignal): Promise<Row[]> {
      if (id !== '10') return replay.run(id, params);
      return new Promise((resolve) => {                      // query 10 never answers in time
        const t = setTimeout(() => resolve([]), 5000);
        signal?.addEventListener('abort', () => { aborted = true; clearTimeout(t); });
      });
    },
  };
  const chat = await FlatmapChat.create({
    competency: slow, mapUuid: MAPS.rat.uuid, taxon: MAPS.rat.taxon, queryTimeoutMs: 50,
    catalog: JSON.parse(readFileSync('catalog/intents.json', 'utf8')) as Catalog,
  });
  const t0 = Date.now();
  const a = await chat.ask('which nerves project to the urinary bladder');
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(a.intentId, 'nerves_to_location');
  assert.match(a.text, /didn't answer within/);
  assert.equal(a.choices![0].label, 'Which neurons are related to the urinary bladder?');
  assert.ok(aborted, 'the request is aborted');
  // other queries are unaffected
  assert.match((await chat.ask('which neurons are related to the urinary bladder')).text, /^Found 6 populations/);
});

test('cue words inside a name do not count ("bladder nerve" is not a question about nerves)', async () => {
  const { chat } = await loadChat('rat');
  const c = chat as any;
  const top = async (q: string) => (await c.router.route(c.lexicon.link(q))).candidates[0].intent.id;
  assert.equal(await top('Which neurons are related to the white communicating ramus of first thoracic spinal nerve?'), 'populations_involving');
  assert.equal(await top('Which neurons are related to the bladder nerve?'), 'populations_involving');
  assert.equal(await top('which neurons pass through the pelvic splanchnic nerve'), 'populations_via');
  assert.equal(await top('Which nerves project to the urinary bladder?'), 'nerves_to_location');
});

test('names in any case: genes and 3+ character abbreviations', async () => {
  const { chat } = await loadChat('rat');
  const c = chat as any;
  const first = (q: string) => c.lexicon.link(q).mentions[0]?.candidates[0].iri;
  for (const q of ['calca', 'Calca', 'CALCA']) assert.equal(first(`which cells express ${q}`), 'NCBIGene:796', q);
  for (const q of ['drg', 'Drg', 'DRG']) assert.equal(first(`cell types in the ${q}`), 'UBERON:0000044', q);
  assert.equal(first('which neurons have soma in SON'), 'ILX:0793822');
  assert.equal(first('which neurons have soma in son'), undefined);       // "son" is an everyday word
});

test('where cell types are recorded is read from the server and used in answers and suggestions', async () => {
  const { chat, cq } = await loadChat('rat');
  await chat.cellSitesReady;
  assert.equal(chat.index.describeCellSites(),
    'dorsal root ganglion (161, soma), trigeminal ganglion (62, soma), skin of body (9, sensory terminal), lamina I of gray matter of spinal cord (5, axon terminal)');

  // starter questions name the ganglia where cell types have their soma, and are understood
  const { starterQuestions } = await import('../src/guidance.ts');
  const cellQs = starterQuestions(chat.index).find((g) => g.title.startsWith('Cell types'))!.questions;
  assert.deepEqual(cellQs, ['Which cell types are available?', 'Which cell types are in the dorsal root ganglion?', 'Which cell types are in the trigeminal ganglion?']);
  for (const q of cellQs.slice(1)) {
    const c = chat as any;
    assert.equal((await c.router.route(c.lexicon.link(q))).candidates[0].intent.id, 'cells_at_location', q);
  }

  // a place without cell types: explained without a server request, with the places that have them
  fresh(chat);
  const before = cq.calls.length;
  const a = await chat.ask('which cell types are in the urinary bladder');
  assert.equal(cq.calls.length, before);
  assert.match(a.text, /^No cell types are recorded at the urinary bladder\. On this map, cell types are recorded at: dorsal root ganglion \(161, soma\)/);
  assert.deepEqual(a.choices!.map((c) => c.label), ['Which cell types are in the dorsal root ganglion?', 'Which cell types are in the trigeminal ganglion?']);

  // the overview of a place offers the cell question only where there are cell types
  fresh(chat);
  assert.ok(!(await chat.ask('bladder')).choices!.some((c) => /cell types/.test(c.label)));
  const ov = (chat as any).overviewChoices({ loc: 'UBERON:0000044' }, 'populations_involving');
  assert.ok(ov.some((c: { label: string }) => c.label === 'Which cell types are in the dorsal root ganglion?'));

  // the map-wide summary says where they are
  fresh(chat);
  assert.match((await chat.ask('list the cell precisions')).text, /They are recorded at: dorsal root ganglion \(161, soma\), trigeminal ganglion \(62, soma\)/);
});

test('cell type examples and suggestions use populations that really share nodes with cell types', async () => {
  const { chat, cq } = await loadChat('rat');
  await chat.cellPopulationsReady;
  assert.equal(chat.index.cellPopulations().length, 16);
  assert.equal(chat.index.hasCellsInPopulation('pain2:6'), true);
  assert.equal(chat.index.hasCellsInPopulation('ilxtr:neuron-type-keast-1'), false);
  const { followUps } = await import('../src/guidance.ts');

  // "which cell types are available?": examples are follow-up buttons, and each one has answers
  fresh(chat);
  const all = await chat.ask('Which cell types are available?');
  assert.doesNotMatch(all.text, /keast 1|kblad 1/);
  const ex = followUps(all, chat.index);
  assert.deepEqual(ex, ['Which cell types are in the dorsal root ganglion?', 'Which cell types make up pain1 1?', 'Which cells express CALCA?']);
  const c = chat as any;
  for (const [q, intent] of [[ex[0], 'cells_at_location'], [ex[1], 'cells_of_population'], [ex[2], 'cells_with_attribute']]) {
    assert.equal((await c.router.route(c.lexicon.link(q))).candidates[0].intent.id, intent, q);
  }

  // a population without cell types: explained without a server request, offering ones with cell types
  fresh(chat);
  const before = cq.calls.length;
  const k = await chat.ask('which cell types make up keast 1?');
  assert.equal(cq.calls.length, before);
  assert.match(k.text, /^No cell types share anatomical nodes with kblad 1\. On this map, 16 populations do: pain1 1, .* and 8 more\.$/);
  assert.deepEqual(k.choices!.map((x) => x.label), ['Which cell types make up pain1 1?', 'Which cell types make up pain1 2?']);

  // keast 1's suggestions don't offer the cell question; pain2 6's do
  fresh(chat);
  const d = await chat.ask('tell me about keast 1');
  assert.ok(!followUps(d, chat.index).some((q) => /cell types/.test(q)));
  fresh(chat);
  assert.ok(!(await chat.ask('keast 1')).choices!.some((x) => /cell types/.test(x.label)));
  assert.ok(c.overviewChoices({ pop: 'pain2:6' }).some((x: { label: string }) => x.label === 'Which cell types make up pain2 6?'));
});

test('term IDs: on the map they are names in any spelling; off the map they are explained', async () => {
  const { chat } = await loadChat('rat');
  const c = chat as any;
  const linked = (q: string) => c.lexicon.link(q).mentions.map((m: any) => m.candidates[0].iri);
  for (const q of ['UBERON:0001759', 'uberon:0001759', 'UBERON_0001759', 'http://purl.obolibrary.org/obo/UBERON_0001759'])
    assert.deepEqual(linked(`which neurons pass through ${q}`), ['UBERON:0001759'], q);
  assert.deepEqual(linked('which neurons pass through http://uri.interlex.org/base/ilx_0793559'), ['ILX:0793559']);
  assert.deepEqual(linked('which neurons pass through the vagus X'), ['UBERON:0001759']);
  fresh(chat);
  assert.equal((await chat.ask('which neurons pass through UBERON:0001759')).intentId, 'populations_via');

  // not on the map: named from SCKAN (query 39), with a search by its name
  fresh(chat);
  const off = await chat.ask('which neurons innervate UBERON:0005441');
  assert.equal(off.text, 'UBERON:0005441 (external intercostal muscle) is in SCKAN but not on this map.');
  assert.deepEqual(off.choices, [{ label: 'Search this map for "external intercostal muscle"', query: 'external intercostal muscle' }]);
  fresh(chat);
  assert.equal((await chat.ask('which neurons innervate UBERON:9999999')).text,
    'UBERON:9999999 is not on this map, and no neuron population in its SCKAN release (sckan-2026-11-11) refers to it.');
  // not IDs
  assert.deepEqual(c.unknownTermIds('neurons from L6_S1 to the bladder'), []);
  assert.deepEqual(c.unknownTermIds('which populations cite PMID:12345678'), []);
});

test('a renamed population ("neuron type kblad 1") is found by its label name, and follow-ups keep it', async () => {
  const { chat, cq } = await loadChat('rat');
  fresh(chat);
  const before = cq.calls.filter((c) => c.queryId === '41').length;
  const a = await chat.ask('kblad 1');
  assert.equal(cq.calls.filter((c) => c.queryId === '41').length, before, 'no name search: "kblad 1" is a known name');
  assert.equal(a.intentId, 'describe_population');
  assert.deepEqual(a.slots, { pop: 'ilxtr:neuron-type-keast-1' });
  assert.match(a.text, /^kblad 1 \(neuron type kblad 1/);
  // a question that names nothing continues with the same population
  const b = await chat.ask('what nerves related');
  assert.equal(b.intentId, 'nerves_of_population');
  assert.deepEqual(b.slots, { pop: 'ilxtr:neuron-type-keast-1' });
  assert.equal(b.text, '1 nerve for kblad 1:\n• bladder nerve');
  // ... but a question that stands on its own doesn't take the context
  assert.equal((await chat.ask('how many neurons are on this map')).intentId, 'count_all');
});
