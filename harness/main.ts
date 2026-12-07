// Mounts the chat with stand-in map components, so the panel can be tried without flatmapvuer.
import { createApp, h, ref } from 'vue';
import FlatmapChat from '../src/vue/FlatmapChat.vue';

const q = new URLSearchParams(location.search);
const server = q.get('server') ?? 'http://localhost:8000';
const uuids = (q.get('uuid') ?? 'e23fe22d-e542-535e-8657-0d71fbb6c016').split(',');
const taxa = (q.get('taxon') ?? 'NCBITaxon:9823').split(',');
const log = document.getElementById('log')!;
const fakeMap = (uuid: string, taxon: string) => ({
  mapImp: {
    uuid, taxon, id: `map ${uuid.slice(0, 8)}`,
    zoomToFeatures: (ids: string[], opts: unknown) => { log.textContent = `zoomToFeatures(${JSON.stringify(ids.slice(0, 12))}${ids.length > 12 ? ` …+${ids.length - 12}` : ''}, ${JSON.stringify(opts)})\n` + log.textContent; },
  },
});
const maps = uuids.map((u, i) => fakeMap(u, taxa[i] ?? taxa[0]));
const chatRef = ref<any>(null);
createApp({ render: () => h(FlatmapChat, { ref: chatRef, flatmapAPI: server }) }).mount('#app');
setTimeout(() => maps.forEach((m) => chatRef.value.registerMap(m)), 0);
const mapsDiv = document.getElementById('maps')!;
maps.forEach((m) => {
  const b = document.createElement('button');
  b.textContent = `Switch to ${m.mapImp.id}`;
  b.onclick = () => chatRef.value.setActiveMap(m);
  mapsDiv.appendChild(b);
});
const click = (models: string) => chatRef.value.onResourceSelected({ eventType: 'click', resource: [models], feature: { models } });
document.getElementById('click-keast')!.onclick = () => click('ilxtr:neuron-type-keast-1');
document.getElementById('click-pg')!.onclick = () => click('UBERON:0016508');
(window as any).chat = chatRef;
