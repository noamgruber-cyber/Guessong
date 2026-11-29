import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { artistTokens, normalizeArtist, normalizeTitle, type SearchResultDTO } from '@guessong/shared';

/** data/catalog/<provider>-<storefront>.json, written by `npm run build-catalog`. */
export interface CatalogFile {
  version: 1;
  storefront: string;
  builtAt: string;
  /** [id, title, artist, rank within the artist's songs (1 = most popular)] */
  tracks: [string, string, string, number][];
}

interface Entry {
  id: string;
  title: string;
  artist: string;
  titleWords: string[];
  artistWords: string[];
  /**
   * The whole credit, each credited artist with a name of two words or more, and other
   * spellings: ["arik einstein", "אריק איינשטיין", …]. One-word parts are kept apart
   * (see singleNames): splitting "Earth, Wind & Fire" must not credit an artist "Fire".
   */
  artistNames: string[];
  /** One-word credited names ("prince" in "Prince & The Revolution"). */
  singleNames: string[];
  /** The whole credit when it's a single artist, in each spelling; empty for duets. */
  soloNames: string[];
  normTitle: string;
  key: string;
  rank: number;
  side: boolean;
}

const NEUTRAL_RANK = 25;
/** Live takes, medleys and remixes stay findable but rank below the studio song. */
const SIDE_VERSION = /\b(live|unplugged|medley|remix|karaoke|instrumental|acoustic)\b|מחרוזת|בהופעה|לייב|רמיקס/i;

/** Groups of spellings for the same artist (data/catalog/aliases.json). */
type AliasGroups = string[][];

function aliasNames(artist: string, groups: AliasGroups): string[] {
  if (!groups.length) return [];
  const hay = ` ${normalizeTitle(artist)} `;
  return groups.filter((g) => g.some((name) => hay.includes(` ${name} `))).flat();
}

function solo(artist: string, groups: AliasGroups): string[] {
  const tokens = artistTokens([artist]);
  if (tokens.size !== 1) return [];
  const full = normalizeTitle(artist);
  const group = groups.find((g) => g.includes(full)) ?? [];
  return [...new Set([...tokens, ...group.map((name) => name.replace(/^the /, ''))])];
}

function splitNames(artist: string, aliasList: string[]): Pick<Entry, 'artistNames' | 'singleNames'> {
  const full = normalizeArtist(artist);
  const parts = [...artistTokens([artist])].filter((t) => t !== full);
  return {
    artistNames: [...new Set([full, ...parts.filter((t) => t.includes(' ')), ...aliasList.map((name) => name.replace(/^the /, ''))])].filter(Boolean),
    singleNames: parts.filter((t) => !t.includes(' ')),
  };
}

function makeEntry(id: string, title: string, artist: string, rank: number, aliases: AliasGroups = []): Entry {
  const normTitle = normalizeTitle(title);
  const artistWords = normalizeTitle(artist).split(' ').filter(Boolean);
  const aliasList = aliasNames(artist, aliases);
  return {
    id,
    title,
    artist,
    titleWords: normTitle.split(' ').filter(Boolean),
    // Other spellings of the artist's name ("Noa Kirel" / "נועה קירל") match too.
    artistWords: [...new Set([...artistWords, ...aliasList.flatMap((name) => name.split(' '))])],
    ...splitNames(artist, aliasList),
    soloNames: solo(artist, aliases),
    normTitle,
    key: `${normTitle}|${normalizeArtist(artist)}`,
    rank,
    side: SIDE_VERSION.test(title),
  };
}

function wordScore(q: string, words: string[], exact: number, prefix: number): number {
  let best = 0;
  for (const w of words) {
    if (w === q) return exact;
    if (w.startsWith(q)) best = prefix;
  }
  return best;
}

/**
 * Local autocomplete over a large static catalog (tens of thousands of songs by
 * the curated playlists' artists and the current charts) plus every track the
 * server has seen. Used when the live search API is throttled, and to pad thin
 * live results.
 *
 * Ranking is text relevance plus the song's popularity within its artist's
 * catalog. Membership in a playlist plays no part, so the suggestions don't
 * give the answer away.
 */
export class CatalogIndex {
  private byStorefront = new Map<string, Entry[]>();
  private extra = new Map<string, Entry>();
  private byId = new Map<string, Entry>();
  private aliases: AliasGroups = [];
  /** Names that are an artist on their own somewhere in the static catalog. */
  private soloArtists = new Set<string>();

  /** Spellings that should find the same artist, e.g. [["Noa Kirel", "נועה קירל"]]. */
  setAliases(groups: string[][]) {
    this.aliases = groups.map((g) => g.map((name) => normalizeTitle(name)).filter(Boolean)).filter((g) => g.length > 1);
  }

