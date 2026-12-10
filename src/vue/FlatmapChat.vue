<!--
  Flatmap chat panel for flatmapvuer.

  <FlatmapChat ref="chatRef" :flatmapAPI="flatmapAPI" />
  In the host:
    @ready            -> chatRef.registerMap(flatmapVuerComponent)   (each map; the last one is active)
    @flatmapChanged   -> chatRef.setActiveMap(flatmapVuerComponent)
    @resource-selected-> chatRef.onResourceSelected(payload)          ("tell me about this")

  All knowledge comes from flatmap-server competency queries with source_id = the map's UUID.
  Answers highlight their neuron populations / structures with mapImp.zoomToFeatures().
-->
<template>
  <div class="flatmap-chat-container">
    <div class="fc-header">
      <div class="fc-title">
        <span class="fc-dot" :class="state"></span>
        <span class="fc-map">{{ mapLabel }}</span>
      </div>
      <div class="fc-actions">
        <button type="button" class="fc-icon" :class="{ on: showHelp }" title="What can I ask?" aria-label="What can I ask?" @click="showHelp = !showHelp">?</button>
        <button type="button" class="fc-icon" title="New conversation" aria-label="New conversation" :disabled="!messages.length" @click="clearConversation">↺</button>
      </div>
    </div>

    <div ref="logRef" class="fc-log">
      <!-- help -->
      <div v-if="showHelp" class="fc-help">
        <div class="fc-help-intro">Ask in plain words about the neurons and anatomy on this map. You can click an example.</div>
        <div v-for="t in HELP_TOPICS" :key="t.title" class="fc-help-topic">
          <div class="fc-help-title">{{ t.title }}</div>
          <div class="fc-help-text">{{ t.text }}</div>
          <button type="button" class="fc-chip" @click="ask(t.example)">{{ t.example }}</button>
        </div>
      </div>

      <!-- empty state -->
      <div v-else-if="!messages.length" class="fc-empty">
        <template v-if="state === 'ready'">
          <div class="fc-empty-intro">Ask about the neurons, anatomy and cell types on <b>{{ mapLabel }}</b>. Try one of these:</div>
          <div v-for="g in starters" :key="g.title" class="fc-group">
            <div class="fc-group-title">{{ g.title }}</div>
            <button v-for="q in g.questions" :key="q" type="button" class="fc-chip" @click="ask(q)">{{ q }}</button>
          </div>
        </template>
        <div v-else-if="state === 'loading'" class="fc-muted">Loading the names on this map…</div>
        <div v-else-if="state === 'error'" class="fc-error">{{ errorText }}</div>
        <div v-else class="fc-muted">Open a map to start.</div>
      </div>

      <!-- conversation -->
      <template v-if="!showHelp">
        <div v-for="(m, i) in messages" :key="i" class="fc-msg" :class="m.role">
          <div v-if="m.role === 'user'" class="fc-bubble">{{ m.text }}</div>
          <div v-else class="fc-bubble">
            <div v-for="(l, j) in lines(m.text)" :key="j" class="fc-line" :class="l.kind">{{ l.text }}</div>
          </div>
          <template v-if="m.role === 'bot'">
            <div v-if="m.choices?.length" class="fc-row">
              <button v-for="c in m.choices" :key="c.query" type="button" class="fc-choice" :disabled="busy" @click="ask(c.query)">{{ c.label }}</button>
            </div>
            <div v-if="m.understood?.length" class="fc-understood" title="What the chat understood">
              <span v-for="c in m.understood" :key="c" class="fc-tag">{{ c }}</span>
            </div>
            <div v-if="m.highlight || m.table || (i === messages.length - 1 && m.followUps?.length)" class="fc-row">
              <button v-if="m.highlight" type="button" class="fc-link" @click="highlight(m.highlight)">Show on map</button>
              <template v-if="m.table">
                <button type="button" class="fc-link" :title="`All ${m.table.rows.length} rows as CSV`" @click="download(m, 'csv')">Download CSV</button>
                <button type="button" class="fc-link" :title="`All ${m.table.rows.length} rows as JSON`" @click="download(m, 'json')">JSON</button>
              </template>
              <template v-if="i === messages.length - 1">
                <button v-for="f in m.followUps" :key="f" type="button" class="fc-chip small" :disabled="busy" @click="ask(f)">{{ f }}</button>
              </template>
            </div>
          </template>
        </div>
        <div v-if="busy" class="fc-msg bot"><div class="fc-bubble fc-typing"><span></span><span></span><span></span></div></div>
      </template>
    </div>

    <div v-if="selection" class="fc-selection">
      <span>Selected: <b>{{ selection.label }}</b></span>
      <button type="button" class="fc-chip small" :disabled="busy || state !== 'ready'" @click="ask('Tell me about this')">Tell me about this</button>
      <button type="button" class="fc-icon small" aria-label="Clear selection" @click="clearSelection">×</button>
    </div>

    <form class="fc-input" @submit.prevent="askTyped">
      <input
        ref="inputRef"
        v-model="draft"
        :disabled="state !== 'ready'"
        @keydown="onInputKey"
        :placeholder="state === 'ready' ? placeholder : 'Waiting for the map…'"
        aria-label="Ask about this map"
      />
      <button type="submit" class="fc-send" :disabled="state !== 'ready' || busy || !draft.trim()">Ask</button>
    </form>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, shallowRef } from 'vue';
