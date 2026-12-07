// Every suggested question must be understood by the chat (routes to an intent).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadChat } from '../scripts/load.ts';
import { FlatmapChat } from '../src/chat.ts';
import { starterQuestions, followUps, HELP_TOPICS } from '../src/guidance.ts';
import type { Answer, Catalog } from '../src/types.ts';

const { chat } = await loadChat('pig');
const rat = await loadChat('rat');

/** A chat over the same names whose server returns nothing: shows what each question routes to. */
async function routingChat(source: FlatmapChat) {
  const empty = { run: async () => [] };
  return FlatmapChat.create({ competency: empty, mapUuid: source.index.sourceId, taxon: 'NCBITaxon:9823',
    catalog: source.router.catalog as Catalog, mapIndex: source.index.data });
}

test('starter questions use names on this map and are all understood', async () => {
  const groups = starterQuestions(chat.index);
  const qs = groups.flatMap((g) => g.questions);
  assert.ok(qs.includes('Which neurons innervate the urinary bladder?'));
  assert.ok(qs.includes('Tell me about keast 1'));
  const c = await routingChat(chat);
  for (const q of qs) {
    c.session.state.focus = { slots: {}, resultIds: [] };
    const a = await c.ask(q);
    assert.ok(a.intentId, `not understood: ${q}`);
  }
});

test('help examples are understood', async () => {
  const c = await routingChat(rat.chat);
  for (const h of HELP_TOPICS.filter((h) => h.title !== 'Follow-ups')) {
    c.session.state.focus = { slots: {}, resultIds: [] };
    assert.ok((await c.ask(h.example)).intentId, `not understood: ${h.example}`);
  }
});

test('follow-ups after a list, a population and cells are understood in context', async () => {
  const check = async (c: FlatmapChat, first: Answer) => {
    for (const q of followUps(first, c.index)) {
      c.session.state.focus = { intentId: first.intentId, slots: first.slots ?? {}, resultIds: first.resultIds ?? [], resultType: first.resultType };
      const a = await c.ask(q);
      assert.ok(a.intentId, `follow-up not understood: "${q}" after ${first.intentId}`);
    }
  };
  chat.session.state.focus = { slots: {}, resultIds: [] };
  const list = await chat.ask('which neurons innervate the urinary bladder');
  const fl = followUps(list, chat.index);
  assert.ok(fl.includes('Only the sympathetic ones') || fl.includes('Only the parasympathetic ones'));
  assert.ok(fl.includes('Where are their somas?'));
  await check(await routingChat(chat), list);

  chat.session.state.focus = { slots: {}, resultIds: [] };
  await chat.cellPopulationsReady;
  const one = await chat.ask('tell me about keast 1');
  // no cell types share nodes with keast 1, so no cell question is offered
  assert.deepEqual(followUps(one, chat.index), ['What does keast 1 connect to?', 'Which nerves does keast 1 travel in?']);
  await check(await routingChat(chat), one);

  rat.chat.session.state.focus = { slots: {}, resultIds: [] };
  const cells = await rat.chat.ask('which cell types are in the dorsal root ganglion');
  assert.deepEqual(followUps(cells, rat.chat.index).slice(0, 2), ['What do they express?', 'Where are they located?']);
});
