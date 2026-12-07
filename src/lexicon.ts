// Lexicon + entity linker.
// Finds entity phrases by checking every token span (longest first) against an
// index built from the map's labels/synonyms; fuzzy pass for typos on leftovers.

import type { EntityType, LexiconEntry, LinkResult, Mention } from './types.ts';

const FILLER = new Set(['the', 'of', 'a', 'an']);

/** Same normalization for index names and queries. */
export function normalize(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((t) => t && !FILLER.has(t))
    .map(stem)
    .reduce<string[]>((acc, t) => {
      // "post ganglionic" / "pos-ganglionic" / "pre ganglionic" -> one token
      const prev = acc[acc.length - 1];
      if (t === 'ganglionic' && (prev === 'post' || prev === 'pos' || prev === 'pre')) {
        acc[acc.length - 1] = (prev === 'pre' ? 'pre' : 'post') + 'ganglionic';
      } else acc.push(t);
      return acc;
    }, []);
}

function stem(t: string): string {
  if (t.length > 4 && t.endsWith('ies')) return t.slice(0, -3) + 'y';
  if (t.length > 3 && t.endsWith('s') && !/(ss|us|is)$/.test(t)) return t.slice(0, -1);
  return t;
}

/** Words that must never link on their own, even if some synonym equals them. */
const NEVER_ALONE = new Set([
  'neuron', 'nerve', 'population', 'in', 'to', 'from', 'show', 'list', 'which', 'what', 'where',
  'map', 'all', 'and', 'or', 'with', 'via', 'through', 'set', 'model', 'type', 'tissue', 'is', 'are',
]);

/**
 * Pattern aliases only. Real synonyms come from the map turtle (skos:altLabel,
 * taken from SCKAN by flatmap-maker); nothing anatomical is hard-coded here.
 * Spinal levels are kept because users type "T5"/"t5" and older SCKAN releases
 * have no synonyms.
 */
export function deriveAliases(label: string): string[] {
  const out: string[] = [];
  const seg = label.match(/^([CTLS]\d+) segment of .*spinal cord$/i);
  if (seg) out.push(seg[1], `${seg[1]} segment`, `${seg[1]} spinal segment`);
  // "fundus of bladder" -> "bladder fundus" (head noun of 1-2 words)
  const of = label.match(/^(\S+(?: \S+)?) of (?:the )?(.+)$/i);
  if (of && !/ of /i.test(of[2])) out.push(`${of[2]} ${of[1]}`);
  return out;
}

const SPINAL_LEVEL = /^[CTLS]\d{1,2}$/i;

/**
 * Synonym policy, applied to every name before indexing.
 * Returns null to skip the name, or whether it must match case-sensitively.
 *  - 1-character names ("m", "h") are dropped
 *  - lowercase names of 2 characters are dropped (too likely to be ordinary text)
 *  - short names with capitals or digits (DRG, SCG, MPG, gV, 10n, rX) need the same case
 *  - spinal levels (T5, L6) match in any case
 */
export function synonymPolicy(name: string, isPreferred: boolean, type?: EntityType): { caseSensitive: boolean } | null {
  const n = name.trim();
  if (n.length <= 1) return null;
  // gene/attribute symbols are written in any case (Atf3, ATF3, atf3)
  if (type === 'Attribute') return n.length >= 3 || /\d/.test(n) ? { caseSensitive: false } : null;
  if (SPINAL_LEVEL.test(n)) return { caseSensitive: false };
  if (!isPreferred && n.length <= 2 && n === n.toLowerCase()) return null;
  if (n.length <= 5 && !/\s/.test(n)) {
    const uppers = (n.match(/[A-Z]/g) ?? []).length;
    const innerUpper = /[A-Z]/.test(n.slice(1));
    // abbreviations: DRG, SCG, 10n, gV, CN-X, and short forms like Pa, Hy, Amb
    if (/\d/.test(n) || uppers >= 2 || innerUpper || (uppers === 1 && n.length <= 3)) {
      // From 3 characters they match in any case ("drg", "Drg"), unless the lowercase form is an
      // everyday word ("son", "die", "pals", "ins"). Two-letter forms (Pa, LH, MB) keep their case.
      const lower = n.toLowerCase();
      return { caseSensitive: n.replace(/[^A-Za-z0-9]/g, '').length < 3 || COMMON_WORDS.has(lower) };
    }
  }
  return { caseSensitive: false };
}

/**
 * Everyday English words of 3-5 letters that an abbreviation can collide with when typed in
 * lowercase. Only these keep their capitals ("SON" matches, "son" doesn't).
 */