import { FlatmapChat } from '../chat.ts';
import { HttpCompetencyClient } from '../executor.ts';
import { starterQuestions, followUps, HELP_TOPICS, type QuestionGroup } from '../guidance.ts';
import type { MapIndexData } from '../mapindex.ts';
import type { Answer, Catalog, ResultTable } from '../types.ts';
import { toCSV, toJSON } from '../download.ts';
import catalogJson from '../../catalog/intents.json';

const props = withDefaults(defineProps<{
  /** flatmap-server base URL, the same as flatmapvuer's flatmapAPI */
  flatmapAPI: string;
  /** ms after which a slow query's fallback answers (see ChatOptions.fallbackAfterMs) */
  fallbackAfterMs?: number;
  /** ms after which the chat stops waiting for a query and says so (see ChatOptions.queryTimeoutMs) */
  queryTimeoutMs?: number;
}>(), { fallbackAfterMs: 3000, queryTimeoutMs: 8000 });

const emit = defineEmits<{
  (e: 'answer', v: Answer): void;
  (e: 'species-request', v: { taxon: string; label: string }): void;
}>();

type Msg = {
  role: 'user' | 'bot';
  text: string;
  choices?: Answer['choices'];
  understood?: string[];
  followUps?: string[];
  highlight?: { populations: string[]; terms: string[] };
  /** the full result, for download */
  table?: ResultTable;
  /** the question it answers (kept in the JSON download) */
  question?: string;
};
type MapState = {
  uuid: string; label: string; taxon?: string; mapImp: any; chat?: FlatmapChat; messages: Msg[]; loading?: Promise<void>;
  /** questions typed on this map, oldest first (↑/↓ in the input) */
  history?: string[];
};

const maps = new Map<string, MapState>();
const active = shallowRef<MapState | null>(null);
const messages = ref<Msg[]>([]);
const state = ref<'none' | 'loading' | 'ready' | 'error'>('none');
const errorText = ref('');
const busy = ref(false);
const draft = ref('');
const showHelp = ref(false);
const starters = ref<QuestionGroup[]>([]);
const selection = ref<{ iri: string; label: string } | null>(null);
const logRef = ref<HTMLElement | null>(null);
const inputRef = ref<HTMLInputElement | null>(null);
// ↑/↓ through earlier questions: position in the history while browsing, and the text that was
// being typed before browsing started (restored when going back down past the newest, or with Esc)
const historyPos = ref<number | null>(null);
let savedDraft = '';
const MAX_HISTORY = 50;
const historyCount = ref(0);          // reactive length of the active map's history (for the placeholder)

