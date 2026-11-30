/**
 * Precomputes a preview source for every song in mood_queue.json → data/previews.json.
 *
 *   npm run match              # resumable: every HTTP response is cached in scripts/.cache
 *   npm run match -- --offline # re-run the matching from the cache only (no network)
 *   npm run match -- --limit 20
 *
 * Per song, the first source that works wins:
 *  1. iTunes: Guessong's Apple catalog (server/data/catalog) is checked offline first and the
 *     hits are looked up in batches of 150; the rest go through the Search API, country=IL
 *     first, then US, title+artist and then title alone. A result is used only when
 *     acceptMatch() says it is the same recording and it has a preview.
 *  2. Spotify embed of the exact track, when Spotify's public oEmbed endpoint knows the track
 *     (it also gives the cover art). No credentials are used.
 *  3. Neither: the app shows an "open in Spotify" link.
 *
 * Apple documents "approximately 20 calls per minute" for the Search API
 * (https://performance-partners.apple.com/search-api), so calls are spaced 3.1 s apart and a
 * 403/429 backs off for a minute or more. Interrupt any time; the next run resumes.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { normalizeTitleLoose } from '../../shared/src/matching.ts';
import { acceptMatch, foldHebrewPunctuation, searchTitle, versionTags, type AliasGroups } from '../src/match.ts';
import type { PreviewEntry, PreviewMap, QueueSong } from '../src/types.ts';

const ROOT = resolve(import.meta.dirname, '..');
const GUESSONG = resolve(ROOT, '..');
const CACHE = join(ROOT, 'scripts/.cache');
const OUT = join(ROOT, 'data/previews.json');
const REPORT = join(ROOT, 'data/match_report.tsv');

const args = process.argv.slice(2);
const OFFLINE = args.includes('--offline');
const LIMIT = args.includes('--limit') ? Number(args[args.indexOf('--limit') + 1]) : Infinity;
const APPLE_GAP_MS = 3100;
const SPOTIFY_GAP_MS = 400;

interface ItunesResult {
  kind?: string;
  wrapperType?: string;
  trackId?: number;
  trackName?: string;
  artistName?: string;
  previewUrl?: string;
  artworkUrl100?: string;
}

interface Cached<T> {
  url: string;
  status: number;
  fetchedAt: string;
  body: T | null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);

function cachePath(kind: string, url: string) {
  return join(CACHE, kind, `${createHash('sha1').update(url).digest('hex')}.json`);
}

function readCache<T>(kind: string, url: string): Cached<T> | null {
  const p = cachePath(kind, url);
  if (!existsSync(p)) return null;
  return JSON.parse(readFileSync(p, 'utf8')) as Cached<T>;
}

function writeAtomic(path: string, data: string) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

const lastCall: Record<string, number> = {};
let appleCalls = 0;
let spotifyCalls = 0;

/** GET with per-host spacing, backoff on throttling, and a permanent on-disk cache. */
async function cachedGet<T>(kind: 'itunes' | 'oembed', url: string): Promise<Cached<T> | null> {
  const hit = readCache<T>(kind, url);
  if (hit) return hit;
  if (OFFLINE) return null;
  const gap = kind === 'itunes' ? APPLE_GAP_MS : SPOTIFY_GAP_MS;
  for (let attempt = 0; attempt < 6; attempt++) {
    const wait = (lastCall[kind] ?? 0) + gap - Date.now();
    if (wait > 0) await sleep(wait);
    lastCall[kind] = Date.now();
    if (kind === 'itunes') appleCalls++;
    else spotifyCalls++;
    let res: Response;
    try {
      res = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
    } catch (e) {
      log(`  network error (${(e as Error).message}), retrying`);
      await sleep(5_000 * (attempt + 1));
      continue;
    }
    if (res.status === 403 || res.status === 429 || res.status >= 500) {
      const backoff = 60_000 * (attempt + 1);
      log(`  ${kind} HTTP ${res.status}, backing off ${backoff / 1000}s`);
      await sleep(backoff);
      continue;
    }
    const body = res.ok ? ((await res.json()) as T) : null;
    const entry: Cached<T> = { url, status: res.status, fetchedAt: new Date().toISOString(), body };
    writeAtomic(cachePath(kind, url), JSON.stringify(entry));
    return entry;
  }
  log(`  giving up on ${url} for this run`);
  return null;
}