const COMMON_WORDS = new Set((
  'act add age ago aid aim air all and ant any ape arc are arm art ask ate bad bag ban bar bat bay bed bee bet ' +
  'bid big bin bit bow box boy bud bug bus but buy can cap car cat cop cow cry cub cup cut dad day den dew did ' +
  'die dig dim dip dog dot dry due dug ear eat egg ego elf elm end era eve eye fan far fat fed fee few fig fin ' +
  'fit fix fly foe fog for fox fry fun fur gap gas gel gem get god got gum gun gut guy gym had ham has hat hay ' +
  'hen her hid him hip his hit hog hop hot how hub hug hut ice ill ink inn ins ion its jam jar jaw jet job jog ' +
  'joy key kid kin kit lab lad lag lap law lay led leg let lid lie lip lit log lot low mad man map mat may men ' +
  'met mix mob mom mop mud mug nap net new nod nor not now nut oak odd off oil old one opt orb ore our out owe ' +
  'owl own pad pal pan pat paw pay pea pen pet pie pig pin pit pod pop pot pro pub put rag ram ran rat raw ray ' +
  'red rib rid rig rim rip rob rod rot row rub rug run sad sat saw say sea see set sew she shy sin sip sir sit ' +
  'six ski sky sly sob son spa spy sum sun tab tag tan tap tar tax tea ten the tie tin tip toe ton too top toy ' +
  'try tub two use van vet via war was wax way web wed wet who why wig win wit woe won yes yet you zip zoo ' +
  'also area back band bank base bath beam bear beat been bell belt bend best bill bind bird bite blow blue boat ' +
  'body bold bolt bond bone book boot born boss both bowl burn busy call calm came camp card care cart case cash ' +
  'cast cell chip city clay clip club coal coat code coin cold come cook cool cope copy cord core corn cost crew ' +
  'crop cure dark dash data date dawn dead deal dear debt deep deny desk dial diet dirt dish dive does done door ' +
  'dose down draw drop drug drum dual duck dust duty each earn ease east easy edge else even ever exit face fact ' +
  'fade fail fair fall fame farm fast fate fear feed feel feet fell felt file fill film find fine fire firm fish ' +
  'five flag flat flow fold folk food fool foot form fort four free from fuel full fund gain game gate gave gear ' +
  'gene gift girl give glad glow goal goes gold golf gone good grab gray grew grid grip grow gulf hair half hall ' +
  'hand hang hard harm hate have head heal hear heat held hell help here hero hide high hill hint hire hold hole ' +
  'holy home hood hook hope horn host hour huge hung hunt hurt idea inch into iron item join joke jump jury just ' +
  'keen keep kept kick kind king kiss knee knew know lack lady laid lake lamp land lane last late lead leaf lean ' +
  'left lend lens less life lift like limb line link list live load loan lock long look loop lord lose loss lost ' +
  'loud love luck made mail main make male mall many mark mass mate meal mean meat meet melt menu mere mild mile ' +
  'milk mill mind mine miss mode mood moon more most move much must name navy near neat neck need nest news next ' +
  'nice nine node none noon norm nose note once only onto open oral oven over pace pack page paid pain pair pale ' +
  'palm pals park part pass past path peak pick pile pine pink pipe plan play plot plug plus poem poet pole poll ' +
  'pond pool poor port pose post pour pray pull pump pure push race rack rage raid rail rain rank rare rate read ' +
  'real rear rely rent rest rice rich ride ring rise risk road rock role roll roof room root rope rose rule rush ' +
  'safe said sail sake sale salt same sand save seal seat seed seek seem seen self sell send sent ship shoe shop ' +
  'shot show shut sick side sign silk sing sink site size skin slip slow snap snow soft soil sold sole some song ' +
  'soon sort soul spin spot star stay stem step stop such suit sure swim tail take tale talk tall tank tape task ' +
  'team tear tell tend tent term test text than that them then they thin this tide tidy tile till time tiny tone ' +
  'took tool tour town trap tree trip true tube tune turn twin type unit upon used user vary vast very view vote ' +
  'wage wait wake walk wall want warm warn wash wave weak wear week well went were west what when whom wide wife ' +
  'wild will wind wine wing wire wise wish with wood word wore work worn wrap yard yeah year your zero zone ' +
  'about above actor admit adopt after again agent agree ahead alarm album alert alike alive allow alone along ' +
  'alter among anger angle angry apart apple apply arena argue arise array aside asset audio avoid award aware ' +
  'basic beach begin being below bench birth black blade blame blank blind block blood board boost brain brand ' +
  'bread break brief bring broad brown build built buyer cable carry catch cause chain chair chart cheap check ' +
  'chest chief child civil claim class clean clear climb clock close cloud coach coast could count court cover ' +
  'crash cream crime cross crowd crown curve cycle daily dance death delay depth doubt dozen draft drama dream ' +
  'dress drink drive early earth eight elite empty enemy enjoy enter entry equal error event every exact exist ' +
  'extra faith false fault field fifth fifty fight final first floor focus force frame fresh front fruit funny ' +
  'giant given glass globe grace grade grand grant grass great green gross group guard guess guest guide happy ' +
  'heart heavy horse hotel house human ideal image index inner input issue joint judge known label large later ' +
  'laugh layer learn least leave legal level light limit local logic loose lower lucky lunch major maker march ' +
  'match maybe mayor media metal might minor model money month moral motor mount mouse mouth movie music never ' +
  'night noise north novel nurse occur ocean offer often order other outer owner paint panel paper party peace ' +
  'phase phone photo piece pilot pitch place plain plane plant plate point pound power press price pride prime ' +
  'print prior prize proof proud prove queen quick quiet quite radio raise range rapid ratio reach ready refer ' +
  'relax reply right rival river rough round route royal rural scale scene scope score sense serve seven shall ' +
  'shape share sharp sheet shelf shell shift shirt shock shoot short sight since sixth skill sleep slide small ' +
  'smart smile smoke solid solve sorry sound south space spare speak speed spend spent split sport staff stage ' +
  'stand start state steam steel stick still stock stone store storm story strip study stuff style sugar suite ' +
  'super sweet table taken taste teach thank theme there these thick thing think third those three throw tight ' +
  'tired title today topic total touch tough tower track trade train treat trend trial trust truth twice under ' +
  'union unity until upper upset urban usage usual valid value video visit vital voice waste watch water wheel ' +
  'where which while white whole whose woman world worry worth would write wrong yield young youth'
).split(' '));