  static load(dataDir: string, provider: string): CatalogIndex {
    const index = new CatalogIndex();
    const dir = resolve(dataDir, 'catalog');
    if (!existsSync(dir)) return index;
    const aliasFile = resolve(dir, 'aliases.json');
    if (existsSync(aliasFile)) index.setAliases((JSON.parse(readFileSync(aliasFile, 'utf8')) as { artists: string[][] }).artists);
    for (const name of readdirSync(dir)) {
      if (!name.startsWith(`${provider}-`) || !name.endsWith('.json')) continue;
      const file = JSON.parse(readFileSync(resolve(dir, name), 'utf8')) as CatalogFile;
      index.addFile(file);
    }
    return index;
  }

  addFile(file: CatalogFile) {
    const entries = file.tracks.map(([id, title, artist, rank]) => makeEntry(id, title, artist, rank, this.aliases));
    this.byStorefront.set(file.storefront, [...(this.byStorefront.get(file.storefront) ?? []), ...entries]);
    for (const e of entries) {
      if (!this.byId.has(e.id)) this.byId.set(e.id, e);
      for (const name of e.soloNames) this.soloArtists.add(name);
    }
  }

  /** Index a track the server knows about (any storefront). */
  addTrack(id: string, title: string, artists: string[]) {
    if (this.byId.has(id)) return;
    const e = makeEntry(id, title, artists.join(', '), NEUTRAL_RANK, this.aliases);
    this.extra.set(id, e);
    this.byId.set(id, e);
  }

  /** Other spellings of an artist's name from aliases.json ("Idan Raichel" → "עידן רייכל"). */
  spellings(artist: string): string[] {
    const own = normalizeTitle(artist);
    return [...new Set(aliasNames(artist, this.aliases))].filter((name) => name !== own);
  }

  get size() {
    let n = this.extra.size;
    for (const list of this.byStorefront.values()) n += list.length;
    return n;
  }

  get(id: string): { id: string; title: string; artist: string } | undefined {
    const e = this.byId.get(id);
    return e && { id: e.id, title: e.title, artist: e.artist };
  }

  /**
   * The best-known songs of an artist whose name the query spells out: "brotherhood"
   * finds Brotherhood of Man, "taylor" finds Taylor Swift. The query must be at least
   * half the name, so a short word doesn't pull in every artist that starts with it.
   * Only the static catalog is used: tracks the server has seen include the playlists'
   * own songs, which mustn't surface just because their artist was typed.
   */
  artistSongs(query: string, storefront: string, limit: number): SearchResultDTO[] {
    const q = normalizeArtist(query);
    if (q.length < 3) return [];
    const fits = (n: string) => n === q || (n.startsWith(q) && q.length / n.length >= 0.5);
    const hits: Entry[] = [];
    // A one-word part of a credit counts when it's an artist in its own right:
    // "prince" finds "Prince & The Revolution", "fire" doesn't find Earth, Wind & Fire.
    const named = (e: Entry) => e.artistNames.some(fits) || e.singleNames.some((n) => fits(n) && this.soloArtists.has(n));
    for (const e of this.byStorefront.get(storefront) ?? []) if (!e.side && named(e)) hits.push(e);
    // The artist on their own first, then duets; most popular first within each.
    const level = (e: Entry) => (e.soloNames.includes(q) ? 0 : e.soloNames.some(fits) ? 1 : e.artistNames.includes(q) || e.singleNames.includes(q) ? 2 : 3);
    hits.sort((a, b) => level(a) - level(b) || a.rank - b.rank);
    const seen = new Set<string>();
    const out: SearchResultDTO[] = [];
    for (const e of hits) {
      if (seen.has(e.key)) continue;
      seen.add(e.key);
      out.push({ id: e.id, title: e.title, artist: e.artist });
      if (out.length >= limit) break;
    }
    return out;
  }

  search(query: string, storefront: string, limit: number): SearchResultDTO[] {
    const normQuery = normalizeTitle(query);
    const qWords = normQuery.split(' ').filter(Boolean).slice(0, 6);
    if (!qWords.length) return [];

    const scored: { e: Entry; s: number }[] = [];
    const consider = (e: Entry) => {
      let s = 0;
      for (const q of qWords) {
        const t = wordScore(q, e.titleWords, 3, 2);
        const a = wordScore(q, e.artistWords, 1.5, 1);
        if (!t && !a) return;
        s += Math.max(t, a);
      }
      if (e.normTitle === normQuery) s += 3;
      else if (e.normTitle.startsWith(normQuery)) s += 2;
      s += ((50 - Math.min(e.rank, 50)) / 50) * 1.5;
      if (e.side) s -= 2.5;
      scored.push({ e, s });
    };
    for (const e of this.byStorefront.get(storefront) ?? []) consider(e);
    for (const e of this.extra.values()) consider(e);

    scored.sort((a, b) => b.s - a.s);
    const seen = new Set<string>();
    const out: SearchResultDTO[] = [];
    for (const { e } of scored) {
      if (seen.has(e.key)) continue;
      seen.add(e.key);
      out.push({ id: e.id, title: e.title, artist: e.artist });
      if (out.length >= limit) break;
    }
    return out;
  }
}
