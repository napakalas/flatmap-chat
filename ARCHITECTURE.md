# flatmap-chat: architecture

Status: draft 15 (2026-12-10). Describes the code as it is in this repository, then what is planned.

## 1. Goal

A chat panel in flatmapvuer that answers questions about the **open map**, in the browser:

- No server-side LLM, and no language model needed at all. Names, intents and queries are chosen by rules.
- Every fact comes from flatmap-server competency queries, with `source_id` = the open map's UUID, so answers follow the map's own SCKAN release and species.
- Answers are short template sentences plus highlights on the map, follow-up buttons and an "understood as" trace of what was matched.

The map side is unchanged: flatmap-maker builds maps as usual, and flatmap-server imports each map's knowledge into its competency database. The chat reads nothing from the map files themselves.

## 2. Components

```
flatmap-maker ──(map + knowledge, as today)──► flatmap-server: competency DB (pgsql, map-knowledge)
                                                  queries 1–43, POST /competency/query/
                                                          ▲
flatmapvuer (browser)                                     │ one request per question (or none)
┌──────────────────────────────────────────────────────┐  │
│ FlatmapChat.vue  panel: messages, buttons, highlight  │  │
│   └─ FlatmapChat (chat.ts)                            │  │
│        frame.ts     question form, kinds, grammar     │  │
│        lexicon.ts   names → IDs (+ typo matching)     │  │
│        planner.ts   schema graph for multi-step asks  │  │
│        router.ts    question → intent + slots         │  │
│        session.ts   follow-ups, map selection         │  │
│        executor.ts  intent → competency query(ies) ───┼──┘
│        answers.ts   rows → template answer            │
│        guidance.ts  starter, help, follow-up buttons  │
│        mapindex.ts  the map's names, cell sites       │
└──────────────────────────────────────────────────────┘
```

| File | Role |
|---|---|
| `catalog/intents.json` | 37 intents: cue words, examples, slots, executor, answer template |
| `src/vocabulary.ts` | fixed vocabulary: phenotype concepts → SCKAN phenotype IDs, species, node roles |
| `src/mapindex.ts` | the map's names (query 42), where cell types are (query 35), which populations share nodes with them (query 36) |
| `src/frame.ts` | what a question asks, from its wording: form (list, where, how many, yes/no, how), negation, kinds named in order and which are constraints, and which words are grammar (part-of-speech tags from `compromise`) |
| `src/planner.ts` | the schema graph: which kinds of thing the knowledge connects and the query behind each connection; shortest paths for questions no single query answers |
| `src/lexicon.ts` | name linking: longest match, synonym policy, typo matching, edit distance |
| `src/router.ts` | rule-based intent scoring and slot filling |
| `src/session.ts` | focus (last intent, slots, the current set), map selection, set references, corrections |
| `src/executor.ts` | competency client; executors `competency`, `intersect`, `local`, `script` |
| `src/answers.ts` | answer templates per answer kind, highlights, result tables for download |
| `src/download.ts` | result tables as CSV (RFC 4180) or JSON |
| `src/chat.ts` | orchestration: typo correction, unknown names, overviews, fallbacks, time limits |
| `src/guidance.ts` | starter questions, help topics, follow-up suggestions |
| `src/vue/` | the Vue panel and plugin used by flatmapvuer |
| `src/llm/adapter.ts` | interface for an optional language model; none is wired in (section 8) |

## 3. Data flow

```
open map ──► query 42: all names of the map (~0.15 s, cached per map in sessionStorage)
          ─► background: query 35 (where cell types are, ~1 s), then query 36
             (populations sharing nodes with cell types, ~2.4 s); both cached

question ─► frame: form, kinds named, grammar words (compromise)
         ─► correct typos in question words
         ─► link names (lexicon); unknown nouns and adjectives → query 41 (search by name)
         ─► multi-step questions → planner (schema graph)
         ─► follow-up rules (session) or map selection ("this")
         ─► route to an intent (rules), fill its slots
         ─► executor: 0, 1 or a few competency queries (time limit 8 s)
         ─► template answer + follow-up buttons + highlight {populations, terms} ─► viewer
```

