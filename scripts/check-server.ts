// Run a scripted conversation against a real flatmap-server for one map.
//   npm run check:server -- <server-url> <map-uuid> [taxon]
import { readFileSync } from 'node:fs';
import { FlatmapChat } from '../src/chat.ts';
import { HttpCompetencyClient } from '../src/executor.ts';
import type { Catalog } from '../src/types.ts';

const [server, uuid, taxon] = process.argv.slice(2);
if (!server || !uuid) { console.error('usage: check:server -- <server-url> <map-uuid> [taxon]'); process.exit(1); }
let t = performance.now();
const chat = await FlatmapChat.create({
  competency: new HttpCompetencyClient(server), mapUuid: uuid, taxon,
  catalog: JSON.parse(readFileSync('catalog/intents.json', 'utf8')) as Catalog,
});
console.log(`map index: ${chat.index.size} terms, lexicon ${chat.lexicon.size} names, in ${(performance.now() - t).toFixed(0)} ms`);
const qs = process.argv.length > 5 ? process.argv.slice(5) : [
  'how many neurons are on this map', 'which neurons innervate the bladder', 'only the parasympathetic ones', 'where are their somas',
  'neurons with soma in the pelvic ganglion', 'what connects the pelvic ganglion to the urinary bladder', 'tell me about keast 1',
  'which nerves does keast 1 travel in', 'what might be affected by damage to the pelvic ganglion', 'which cell types are in the dorsal root ganglion',
  'which cells express Calca', 'what is the evidence for keast 1',
];
for (const q of qs) {
  t = performance.now();
  const a = await chat.ask(q);
  console.log(`\n> ${q}   [${a.intentId ?? '-'}, ${(performance.now() - t).toFixed(0)} ms]\n  ${a.text.split('\n').slice(0, 5).join('\n  ')}`);
}
