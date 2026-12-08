# flatmap-chat

In-browser chat over the open flatmap. Rules-first name linking and intent routing over
flatmap-server competency queries (source_id = the map's UUID). No language model is needed.
See ARCHITECTURE.md.

## Use in flatmapvuer

```js
// main.js
import { FlatmapChatPlugin } from 'flatmap-chat';
import 'flatmap-chat/dist/style.css';
app.use(FlatmapChatPlugin);
```

```vue
<FlatmapChat ref="chatRef" :flatmapAPI="flatmapAPI" />
<!-- in the host's handlers -->
FlatmapReady(component)      { this.$refs.chatRef.registerMap(component) }        // each map; last one is active
onFlatmapChanged(species)    { this.$refs.chatRef.setActiveMap(flatmapVuerOf(species)) }
FlatmapSelected(resource)    { this.$refs.chatRef.onResourceSelected(resource) }  // "tell me about this"
```

The panel shows example questions built from the map's own names, a "?" help list,
follow-up suggestions after each answer, and buttons when a name is ambiguous. Answers
select and zoom to their populations and structures with `mapImp.zoomToFeatures()`.
Props: `flatmapAPI` (required), `fallbackAfterMs` (default 3000), `queryTimeoutMs` (default 8000).

## Layout

```
src/vue/FlatmapChat.vue         the panel (built to dist/flatmap-chat.js + dist/style.css)
catalog/intents.json            intents: slots, cues, examples, competency query (or local / intersect)
src/mapindex.ts                 map names and facts from competency query 42
src/guidance.ts                 starter questions, follow-ups, help topics
src/vocabulary.ts               phenotype concepts, species, node roles
src/lexicon.ts  src/router.ts   name linking, intent routing
src/executor.ts src/answers.ts  competency client, template answers
src/chat.ts     src/session.ts  orchestration, follow-ups, map selection
src/llm/adapter.ts              interface for an optional language model (none is wired in yet)
harness/                        the panel with stand-in maps, without flatmapvuer
test/fixtures/cq-{pig,rat}.json recorded competency responses (tests run offline)
```

```
npm install
npm run build                              # dist/ for flatmapvuer
npm test                                   # replays recorded responses
npm run eval [-- rat]
npm run harness                            # http://localhost:5199/?server=http://localhost:8000&uuid=<map>&taxon=<taxon>
CQ_SERVER=http://localhost:8000 npm test   # re-record against a server with the pig and rat maps
npm run check:server -- http://localhost:8000 <map-uuid> [taxon] ["question" ...]
```

Needs flatmap-server with competency queries 41–43 (name search, all names, nodes by role).