const mapLabel = computed(() => active.value?.label ?? 'No map');
const placeholder = computed(() => {
  if (historyCount.value) return 'Ask a question · ↑ for earlier ones';
  const q = starters.value[0]?.questions[0];
  return q ? `e.g. ${q}` : 'Ask about this map';
});

const store = {
  get<T>(key: string): T | undefined { try { return JSON.parse(sessionStorage.getItem(key) ?? 'null') ?? undefined; } catch { return undefined; } },
  set(key: string, value: unknown) { try { sessionStorage.setItem(key, JSON.stringify(value)); } catch { /* ignore */ } },
};

/** Tell the chat about a flatmapvuer map (from its `ready` event). The last one registered is active. */
function registerMap(component: any) {
  const mapImp = component?.mapImp ?? component;
  const uuid: string | undefined = mapImp?.uuid;
  if (!uuid) return;
  let m = maps.get(uuid);
  if (!m) {
    m = { uuid, label: mapLabelOf(mapImp, uuid), taxon: mapImp?.taxon ?? undefined, mapImp, messages: [] };
    maps.set(uuid, m);
  } else {
    m.mapImp = mapImp;   // e.g. after a context restore
  }
  activate(m);
}

/** Switch the conversation to another registered map (from flatmapvuer's `flatmapChanged`). */
function setActiveMap(componentOrUuid: any) {
  const uuid = typeof componentOrUuid === 'string' ? componentOrUuid : (componentOrUuid?.mapImp ?? componentOrUuid)?.uuid;
  const m = uuid ? maps.get(uuid) : undefined;
  if (m) activate(m);
  else if (componentOrUuid && typeof componentOrUuid !== 'string') registerMap(componentOrUuid);
}

function mapLabelOf(mapImp: any, uuid: string): string {
  const d = mapImp?.details ?? mapImp?.mapMetadata ?? {};
  return d.name ?? d.describes ?? mapImp?.id ?? uuid;
}

function activate(m: MapState) {
  if (active.value) active.value.messages = messages.value;
  active.value = m;
  messages.value = m.messages;
  selection.value = null;
  showHelp.value = false;
  historyPos.value = null;            // each map has its own question history
  savedDraft = '';
  historyCount.value = historyOf(m).length;
  if (m.chat) { state.value = 'ready'; starters.value = starterQuestions(m.chat.index); return; }
  if (!m.loading) m.loading = load(m);
}

async function load(m: MapState) {
  if (active.value === m) state.value = 'loading';
  const indexKey = `flatmap-chat:index:v2:${m.uuid}`;   // v2: query 42 with species
  try {
    m.chat = await FlatmapChat.create({
      competency: new HttpCompetencyClient(props.flatmapAPI),
      mapUuid: m.uuid,
      taxon: m.taxon,
      catalog: catalogJson as unknown as Catalog,
      mapIndex: store.get<MapIndexData>(indexKey),
      session: store.get(`flatmap-chat:session:${m.uuid}`),
      fallbackAfterMs: props.fallbackAfterMs,
      queryTimeoutMs: props.queryTimeoutMs,
      onSpeciesRequest: (taxon, label) => emit('species-request', { taxon, label }),
    });
    store.set(indexKey, m.chat.index.data);
    // once the cell sites are known: cache them with the names and refresh the suggestions
    m.chat.cellSitesReady.then(() => {
      if (!m.chat) return;
      store.set(indexKey, m.chat.index.data);
      if (active.value === m && !messages.value.length) starters.value = starterQuestions(m.chat.index);
    });
    m.chat.cellPopulationsReady.then(() => { if (m.chat) store.set(indexKey, m.chat.index.data); });
    if (active.value === m) { state.value = 'ready'; starters.value = starterQuestions(m.chat.index); }
  } catch (err) {
    m.loading = undefined;
    if (active.value === m) { state.value = 'error'; errorText.value = `Could not load this map's names from the map server (${(err as Error).message}).`; }
  }
}

