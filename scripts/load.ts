import { readFileSync } from 'node:fs';
import { FlatmapChat } from '../src/chat.ts';
import type { Catalog } from '../src/types.ts';
import { ReplayCompetency } from './replay.ts';

/** Maps loaded in the development competency database (see README). */
export const MAPS = {
  pig: { uuid: 'e23fe22d-e542-535e-8657-0d71fbb6c016', taxon: 'NCBITaxon:9823' },
  rat: { uuid: '3c59e06f-5496-5a99-8b5c-fbb4119f0a8d', taxon: 'NCBITaxon:10114' },
} as const;

export async function loadChat(map: keyof typeof MAPS = 'pig') {
  const cq = new ReplayCompetency(`test/fixtures/cq-${map}.json`);
  const chat = await FlatmapChat.create({
    competency: cq, mapUuid: MAPS[map].uuid, taxon: MAPS[map].taxon,
    catalog: JSON.parse(readFileSync('catalog/intents.json', 'utf8')) as Catalog,
  });
  return { chat, cq };
}