function itunesSearchUrl(term: string, country: string, limit: number) {
  const p = new URLSearchParams({ term, country, media: 'music', entity: 'song', limit: String(limit) });
  return `https://itunes.apple.com/search?${p}`;
}

function artwork600(url?: string) {
  return url ? url.replace(/\/\d+x\d+bb\./, '/600x600bb.') : null;
}

interface Pick {
  r: ItunesResult;
  score: number;
  country: string;
  via: string;
}

/** Same version tags on both sides: a live source got the live recording, not the studio one. */
function exactVersion(song: QueueSong, title: string): boolean {
  const a = versionTags(song.title);
  const b = versionTags(title);
  return a.size === b.size && [...a].every((t) => b.has(t));
}

function bestOf(song: QueueSong, results: ItunesResult[], country: string, via: string, aliases: AliasGroups): Pick | null {
  let best: Pick | null = null;
  results.forEach((r, rank) => {
    if (!r.trackId || !r.trackName || !r.artistName || !r.previewUrl) return;
    if (r.kind && r.kind !== 'song') return;
    const v = acceptMatch(song, { title: r.trackName, artist: r.artistName }, aliases);
    if (!v.ok) return;
    // Prefer the exact version, then the plainest title (no extra brackets), then Apple's ranking.
    const score = v.score + (exactVersion(song, r.trackName) ? 1 : 0) - r.trackName.length * 0.001 - rank * 0.0001;
    if (!best || score > best.score) best = { r, score, country, via };
  });
  return best;
}

interface CatalogFile {
  tracks: [id: string, title: string, artist: string, rank: number][];
}

function loadCatalogIndex(country: string): Map<string, { id: string; title: string; artist: string }[]> {
  const index = new Map<string, { id: string; title: string; artist: string }[]>();
  const p = join(GUESSONG, `server/data/catalog/apple-${country}.json`);
  if (!existsSync(p)) return index;
  const file = JSON.parse(readFileSync(p, 'utf8')) as CatalogFile;
  for (const [id, title, artist] of file.tracks) {
    const key = normalizeTitleLoose(foldHebrewPunctuation(title));
    const list = index.get(key) ?? [];
    list.push({ id, title, artist });
    index.set(key, list);
  }
  return index;
}

async function lookupBatch(ids: string[], country: string): Promise<Map<string, ItunesResult>> {
  const out = new Map<string, ItunesResult>();
  const sorted = [...new Set(ids)].sort();
  for (let k = 0; k < sorted.length; k += 150) {
    const chunk = sorted.slice(k, k + 150);
    const url = `https://itunes.apple.com/lookup?${new URLSearchParams({ id: chunk.join(','), entity: 'song', country })}`;
    const res = await cachedGet<{ results?: ItunesResult[] }>('itunes', url);
    for (const r of res?.body?.results ?? []) if (r.trackId) out.set(String(r.trackId), r);
  }
  return out;
}

interface OEmbed {
  title?: string;
  thumbnail_url?: string;
}

