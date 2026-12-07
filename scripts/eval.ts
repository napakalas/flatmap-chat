// Routing accuracy on eval/questions.jsonl (intent + slots), single-turn, rules only.
//   npm run eval [-- rat]        (replays recorded competency responses; CQ_SERVER=... to record)
import { readFileSync } from 'node:fs';
import { loadChat } from './load.ts';

const map = (process.argv[2] ?? 'pig') as 'pig' | 'rat';
const { chat } = await loadChat(map);
const fallbackOf = new Map(chat.router.catalog.intents.filter((i) => i.fallback).map((i) => [i.fallback!, i.id]));
const items = readFileSync('eval/questions.jsonl', 'utf8').trim().split('\n').map((l) => JSON.parse(l));
let intentOk = 0, allOk = 0;
const fails: string[] = [];
for (const it of items) {
  chat.session.state.focus = { slots: {}, resultIds: [] }; // single-turn
  const a = await chat.ask(it.q);
  const exp = it.slots as Record<string, string>;
  const iOk = a.intentId === it.intent || fallbackOf.get(a.intentId ?? '') === it.intent;   // a fallback answers the same question
  const sOk = iOk && Object.entries(exp).every(([k, v]) => a.slots?.[k]?.split(' ; ').includes(v)) && Object.keys(a.slots ?? {}).every((k) => k in exp);
  intentOk += +iOk; allOk += +sOk;
  if (!sOk) fails.push(`  ✗ "${it.q}"\n      expected ${it.intent} ${JSON.stringify(exp)}\n      got      ${a.intentId} ${JSON.stringify(a.slots ?? {})}  ${a.text.split('\n')[0].slice(0, 80)}`);
}
console.log(`${map}: intent ${intentOk}/${items.length} (${(100 * intentOk / items.length).toFixed(0)}%), intent+slots ${allOk}/${items.length} (${(100 * allOk / items.length).toFixed(0)}%)`);
if (fails.length) console.log('failures:\n' + fails.join('\n'));
