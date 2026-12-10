import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toCSV, toJSON, fileName } from '../src/download.ts';
import { loadChat } from '../scripts/load.ts';

test('CSV quotes commas, quotes and line breaks', () => {
  const t = { name: 'x', columns: ['id', 'label'], rows: [['a:1', 'plain'], ['a:2', 'with, comma'], ['a:3', 'say "hi"'], ['a:4', 'two\nlines']] };
  assert.equal(toCSV(t), 'id,label\r\na:1,plain\r\na:2,"with, comma"\r\na:3,"say ""hi"""\r\na:4,"two\nlines"\r\n');
});

test('JSON has the columns described and one object per row', () => {
  const j = JSON.parse(toJSON({ name: 'x', columns: ['population_id', 'label'], rows: [['a:1', 'one']] }, { exported: 't' }));
  assert.deepEqual(j, { exported: 't', columns: [{ name: 'population_id', description: 'neuron population ID (SCKAN)' }, { name: 'label', description: '' }],
                        rows: [{ population_id: 'a:1', label: 'one' }] });
});

test('a downloaded table says what it answers and how it was found', async () => {
  const { chat } = await loadChat('rat');
  const a = await chat.ask('What might be affected by damage to the vagus nerve');
  const j = JSON.parse(toJSON(a.table!, { map: { name: 'Rat' }, exported: 't' }));
  assert.equal(j.question, 'What might be affected by damage to the vagus nerve');
  assert.match(j.answer, /^Damage to the vagus nerve could affect the 37 neuron populations/);
  assert.deepEqual(j.map, { name: 'Rat', uuid: '3c59e06f-5496-5a99-8b5c-fbb4119f0a8d', taxon: 'NCBITaxon:10114', species: 'rat', sckan_release: 'sckan-2026-11-11' });
  assert.deepEqual(j.method, { intent: 'perturbation', queries: ['competency query 29', 'competency query 43'] });
  assert.ok(j.understood_as.some((u: { value: string; id?: string }) => u.value === 'vagus nerve' && u.id === 'UBERON:0001759'));
  assert.equal(j.rows.length, 224);
});

test('file names are plain', () => {
  assert.equal(fileName('Perturbation: vagus nerve (rat)'), 'perturbation-vagus-nerve-rat');
});

test('list answers carry their full result as a table', async () => {
  const { chat } = await loadChat('rat');
  const p = await chat.ask('What might be affected by damage to the vagus nerve');
  assert.equal(p.table?.name, 'perturbation-vagus-nerve');
  assert.deepEqual(p.table?.columns, ['population_id', 'population', 'role', 'structure', 'structure_ids']);
  assert.equal(p.table?.rows.length, 224);
  const s = await chat.ask('show all sympathetic neurons');
  assert.equal(s.table?.rows.length, 136);                     // all of them, though the text shows 12
  assert.deepEqual(s.table?.columns, ['population_id', 'population', 'route', 'phenotypes', 'species']);
  const c = await chat.ask('which cell types are in the dorsal root ganglion');
  assert.equal(c.table?.rows.length, 161);
});

test('a follow-up download says what it followed: earlier questions and the set it was about', async () => {
  const { chat } = await loadChat('rat');
  await chat.ask('which neurons innervate the urinary bladder');
  await chat.ask('only the parasympathetic ones');
  const a = await chat.ask('where are their somas');
  const j = JSON.parse(toJSON(a.table!, {}));
  assert.deepEqual(j.conversation.earlier.map((t: { question: string }) => t.question), ['which neurons innervate the urinary bladder', 'only the parasympathetic ones']);
  assert.equal(j.conversation.earlier[1].answer, '1 of the 6 populations terminating in urinary bladder is parasympathetic');
  assert.deepEqual(j.conversation.refers_to, { set: 'parasympathetic populations terminating in urinary bladder', size: 1, kind: 'neuron populations',
    made_by: ['which neurons innervate the urinary bladder', 'only the parasympathetic ones'], ids: ['ilxtr:neuron-type-keast-1'] });
  await chat.ask('which cell types are in the skin');
  const b = await chat.ask('what do they express?');
  const k = JSON.parse(toJSON(b.table!, {}));
  assert.equal(k.conversation.refers_to.set, 'cell types in the skin of body');
  assert.deepEqual(k.conversation.refers_to.made_by, ['which cell types are in the skin']);
  assert.equal(k.conversation.earlier.length, 4);
});