Most questions cost one competency request. Phenotype lists, counts and the cell-type summary cost none, and neither do questions the cached cell data can already answer, such as "which cell types are in the bladder?" (none recorded).

## 4. Competency queries

The chat uses queries 3, 4, 5, 10, 11, 16, 20, 22, 23, 25–29 and 33–38 of the existing set, plus three new ones and some changes, all on flatmap-server branch `issue-#78`:

| Change | Purpose |
|---|---|
| **query 41** | Search by name: terms whose label, long label or synonym contains the text (`match: contains`, case-insensitive). Used for words the map index doesn't know. |
| **query 42** | All names of a source: for a map, its terms plus the cell precisions of its SCKAN release and their attributes, with synonyms, phenotypes and, for populations and cell precisions, the species they are recorded for (`taxon_id`, from `path_taxons`). The chat's name index. |
| **query 43** | Nodes of populations by role, or populations with a role at a location (soma, axon, terminal, sensory terminal, dendrite), including the location's children. |
| **queries 9, 10** | A location now also matches its children, so "urinary bladder" finds the nerves reaching its neck and fundus. |
| `match: contains` | New parameter option in `definition.py`, documented in `docs/Competency.rst`. |
| `competency/flatmap.py` | Map import fix: descendants are computed once all features are known (before, they depended on feature order and the bladder missed its neck and fundus). Maps must be re-imported. |

## 5. Understanding a question (no model)

- **Names.** The lexicon comes from query 42: labels, SCKAN synonyms, short population names from the ID ("keast 1") and from the label ("kblad 1"; labels can be renamed while IDs stay), term IDs in any spelling (`UBERON:0001759`, `uberon_0001759`, the IRI), long labels (a pasted route sentence finds its population), cell and attribute labels, and cell IDs ("npokb 1066").
- **Synonym policy.**
  - 1-character and lowercase 2-character synonyms are dropped.
  - Abbreviations of 3+ characters match in any case ("drg", "DRG"), unless the lowercase form is an everyday word ("SON", "DiE", "PALS", "iNS" keep their capitals).
  - 2-letter forms keep their case ("Pa", "LH").
  - Gene names match in any case ("calca", "CALCA").
- **Typos.**
  - Names have their own typo matching, which never changes numbers ("gastint 1" ≠ "gastint 10").
  - Other words of 4+ letters that are not question words, words of a map name or session words are corrected to the closest question word (edit distance 1, or 2 from 8 letters; same first letter; left alone if two words are equally close). 4-letter words only become function words ("wich" → which).
  - The answer shows what was read ("inervate → innervate").
- **Grammar is never a name.** Words tagged as prepositions, determiners, conjunctions, pronouns, question words, copulas, auxiliaries or negation by `compromise` (`compromise/two`, a rule-based tagger, ~270 KB, no download) never go to the name search, and nor do verbs and adverbs unless a name on the map uses the word. Before, "within these populations, get all cell types" searched the map for "within".
- **Unknown words → query 41.** Best hit: an exact name; otherwise the shortest label with the words as its head noun ("bladder" → urinary bladder). Still ambiguous → buttons to choose.
- **Routing.** Each intent scores by its cue words, counted only outside recognised names ("nerve" in "bladder nerve" is part of the name), and by whether its slots can be filled.
- **A name on its own** ("bladder", "keast 1", "Calca", "sympathetic") ties every intent, so the chat gives an overview for that kind of name instead of guessing, with the specific questions as buttons. "neurons" alone summarises the map.
- **Word forms** of the phenotype vocabulary are generated, not listed: plural, without "-ic" when that leaves a long word ("preganglion"), and the adverb ("sympathetically").
- **IDs not on the map** are named with query 39: "UBERON:0005441 (external intercostal muscle) is in SCKAN but not on this map".
- **Species.** The map's own species in a question is ignored. Another species opens a species comparison (query 16) if the question asks for differences; otherwise the chat suggests that species' map.
- **The question's frame** (`frame.ts`), read from wording alone:
  - **form:** list, where, how many, yes/no ("do / does / is / are / has / can …" first), how, describe. A yes/no answer starts with "Yes." or "No.", then the evidence; "how does keast 1 reach the bladder?" answers with the route.
  - **kinds named, in order:** population, cell type, nerve, soma, gene expression; a kind after "with", "having", "that express", … is a constraint ("motoric populations *with gene expression*"), the first other one is the target.
  - **negation**, kept for later use.
  - The form is shown as an "Asks" tag.