export class Lexicon {
  private index = new Map<string, LexiconEntry[]>();
  /** Names longer than maxSpan tokens (population long labels): matched as whole phrases. */
  private phrases: { tokens: string[]; entries: LexiconEntry[] }[] = [];
  readonly maxSpan: number;

  constructor(entries: LexiconEntry[], maxSpan = 8) {
    this.maxSpan = maxSpan;
    for (const e of entries) {
      this.add(e);
      if (e.type === 'Location' || e.type === 'Nerve')
        for (const a of deriveAliases(e.name)) this.add({ ...e, name: a, isPreferred: false });
    }
  }

  add(e: LexiconEntry): void {
    this.wordSet = undefined;
    const policy = synonymPolicy(e.name, e.isPreferred, e.type);
    if (!policy) return;
    if (policy.caseSensitive) e = { ...e, caseSensitive: true };
    const toks = normalize(e.name);
    const key = toks.join(' ');
    if (!key) return;
    if (toks.length > this.maxSpan) {
      const p = this.phrases.find((x) => x.tokens.join(' ') === key);
      if (p) { if (!p.entries.some((x) => x.iri === e.iri)) p.entries.push(e); }
      else this.phrases.push({ tokens: toks, entries: [e] });
      return;
    }
    const list = this.index.get(key) ?? [];
    if (!list.some((x) => x.iri === e.iri && x.type === e.type)) list.push(e);
    this.index.set(key, list);
  }

  get size(): number { return this.index.size; }

  lookup(key: string): LexiconEntry[] | undefined { return this.index.get(key); }

  keys(): IterableIterator<string> { return this.index.keys(); }

  /** Every word used in a name (to tell a known word from a typo). */
  private wordSet?: Set<string>;
  hasWord(token: string): boolean {
    if (!this.wordSet) {
      this.wordSet = new Set<string>();
      for (const k of this.index.keys()) for (const w of k.split(' ')) this.wordSet.add(w);
      for (const p of this.phrases) for (const w of p.tokens) this.wordSet.add(w);
    }
    return this.wordSet.has(token);
  }

