import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadChat } from '../scripts/load.ts';

// Questions about cell precisions (SCKAN NeuronPrecision) in the words people use.
test('neuron precision wording, map-wide cell types, cell IDs and phenotype counts', async () => {
  const { chat } = await loadChat('rat');
  const route = async (q: string) => { const a = await chat.ask(q); return [a.intentId, a.slots ?? {}, a.text] as const; };

  assert.deepEqual((await route('which neuron precisions are in the dorsal root ganglion')).slice(0, 2), ['cells_at_location', { loc: 'UBERON:0000044' }]);
  assert.deepEqual((await route('neuron precision in DRG')).slice(0, 2), ['cells_at_location', { loc: 'UBERON:0000044' }]);
  assert.deepEqual((await route('what are the neuron precisions of pain2 6')).slice(0, 2), ['cells_of_population', { pop: 'pain2:6' }]);
  assert.deepEqual((await route('what are the molecular markers of pain2 6')).slice(0, 2), ['cells_of_population', { pop: 'pain2:6' }]);

  for (const q of ['list the cell precisions', 'how many cell types are there', 'which cell types are available']) {
    const [intent, , text] = await route(q);
    assert.equal(intent, 'cells_all', q);
    assert.match(text, /^161 cell precisions .* from 6 studies: Bhuiyan2024 \(72\)/);
  }
  assert.deepEqual((await route('what is npokb 1066')).slice(0, 2), ['describe_cell', { cell: 'npokb:1066' }]);

  const [i1, , t1] = await route('how many sensory neurons are there');
  assert.equal(i1, 'count_all');
  assert.match(t1, /^61 sensory populations on this map/);
  assert.equal((await route('how many neurons are on this map'))[0], 'count_all');
});