- **The schema graph** (`planner.ts`) lists which kinds connect and through which query: populations ↔ cell types (36/37), cell types → gene expression (34), populations → soma, places, nerves (43), cell types → places (35). When a question's subject and target aren't directly connected, the chat follows the shortest path and says so. First use: **gene expression of populations**. Populations carry no gene expression; cell types do. So "do they have gene expression?" goes populations → cell types sharing nodes (from the map index) → their genes (query 34 once for the whole map, cached), and answers per population with the genes found, or "No. None of the 12 motor populations …, they share no nodes with any cell type (cell types are recorded at dorsal root ganglion and trigeminal ganglion …)". It handles particular genes ("how many of them express Calca?", merging a gene's spellings and species) and yes/no over a set of cell types ("do they express Trpv1?"). Intents stay the shortcuts for one-step questions.

## 6. Answering

- **Intents** (36), by area:
  - one population: description, soma, terminals, route, nerves, forward connections, shared nerves or edges, mapping, experts, evidence, curator notes
  - populations at a place: soma in, terminating in, via, involving, connections between two places, route through, nerves reaching, perturbation, count
  - map-wide: by phenotype, counts, where is, by evidence (PMID/DOI), species differences
  - cell types: summary, at a place, of a population, populations of a cell, description, locations, attributes, cells with an attribute, curator notes
- **One shape for every list answer:**
  1. a summary line: the count, what was found and, where species are known, the species breakdown
  2. one bullet per item ("• …"), at most 12, then "…and N more (all in the download)"; or grouped sections (by species, by role, by shared nodes), each capped and counted ("nucleus of solitary tract (14), … and 11 more"). `bullets()` in `answers.ts` makes this for every answer kind: populations, cell types, nerves, somas and terminals, connections, counts, attributes, species differences. A population's or cell type's description lists its parts as bullets too ("• Soma: pelvic ganglion").
  - A follow-up on a set gives one bullet per member ("Somas of the 8 populations (14 structures): • kblad 1: pelvic ganglion …"); members the server couldn't answer for are named once at the end. A follow-up takes the whole set in one request; only intents that take one ID at a time stop at 25, and say so.
  - "What do they express?" on cell types leads with the genes they express most often, then each cell type's genes; "what are their attributes?" shows every kind (genes, axon, functional, threshold, adaptation, neurotransmitter, sensory ending). A gene's expression level is part of its value ("Trpv1 (higher expression)").
  3. "Show on map" and **Download CSV / JSON**: the full result as a table (`Answer.table`), every row, not just those shown. Populations: ID, name, route, phenotypes, species. Cell types: ID, name, species and what was found for each. Node answers: population, role, structure, structure IDs. The JSON stands on its own: the question, the answer's first line, the map (name, UUID, species, SCKAN release), what the names were read as (with IDs), how it was found (intent, competency queries, plan or the set it was applied to), the conversation (the earlier questions on this map with their answers' first lines, up to 10, and for a follow-up the set it was about: its label, size, IDs and the questions that made it, e.g. "which neurons innervate the urinary bladder" then "only the parasympathetic ones"), each column with a description, then the rows and the export time.