async function main() {
  const queue = (JSON.parse(readFileSync(join(ROOT, 'mood_queue.json'), 'utf8')) as QueueSong[]).slice(0, LIMIT);
  // Guessong's spellings plus a few translated band names seen in this queue's results.
  const aliases: AliasGroups = [join(GUESSONG, 'server/data/catalog/aliases.json'), join(ROOT, 'data/artist_aliases.json')].flatMap((f) =>
    existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as { artists: string[][] }).artists : [],
  );
  log(`${queue.length} songs, ${aliases.length} alias groups${OFFLINE ? ', offline' : ''}`);

  const picks = new Map<number, Pick>();

  // 1a. Guessong's Apple catalog: candidates by exact (loose) title, verified with acceptMatch,
  //     then fetched in batches to get current preview URLs.
  for (const country of ['IL', 'US']) {
    const index = loadCatalogIndex(country);
    const wanted = new Map<number, string[]>();
    for (const song of queue) {
      if (picks.has(song.i)) continue;
      const cands = index.get(normalizeTitleLoose(foldHebrewPunctuation(song.title))) ?? [];
      const ok = cands.filter((c) => acceptMatch(song, { title: c.title, artist: c.artist }, aliases).ok).map((c) => c.id);
      if (ok.length) wanted.set(song.i, ok);
    }
    if (!wanted.size) continue;
    const found = await lookupBatch([...wanted.values()].flat(), country);
    for (const song of queue) {
      const ids = wanted.get(song.i);
      if (!ids) continue;
      const p = bestOf(song, ids.map((id) => found.get(id)).filter((r): r is ItunesResult => !!r), country, 'catalog', aliases);
      if (p) picks.set(song.i, p);
    }
    log(`catalog ${country}: ${wanted.size} candidates, ${picks.size} matched so far`);
  }

  const entries: PreviewMap = {};
  const report: string[] = ['i\tsource\tvia\tcountry\tspotify_title\tspotify_artists\tapple_title\tapple_artist\tapple_id'];

  const flush = () => {
    writeAtomic(OUT, `${JSON.stringify(entries, null, 0).replace(/},"/g, '},\n"')}\n`);
    writeAtomic(REPORT, `${report.join('\n')}\n`);
  };

  // 1b. Search API, then 2./3. Spotify oEmbed for what is left.
  let n = 0;
  for (const song of queue) {
    n++;
    let pick = picks.get(song.i) ?? null;
    const title = searchTitle(song.title);
    const plans: [country: string, term: string, limit: number, via: string][] = [
      ['IL', `${title} ${song.artists[0] ?? ''}`.trim(), 25, 'IL title+artist'],
      ['IL', title, 50, 'IL title'],
      ['US', `${title} ${song.artists[0] ?? ''}`.trim(), 25, 'US title+artist'],
      ['US', title, 50, 'US title'],
    ];
    // Stop at the first exact recording. A live source matched to a studio take keeps looking
    // for the live recording and falls back to the studio take only if there is none.
    for (const [country, term, limit, via] of plans) {
      if (pick && exactVersion(song, pick.r.trackName!)) break;
      const res = await cachedGet<{ results?: ItunesResult[] }>('itunes', itunesSearchUrl(term, country, limit));
      if (!res?.body) continue;
      const p = bestOf(song, res.body.results ?? [], country, via, aliases);
      if (p && (!pick || p.score > pick.score)) pick = p;
    }

    let entry: PreviewEntry;
    if (pick) {
      entry = { s: 'itunes', url: pick.r.previewUrl!, art: artwork600(pick.r.artworkUrl100), id: pick.r.trackId! };
      report.push([song.i, 'itunes', pick.via, pick.country, song.title, song.artists.join(', '), pick.r.trackName, pick.r.artistName, pick.r.trackId].join('\t'));
    } else {
      const track = `https://open.spotify.com/track/${song.spotifyId}`;
      const res = await cachedGet<OEmbed>('oembed', `https://open.spotify.com/oembed?url=${encodeURIComponent(track)}`);
      const gone = res !== null && (res.status === 404 || res.status === 400);
      entry = gone ? { s: 'none' } : { s: 'spotify', art: res?.body?.thumbnail_url ?? null };
      report.push([song.i, entry.s, gone ? 'oembed 404' : 'embed', '', song.title, song.artists.join(', '), res?.body?.title ?? '', '', ''].join('\t'));
    }
    entries[String(song.i)] = entry;
    log(`[${n}/${queue.length}] ${song.i} ${entry.s}${pick ? ` (${pick.via})` : ''} — ${song.title} / ${song.artists[0]}`);
    if (n % 20 === 0) flush();
  }
  flush();

  const counts = { itunes: 0, spotify: 0, none: 0 };
  for (const e of Object.values(entries)) counts[e.s]++;
  log(`done: ${JSON.stringify(counts)}; HTTP calls this run: apple ${appleCalls}, spotify ${spotifyCalls}`);
  log(`wrote ${OUT} and ${REPORT}`);
}

await main();