  /** Longest-first, non-overlapping exact span matching, then a fuzzy pass. */
  link(query: string): LinkResult {
    const tokens = normalize(query);
    const used = new Array(tokens.length).fill(false);
    const mentions: Mention[] = [];

    // Whole long phrases first (a pasted route sentence names one population).
    for (const p of this.phrases) {
      const n = p.tokens.length;
      for (let i = 0; i + n <= tokens.length; i++) {
        if (used.slice(i, i + n).some(Boolean)) continue;
        if (p.tokens.every((t, k) => tokens[i + k] === t)) {
          mentions.push({ span: p.tokens.join(' '), start: i, end: i + n, candidates: rank(p.entries), fuzzy: false });
          for (let k = i; k < i + n; k++) used[k] = true;
          break;
        }
      }
    }

    for (let len = Math.min(this.maxSpan, tokens.length); len >= 1; len--) {
      for (let i = 0; i + len <= tokens.length; i++) {
        if (used.slice(i, i + len).some(Boolean)) continue;
        const span = tokens.slice(i, i + len).join(' ');
        if (len === 1 && (NEVER_ALONE.has(span) || span.length < 2)) continue;
        const hits = this.index.get(span)?.filter((h) => !h.caseSensitive || sameCase(query, h.name));
        if (hits?.length) {
          mentions.push({ span, start: i, end: i + len, candidates: rank(hits), fuzzy: false });
          for (let k = i; k < i + len; k++) used[k] = true;
        }
      }
    }

    // Fuzzy pass on uncovered runs (typos like "myentric", "pelvik ganglion").
    for (let len = Math.min(4, tokens.length); len >= 1; len--) {
      for (let i = 0; i + len <= tokens.length; i++) {
        if (used.slice(i, i + len).some(Boolean)) continue;
        const span = tokens.slice(i, i + len).join(' ');
        if (span.length < 5 || (len === 1 && NEVER_ALONE.has(span))) continue;
        // fuzzy matching only over content words: "nerves is" must not become "nerve IX"
        if (tokens.slice(i, i + len).some((t) => t.length <= 2 || NEVER_ALONE.has(t))) continue;
        const best = this.fuzzy(span);
        if (best) {
          mentions.push({ span, start: i, end: i + len, candidates: rank(best), fuzzy: true });
          for (let k = i; k < i + len; k++) used[k] = true;
        }
      }
    }

    mentions.sort((a, b) => a.start - b.start);
    return { tokens, mentions, masked: mask(tokens, mentions) };
  }

  private fuzzy(span: string): LexiconEntry[] | undefined {
    let best: string | undefined;
    let bestSim = 0;
    for (const [key, entries] of this.index) {
      if (key.length < 6 || Math.abs(key.length - span.length) > 2) continue;
      if (key.replace(/\D/g, '') !== span.replace(/\D/g, '')) continue;   // typos never change numbers (gastint 1 ≠ gastint 10)
      if (entries.every((e) => e.caseSensitive)) continue;
      const sim = similarity(span, key);
      if (sim > bestSim) { bestSim = sim; best = key; }
    }
    return bestSim >= 0.85 && best ? this.index.get(best)!.filter((e) => !e.caseSensitive) : undefined;
  }
}

function sameCase(query: string, name: string): boolean {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^A-Za-z0-9])${esc}([^A-Za-z0-9]|$)`).test(query);
}

const TYPE_ORDER: EntityType[] = ['Population', 'Cell', 'Phenotype', 'Nerve', 'Location', 'Attribute', 'Species', 'Set'];

function rank(hits: LexiconEntry[]): LexiconEntry[] {
  return [...hits].sort((a, b) =>
    Number(b.onMap) - Number(a.onMap) ||
    Number(b.isPreferred) - Number(a.isPreferred) ||
    TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type));
}

export function mask(tokens: string[], mentions: Mention[]): string {
  const out: string[] = [];
  let i = 0;
  for (const m of [...mentions].sort((a, b) => a.start - b.start)) {
    while (i < m.start) out.push(tokens[i++]);
    out.push(`{${m.candidates[0].type.toUpperCase()}}`);
    i = m.end;
  }
  while (i < tokens.length) out.push(tokens[i++]);
  return out.join(' ');
}

/** Optimal-string-alignment similarity in [0,1]. */
export function similarity(a: string, b: string): number {
  const n = a.length, m = b.length;
  if (!n || !m) return 0;
  const d: number[][] = Array.from({ length: n + 1 }, (_, i) => [i, ...new Array(m).fill(0)]);
  for (let j = 1; j <= m; j++) d[0][j] = j;
  for (let i = 1; i <= n; i++)
    for (let j = 1; j <= m; j++) {
      const c = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + c);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  return 1 - d[n][m] / Math.max(n, m);
}

/** Damerau-Levenshtein distance (adjacent swaps count once), stopping early above `max`. */
export function editDistance(a: string, b: string, max = 2): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev2: number[] = [], prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let d = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, prev2[j - 2] + 1);
      cur.push(d);
      if (d < rowMin) rowMin = d;
    }
    if (rowMin > max) return max + 1;
    prev2 = prev; prev = cur;
  }
  return prev[b.length];
}