- **Perturbation** ("what might be affected by damage to the vagus nerve") is a script: the populations with a part at the place (query 29), then all their nodes by role (query 43), one request each. The answer names the populations (with species), then what they reach, grouped by role (where their axons end, what they sense from, where their cell bodies are, nerves and ganglia along the way) and by the outermost structure, counted by how many populations reach it. The damaged structure itself is left out. Before, query 20 gave one flat list of 91 structures with no roles.
- **Executors.**
  - `competency`: one query; slots → parameters, fixed parameters, `$taxon`
  - `intersect`: populations found by several queries
  - `local`: answered from the map index
- **Fallbacks.** An intent with a fallback runs both at once; the fallback answers if the primary finds nothing or hasn't answered after 3 s (`connections_between`: query 5, then 43 ∩ 43).
- **Time limit.** Every request is aborted after 8 s (name search 4 s), and the chat offers faster related questions.
- **Follow-ups: the current set.** Every list answer becomes the current set, with what it is ("populations terminating in urinary bladder"). A follow-up either works on the set or starts a new subject:
  - **filter** by phenotype, in the browser: "which of them are sensory?" → "2 of the 6 populations terminating in urinary bladder are sensory"; the result becomes the new set. Filters always apply to the base set (what the question found), so they can change without losing it:
    - a phenotype that overlaps the current filter narrows: sympathetic, then "which of them are preganglionic?" → sympathetic preganglionic
    - one that can't co-occur with a current filter replaces it: "only the sympathetic ones", then "now the parasympathetic ones" (counted on the base set, not the sympathetic subset); compatible filters stay (sympathetic + postganglionic, then parasympathetic → parasympathetic postganglionic)
    - "instead" / "rather" replaces all filters
    - whether two phenotypes overlap is read from the SCKAN phenotype IDs each concept covers, not from wording
  - **project** it: "where are their somas?", "which nerves do they travel in?" (one request with all IDs, except for queries that take one ID: 4, 11, 22, 23)
  - **restrict** it: "which of them have their soma in the pelvic ganglion?"
  - **expand** it: "which preganglionic neurons project onto them?" (the `connected_with_phenotype` script)

  Set references are a class of words (these, those, them, they, their, which ones, among, above), not phrases one by one. Naming the set's subject again is a restatement ("from these bladder neurons, which ones…"). A phenotype with question words of its own ("show all sympathetic neurons") is a new question.
- **An empty filter explains and expands.** "Which ones are preganglionic?" after the bladder: none are (they are 3 sympathetic postganglionic, 2 sensory and 1 parasympathetic postganglionic), but 4 preganglionic populations project onto them (kblad 5 → kblad 1, kblad 6–8 → kblad 2–4). Only direct connections (one synapse either way) are followed. Preganglionic neurons end in ganglia, not organs, so the useful answer is one step back along forward connections.
- **Corrections** ("I mean …", "no, …", "actually …") replace the previous turn: they are answered in the context that turn was asked in, and refer to the same set if it did. The answer shows what it replaced.
- **Other follow-ups.** "What about X" asks the same question about another name of the same kind. A question that names nothing and doesn't refer to the set ("what nerves are related?") continues with the current subject, but only when it can't be answered on its own ("how many neurons are on this map" stays map-wide).
- **Species.** Populations and cell types are shown whatever species their knowledge comes from, since they are on the map either way, but lists put the map's own species first:
  - The heading gives a summary, e.g. "Found 136 sympathetic populations (38 recorded in rat, 32 for mammals in general, 48 only in human, …)". Sections follow in that order: recorded in the map's species, recorded for mammals in general (it holds for this animal too), each other species, several species together, and no species recorded. Highlighting follows the same order.
  - Cell type lists keep their layout, with the map's species first within each group, and end with a species line. Today no cell type is recorded for rat: "Species: none recorded in rat, 63 only in human, 61 only in mouse, …".
  - Species match by animal, not by ID: a map can name the genus (*Rattus*, 10114) while SCKAN records the species (*Rattus norvegicus*, 10116); the same for mouse, pig and dog.
  - "only the rat ones", "which of them are human?" narrow the current set to what is recorded for that species itself; knowledge recorded for mammals in general is mentioned, not counted.
  - With a server whose query 42 has no species, lists are as before.