function historyOf(m: MapState): string[] {
  if (!m.history) m.history = store.get<string[]>(`flatmap-chat:history:${m.uuid}`) ?? [];
  return m.history;
}

/** A question typed in the box (not a button): remembered for ↑/↓, then asked. */
function askTyped() {
  const q = draft.value.trim();
  const m = active.value;
  if (!q || !m?.chat || busy.value) return;
  const h = historyOf(m);
  if (h[h.length - 1] !== q) {                       // asking the same question again stores it once
    h.push(q);
    if (h.length > MAX_HISTORY) h.splice(0, h.length - MAX_HISTORY);
    store.set(`flatmap-chat:history:${m.uuid}`, h);
  }
  historyCount.value = h.length;
  historyPos.value = null;
  savedDraft = '';
  ask(q);
}

function showHistoryEntry(text: string) {
  draft.value = text;
  nextTick(() => { const el = inputRef.value; if (el) el.setSelectionRange(text.length, text.length); });
}

/** ↑ earlier question, ↓ later one (past the newest: back to what was being typed), Esc: stop browsing. */
function onInputKey(e: KeyboardEvent) {
  if (e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  const m = active.value;
  const h = m ? historyOf(m) : [];
  if (e.key === 'ArrowUp') {
    if (!h.length) return;
    e.preventDefault();
    if (historyPos.value === null) { savedDraft = draft.value; historyPos.value = h.length; }
    if (historyPos.value > 0) historyPos.value -= 1;
    showHistoryEntry(h[historyPos.value]);
  } else if (e.key === 'ArrowDown') {
    if (historyPos.value === null) return;
    e.preventDefault();
    historyPos.value += 1;
    if (historyPos.value >= h.length) { historyPos.value = null; showHistoryEntry(savedDraft); }
    else showHistoryEntry(h[historyPos.value]);
  } else if (e.key === 'Escape' && historyPos.value !== null) {
    e.preventDefault();
    historyPos.value = null;
    showHistoryEntry(savedDraft);
  }
}

async function ask(text: string) {
  const q = text.trim();
  const m = active.value;
  if (!q || !m?.chat || busy.value) return;
  showHelp.value = false;
  draft.value = '';
  messages.value.push({ role: 'user', text: q });
  busy.value = true;
  scroll();
  try {
    const a = await m.chat.ask(q);
    messages.value.push({
      role: 'bot',
      text: a.text,
      choices: a.choices,
      understood: (a.interpretation ?? []).filter((c) => c.label !== 'via' && c.label !== 'Intent').map((c) => c.value).filter(Boolean),
      followUps: a.choices?.length ? [] : followUps(a, m.chat.index),
      highlight: a.highlight && (a.highlight.populations.length || a.highlight.terms.length) ? a.highlight : undefined,
      table: a.table?.rows.length ? a.table : undefined,
      question: q,
    });
    if (a.highlight) highlight(a.highlight);
    store.set(`flatmap-chat:session:${m.uuid}`, m.chat.session.toJSON());
    emit('answer', a);
  } catch (err) {
    messages.value.push({ role: 'bot', text: `Something went wrong: ${(err as Error).message}` });
  } finally {
    busy.value = false;
    scroll();
  }
}

/** Select and zoom to the answer's neuron populations and structures on the map. */
/** Answer text as lines: bullets ("• …") and continued lines ("  …and 3 more") wrap with a hanging indent. */
function lines(text: string): { text: string; kind: string }[] {
  return text.split('\n').map((l) => (l.startsWith('• ') ? { text: l, kind: 'bullet' }
    : /^\s+\S/.test(l) ? { text: l.trim(), kind: 'sub' } : { text: l, kind: l ? '' : 'gap' }));
}

/** Save an answer's full result as a file (CSV for spreadsheets, JSON with where it came from). */
function download(m: Msg, format: 'csv' | 'json') {
  if (!m.table) return;
  const map = active.value;
  const body = format === 'csv' ? toCSV(m.table)
    : toJSON(m.table, { map: { name: map?.label ?? '' }, exported: new Date().toISOString() });
  const blob = new Blob([format === 'csv' ? '\ufeff' + body : body], { type: format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${m.table.name}.${format}`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function highlight(h: { populations: string[]; terms: string[] }) {
  const ids = [...h.populations, ...h.terms];
  const mapImp = active.value?.mapImp;
  if (!ids.length || !mapImp?.zoomToFeatures) return;
  try { mapImp.zoomToFeatures(ids, { select: true, highlight: false, padding: 100 }); } catch { /* map not ready */ }
}

/** Forward flatmapvuer's `resource-selected` so "this" refers to the clicked feature. */
function onResourceSelected(payload: any) {
  const p = Array.isArray(payload) ? payload[0] : payload;
  if (!p || (p.eventType && p.eventType !== 'click')) return;
  const id: string | undefined = p.feature?.models ?? (Array.isArray(p.resource) ? p.resource[0] : undefined);
  const chat = active.value?.chat;
  if (!id || !chat) return;
  const t = chat.index.get(id);
  if (!t) return;
  const type = t.kind === 'neuron population' ? 'Population' : t.kind === 'cell precision' ? 'Cell' : 'Location';
  chat.session.select(id, type);
  selection.value = { iri: id, label: chat.index.labelOf(id) };
}

function clearSelection() {
  selection.value = null;
  if (active.value?.chat) active.value.chat.session.state.mapSelection = [];
}

function clearConversation() {
  const m = active.value;
  messages.value = [];
  if (m) {
    m.messages = messages.value;
    if (m.chat) {
      m.chat.session.state.turns = [];
      m.chat.session.state.focus = { slots: {}, resultIds: [] };
      store.set(`flatmap-chat:session:${m.uuid}`, m.chat.session.toJSON());
    }
  }
}

function scroll() {
  nextTick(() => { if (logRef.value) logRef.value.scrollTop = logRef.value.scrollHeight; });
}

defineExpose({ registerMap, setActiveMap, onResourceSelected, ask, clearConversation });
</script>

<style scoped>
.flatmap-chat-container {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 300px;
  font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
  font-size: 13px;
  color: #1f2937;
  background: #fff;
  /* don't inherit the host page's alignment (flatmapvuer centres #app) */
  text-align: left;
}
/* buttons do not inherit font or alignment by default; :where keeps this below .fc-icon etc. */
:where(.flatmap-chat-container) button { font-family: inherit; text-align: left; line-height: 1.35; }
.fc-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 10px;
  border-bottom: 1px solid #e5e7eb;
}
.fc-title { display: flex; align-items: center; gap: 6px; min-width: 0; }
.fc-map { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.fc-dot { width: 8px; height: 8px; border-radius: 50%; background: #9ca3af; flex: none; }
.fc-dot.ready { background: #16a34a; }
.fc-dot.loading { background: #f59e0b; }
.fc-dot.error { background: #dc2626; }
.fc-actions { display: flex; gap: 4px; }
.fc-icon {
  width: 24px; height: 24px; border: 1px solid #d1d5db; border-radius: 50%; text-align: center;
  background: #fff; color: #374151; cursor: pointer; font-size: 13px; line-height: 1; padding: 0;
}
.fc-icon.on, .fc-icon:hover:not(:disabled) { background: #eef2ff; border-color: #6366f1; color: #3730a3; }
.fc-icon:disabled { opacity: 0.4; cursor: default; }
.fc-icon.small { width: 20px; height: 20px; font-size: 12px; }

.fc-log { flex: 1 1 auto; min-height: 0; overflow-y: auto; padding: 10px; }
.fc-muted { color: #6b7280; }
.fc-error { color: #b91c1c; }
.fc-empty-intro, .fc-help-intro { margin-bottom: 10px; color: #374151; }
.fc-group { margin-bottom: 10px; }
.fc-group-title, .fc-help-title { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: #6b7280; margin-bottom: 4px; }
.fc-help-topic { margin-bottom: 12px; }
.fc-help-text { color: #374151; margin-bottom: 4px; }

.fc-chip {
  display: inline-block; margin: 0 6px 6px 0; padding: 5px 10px;
  border: 1px solid #c7d2fe; border-radius: 14px; background: #eef2ff; color: #3730a3;
  font-size: 12px; text-align: left; cursor: pointer;
  max-width: 100%;
}
.fc-chip:hover:not(:disabled) { background: #e0e7ff; }
.fc-chip.small { padding: 3px 8px; font-size: 11.5px; }
.fc-chip:disabled, .fc-choice:disabled { opacity: 0.5; cursor: default; }

.fc-msg { display: flex; flex-direction: column; margin-bottom: 10px; }
.fc-msg.user { align-items: flex-end; }
.fc-bubble { max-width: 92%; padding: 7px 10px; border-radius: 10px; white-space: pre-line; line-height: 1.4; word-break: break-word; }
.fc-line { white-space: normal; }
.fc-line.bullet { padding-left: 1em; text-indent: -1em; }
.fc-line.sub { padding-left: 2em; }
.fc-line.gap { height: 0.6em; }
.fc-msg.user .fc-bubble { background: #4f46e5; color: #fff; border-bottom-right-radius: 3px; }
.fc-msg.bot .fc-bubble { background: #f3f4f6; border-bottom-left-radius: 3px; }
.fc-row { display: flex; flex-wrap: wrap; align-items: center; gap: 0; margin-top: 6px; }
.fc-choice {
  margin: 0 6px 6px 0; padding: 5px 10px; border: 1px solid #4f46e5; border-radius: 6px;
  background: #fff; color: #4338ca; cursor: pointer; font-size: 12px;
  max-width: 100%;
}
.fc-choice:hover:not(:disabled) { background: #eef2ff; }
.fc-understood { margin-top: 4px; display: flex; flex-wrap: wrap; gap: 4px; }
.fc-tag { font-size: 11px; color: #4b5563; background: #fff; border: 1px dashed #d1d5db; border-radius: 4px; padding: 1px 6px; }
.fc-link { margin: 0 8px 6px 0; padding: 0; border: none; background: none; color: #4338ca; text-decoration: underline; cursor: pointer; font-size: 12px; }

.fc-typing span { display: inline-block; width: 6px; height: 6px; margin-right: 3px; border-radius: 50%; background: #9ca3af; animation: fc-blink 1.2s infinite; }
.fc-typing span:nth-child(2) { animation-delay: 0.2s; }
.fc-typing span:nth-child(3) { animation-delay: 0.4s; }
@keyframes fc-blink { 0%, 80%, 100% { opacity: 0.3; } 40% { opacity: 1; } }

.fc-selection {
  display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
  padding: 6px 10px; border-top: 1px solid #e5e7eb; background: #f9fafb; font-size: 12px;
}
.fc-selection .fc-chip { margin: 0; }
.fc-input { display: flex; gap: 6px; padding: 8px 10px; border-top: 1px solid #e5e7eb; }
.fc-input input {
  flex: 1; min-width: 0; padding: 7px 10px; border: 1px solid #d1d5db; border-radius: 8px; font-size: 13px; outline: none;
}
.fc-input input:focus { border-color: #6366f1; box-shadow: 0 0 0 2px #e0e7ff; }
.fc-send { padding: 0 14px; border: none; border-radius: 8px; background: #4f46e5; color: #fff; font-size: 13px; cursor: pointer; }
.fc-send:disabled { background: #a5b4fc; cursor: default; }
</style>