- **Cell types use what the map really has.** Today all 161 cell precisions have their soma in the dorsal root ganglion (62 also in the trigeminal ganglion), and only 16 populations share nodes with them (pain1 1–9, pain1 12, pain2 4–9). The chat reads this from the server once per map rather than assuming it, and uses it to:
  - answer "none" questions without a request, saying where cell types are
  - offer cell questions only where they have answers
  - pick working examples

## 7. The panel (flatmapvuer)

- **Wiring.** `FlatmapChatPlugin` registers `<FlatmapChat :flatmapAPI>`. The app calls `registerMap(component)` on `@ready`, `onResourceSelected(payload)` on `@resource-selected` and `setActiveMap(...)` on `@flatmapChanged`.
- **Per map.** One conversation per map, cached in `sessionStorage`.
- **Highlighting.** Answers are shown with `mapImp.zoomToFeatures(ids, {select: true, highlight: false})`.
- **Guidance.**
  - starter questions from the open map
  - a "?" help list
  - follow-up buttons under the last answer
  - choice buttons for ambiguous names and overviews
  - "understood as" tags
  - "Selected: X / Tell me about this" for a clicked feature
- **Props.** `flatmapAPI`, `fallbackAfterMs` (3000), `queryTimeoutMs` (8000).
- **Long lines.** Answers are shown line by line; bullets wrap with a hanging indent, so a long item's continuation lines up under its text, not under the bullet.
- **Styling.** The panel sets its own text alignment and fonts, so the host page's styles (flatmapvuer centres `#app`) don't leak in.

## 8. Future development

### 8.1 Multi-step questions as scripts and plans

Two complementary routes: **scripts** are fixed plans in the catalog for questions whose shape is known in advance; the **planner** (section 5) finds a path through the schema graph when a question links kinds that no single query connects. The planner so far handles gene expression; next are populations ↔ attributes other than genes, and yes/no over places ("does keast 1 innervate the bladder?").

*Built:* the `script` executor kind and the first script, `connected_with_phenotype` (below); used to expand an empty filter and for "which X neurons project onto them?".

Many interesting questions need several queries combined: "if I cut the pelvic nerve, what loses its innervation?", "trace the pathway from the spinal cord to the bladder step by step", "how are these two clicked features connected?", "which genes mark heat-sensitive cells?", "which populations are associated with Calca?". These will be written as **scripts**: fixed, reviewable plans in the catalog, chosen by the router like any intent. No model plans or runs them.

A script is an ordered list of steps:
- **query steps:** an existing intent or competency query, with slots taken from the question or from an earlier step's results (a named column, e.g. the `cell_id`s of step 1)
- **combine steps**, computed in code: intersect, union, difference, group, count, rank
- **a presentation:** a list, a table, a ranked list with what the ranking is based on, or a step-by-step tour that highlights one part of the map per step

The first script, in `catalog/intents.json`:

```json
{
  "id": "connected_with_phenotype",
  "slots": { "pop": { "type": "Population", "required": true }, "phen": { "type": "Phenotype", "required": true } },
  "executor": { "kind": "script", "steps": [
    { "id": "links",  "query": "26", "params": { "path_id": "$pop" } },
    { "id": "direct", "op": "select", "from": "links", "column": "distance", "cmp": "in", "value": "-1,1" },
    { "id": "match",  "op": "phenotype", "from": "direct", "column": "dest_path_id", "phen": "$phen" }
  ] },
  "answer": "connected_populations"
}
```

A query step's parameters are `$slot` (from the question) or `$step.column` (the distinct values of an earlier step's column). Operation steps (`select`, `phenotype`) work on an earlier step's rows in the browser. More operations (intersect, union, difference, group, count, rank) come with the scripts that need them. For example, "populations associated with Calca" would be query 34 (cells with the gene) → query 37 with `$cells.cell_id` → rank by shared nodes, with the answer saying that sharing only the generic dorsal root ganglion is a weak link.

Planned scripts, roughly in order:
1. **Perturbation drawn on the map:** a structure or nerve → affected populations → their downstream terminals (queries 20/21), highlighted.
2. **Step-by-step circuit tracing:** forward connections (26) with each population's route (43), shown one synapse at a time.
3. **Two clicked features → how they connect:** route queries (25) and the fallback chain.
4. **Rankings:** "which ganglion feeds the most organs?", "which nerve carries the most populations?"
5. **Cell type comparisons by attribute:** C fibres vs Aδ fibres; genes over-represented in heat-sensitive cells.
6. **Attribute → populations:** the Calca example above.
8. ~~Empty filter → along forward connections~~ (built: `connected_with_phenotype`).
7. **Guided tours:** e.g. "how is the bladder controlled?", a fixed sequence of linked answers with highlights.

Each script is a few steps of existing queries. Rankings and combinations are always computed from query results in code and say what they're based on (this map, this SCKAN release).

### 8.2 Language models (optional)

`src/llm/adapter.ts` defines the interface; the adapters for Chrome's built-in Prompt API and WebLLM are kept out of the repository for now. The chat already accepts an `llm` option and works the same without one. Intended uses:
- **Summaries and presentation:** turning a multi-step script result into a short paragraph or a tour narration, using only the facts it is given.
- **Rewording** template answers.
- **Tie-breaking** between the top intents when rules can't decide, as a constrained choice from a fixed list.

The model never chooses queries, writes SQL or adds facts, and each call is stateless.

Constraints:
- **Chrome's built-in model:** needs a recent desktop Chrome.
- **WebLLM:** a 0.5–2 GB first download, WebGPU, and 1–3 s per call. It should only run when the user opts in.

### 8.3 Other planned work

- **Everyday names for cell attributes**, generated from their labels: "heat-sensitive phenotype" → heat sensitive; "type C nerve fiber" → C fibre(s); (LTM), (HTM), (SA1) → abbreviations. Plus a short hand-written list (unmyelinated → C fibre, itch → pruriceptive). Attribute types as question words ("what axon type", "is it heat sensitive").
- **Answers about several cell types** summarise them without listing their IDs (today "Where are they located?" after a list repeats the cell codes).
- **Unlabelled attributes** (JAX mouse lines, TEMPIND markers, expression levels) show as codes; they need labels upstream.
- **Sentence embeddings** (bge-small / MiniLM, ~30 MB, CPU) for paraphrases. The router has a hook for them. Adopt only if measured gains on real questions justify it; they don't help with typos.
- **Real questions:** log questions locally (opt-in) while testing, and replace the eval set, which was written alongside the catalog.

## 9. Status and measurements

Local competency database; rat `3c59e06f-…` and pig `e23fe22d-…`, both on SCKAN 2026-11-11.

| | rat | pig |
|---|---|---|
| query 42 (names) | 1,357 terms (545 with synonyms) | 1,360 terms (546 with synonyms) |
| a question | usually 0–1 requests (2 with a fallback or intersection), 0.1–0.4 s; gene expression for the whole map once (~0.05 s) | same |
| bundle | 458 kB (171 kB gzip), of which ~270 kB is the `compromise` tagger | |
| eval (`eval/questions.jsonl`, 42 questions) | 41/42 | 41/42 (gastint 1 is on neither map) |
| tests | 62, offline, replaying `test/fixtures`, including conversation tests (`test/conversations.test.ts`) checked turn by turn | |

Re-record the fixtures against a server with `CQ_SERVER=<url> npm test`. The eval questions are a smoke test, not an accuracy figure.
