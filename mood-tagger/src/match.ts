/**
 * Decides whether an iTunes search result is the same recording as a Spotify track.
 * Used by scripts/match-previews.ts; the app itself only reads the precomputed result.
 *
 * Built on Guessong's canonical matcher (shared/src/matching.ts) with three additions
 * for this job:
 *  - version tags must agree: never accept a remix, live take, karaoke or cover for
 *    the studio track shown (a live source may still use the studio recording);
 *  - Hebrew ↔ Latin names: Apple's Israeli store often spells Israeli artists in
 *    Latin letters ("Ran Danker") while Spotify uses Hebrew ("רן דנקר");
 *  - Hebrew punctuation (geresh ׳, gershayim ״, maqaf ־) is folded first.
 */
import { artistTokens, artistsOverlap, normalizeArtist, normalizeTitle, normalizeTitleLoose, titlesMatch } from '../../shared/src/matching.ts';
import { isHebrew, strongUnitCount, translitNameSimilarity } from './translit.ts';

export interface SourceTrack {
  title: string;
  artists: readonly string[];
}

export interface Candidate {
  title: string;
  /** Apple's combined credit, e.g. "Ran Danker & Eli Matana". */
  artist: string;
}

export type AliasGroups = readonly (readonly string[])[];

export interface MatchVerdict {
  ok: boolean;
  /** Higher is better; only meaningful when ok. */
  score: number;
  why: string;
}

/** Minimum per-word transliteration similarity for a Hebrew/Latin name pair. */
export const TRANSLIT_THRESHOLD = 0.8;

/** Version words that change how a recording sounds. */
const VERSION_TAGS: [tag: string, re: RegExp][] = [
  ['remix', /\b(?:re-?mix(?:ed)?|rmx|mix|dub|bootleg|flip|vip)\b|רמיקס|מיקס/iu],
  ['live', /\b(?:live|concert|unplugged|mtv)\b|הופעה|לייב|הקלטה חיה|(?:^|[\s([-])חי(?=$|[\s)\]-])/iu],
  ['acoustic', /\b(?:acoustic|piano version|stripped)\b|אקוסטי/iu],
  ['instrumental', /\b(?:instrumental|karaoke|playback|backing track)\b|קריוקי|פלייבק|אינסטרומנטל/iu],
  ['speed', /\b(?:sped up|speed up|slowed|reverb|nightcore|8d)\b/iu],
  ['cover', /\b(?:cover|tribute)\b|קאבר/iu],
  ['acapella', /\b(?:a ?cappella|acapella|vocals only)\b|א ?קפלה/iu],
  ['medley', /\b(?:medley|mashup|mash-up)\b|מחרוזת|מאשאפ/iu],
  ['extended', /\b(?:extended|club)\b/iu],
];

/** Hebrew punctuation to its ASCII form, so "ג׳ירפות" and "ג'ירפות" compare equal. */
export function foldHebrewPunctuation(s: string): string {
  return s.replace(/[׳]/g, "'").replace(/[״]/g, '"').replace(/[־]/g, '-');
}

/** Version tags found anywhere in a title ("… (Eli Matana Remix Radio Edit)" → {remix}). */
export function versionTags(title: string): Set<string> {
  const t = foldHebrewPunctuation(title);
  const out = new Set<string>();
  for (const [tag, re] of VERSION_TAGS) if (re.test(t)) out.add(tag);
  return out;
}

/** An orchestra/choir credit means a different arrangement ("… & The Israel Symphony Orchestra"). */
const ORCHESTRAL_RE = /orchestra|symphon|philharmon|תזמורת|פילהרמונ|סימפונ|מקהלת/iu;

function versionsCompatible(src: string, cand: string): boolean {
  const s = versionTags(src);
  const c = versionTags(cand);
  for (const tag of c) if (!s.has(tag)) return false; // never play a remix/live/cover for the original
  for (const tag of s) if (!c.has(tag) && tag !== 'live') return false; // a live source may use the studio take
  return true;
}

function nameTokens(names: readonly string[]): string[] {
  return [...artistTokens(names.map(foldHebrewPunctuation))];
}

const CREDIT_SPLIT_RE = /\s*(?:,|&|\+|\/|;|\s+feat\.?\s+|\s+ft\.?\s+|\s+featuring\s+|\s+with\s+|\s+x\s+|\s+and\s+|\s+vs\.?\s+)\s*/iu;

/**
 * Each credited name as written (punctuation kept: a geresh changes the sound), plus runs of
 * neighbouring names, so "דולי ופן" can meet "Doli & Penn" inside "Doli & Penn & Idan Raichel".
 */
function rawNames(names: readonly string[]): string[] {
  const out = new Set<string>();
  for (const n of names) {
    const f = foldHebrewPunctuation(n).trim();
    if (f) out.add(f);
    const parts = f
      .split(CREDIT_SPLIT_RE)
      .map((p) => p.trim())
      .filter(Boolean);
    for (let i = 0; i < parts.length; i++) for (let j = i + 1; j <= Math.min(parts.length, i + 3); j++) out.add(parts.slice(i, j).join(' '));
  }
  return [...out];
}

/** Score 0 = no match, 1 = exact/alias, 0.8–1 = transliteration. */
export function artistMatchScore(source: readonly string[], candidateCredit: string, aliases: AliasGroups = []): number {
  const cand = [foldHebrewPunctuation(candidateCredit)];
  const src = source.map(foldHebrewPunctuation);
  if (artistsOverlap(src, cand)) return 1;
  const srcTokens = nameTokens(src);
  const candTokens = nameTokens(cand);
  // "ChinChin" / "Chin Chin"
  const squash = (t: string) => t.replace(/\s+/g, '');
  if (srcTokens.some((a) => squash(a).length >= 4 && candTokens.some((b) => squash(a) === squash(b)))) return 1;
  const normAliases = aliases.map((g) => g.map((n) => normalizeArtist(foldHebrewPunctuation(n))));
  for (const g of normAliases) {
    if (srcTokens.some((t) => g.includes(t)) && candTokens.some((t) => g.includes(t))) return 1;
  }
  let best = 0;
  for (const a of rawNames(src)) {
    for (const b of rawNames(cand)) {
      const ha = isHebrew(a);
      if (ha === isHebrew(b)) continue; // same script was already compared above
      const sim = ha ? translitNameSimilarity(a, b) : translitNameSimilarity(b, a);
      if (sim >= TRANSLIT_THRESHOLD) best = Math.max(best, sim);
    }
  }
  return best;
}

/**
 * Removes "(feat. …)" credits including any brackets nested inside them, which the edition
 * stripper can't see past: "מיליונים (feat. Moni Moshonov (מוני מושונוב), …)" → "מיליונים".
 * Whatever follows the credit stays: "שמש תיכנס (feat. Eden Hason) [גלגלייב]" keeps [גלגלייב].
 */
function dropFeatCredits(title: string): string {
  const open = /[([](?:feat\.?|ft\.?|featuring|with)\s/iu;
  let t = title;
  for (let m = open.exec(t); m; m = open.exec(t)) {
    let depth = 0;
    let end = t.length;
    for (let k = m.index; k < t.length; k++) {
      if (t[k] === '(' || t[k] === '[') depth++;
      else if ((t[k] === ')' || t[k] === ']') && --depth === 0) {
        end = k + 1;
        break;
      }
    }
    t = `${t.slice(0, m.index)} ${t.slice(end)}`.replace(/\s+/g, ' ').trim();
  }
  return t || title;
}

/** Hebrew without inner vowel letters (ktiv haser), so "גניבה" and "גנבה" compare equal. */
function haser(title: string): string {
  return normalizeTitleLoose(title)
    .split(' ')
    .map((w) => (isHebrew(w) && w.length > 2 ? w[0] + w.slice(1, -1).replace(/[וי]/g, '') + w.slice(-1) : w))
    .join(' ');
}

/**
 * Score 0 = no match, 1 = identical once edition tags are gone, 0.9–0.97 = close,
 * below 0.85 = needs a certain artist (Hebrew spelling variant, transliterated title).
 */
export function titleMatchScore(sourceTitle: string, candidateTitle: string): number {
  const a = dropFeatCredits(foldHebrewPunctuation(sourceTitle));
  const b = dropFeatCredits(foldHebrewPunctuation(candidateTitle));
  if (normalizeTitle(a) === normalizeTitle(b)) return 1;
  if (normalizeTitleLoose(a) === normalizeTitleLoose(b)) return 0.97;
  if (titlesMatch(a, b)) return 0.9;
  const la = normalizeTitleLoose(a);
  const lb = normalizeTitleLoose(b);
  if (isHebrew(la) && isHebrew(lb)) {
    const ha = haser(a);
    if (ha === haser(b) && ha.replace(/ /g, '').length >= 3) return 0.84;
    return 0;
  }
  if (isHebrew(la) !== isHebrew(lb)) {
    const heb = isHebrew(la) ? la : lb;
    const sim = translitNameSimilarity(heb, isHebrew(la) ? lb : la);
    // One short word is too easy to hit by chance: it needs a perfect skeleton match.
    const longEnough = heb.split(' ').length >= 2 || heb.length >= 5;
    if ((sim >= 0.85 && longEnough) || (sim === 1 && strongUnitCount(heb) >= 2)) return 0.8;
  }
  return 0;
}

/**
 * The match-acceptance rule: same title (edition noise ignored), compatible version
 * tags, and at least one shared artist. Anything else is rejected, so the app never
 * plays a different song than the one it shows.
 */
export function acceptMatch(source: SourceTrack, cand: Candidate, aliases: AliasGroups = []): MatchVerdict {
  if (!versionsCompatible(source.title, cand.title)) return { ok: false, score: 0, why: 'version' };
  const srcText = `${source.title} ${source.artists.join(' ')}`;
  if (ORCHESTRAL_RE.test(`${cand.title} ${cand.artist}`) && !ORCHESTRAL_RE.test(srcText)) return { ok: false, score: 0, why: 'version' };
  const t = titleMatchScore(source.title, cand.title);
  if (t === 0) return { ok: false, score: 0, why: 'title' };
  const a = artistMatchScore(source.artists, cand.artist, aliases);
  if (a === 0) return { ok: false, score: 0, why: 'artist' };
  // The main artist must be on it too: a guest's own recording, or the original a live duet
  // covered, is a different recording ("חלליות" by Hanan Ben Ari & Berry Sakharof ≠ Berry's solo).
  if (source.artists.length > 1 && artistMatchScore(source.artists.slice(0, 1), cand.artist, aliases) === 0) {
    return { ok: false, score: 0, why: 'primary' };
  }
  // A cross-script title needs an exact-or-alias artist to back it up.
  if (t < 0.85 && a < 1) return { ok: false, score: 0, why: 'weak' };
  return { ok: true, score: t * 2 + a, why: t === 1 && a === 1 ? 'exact' : 'close' };
}

/** The search term for a track: title without edition/bracket noise, then the first artist. */
export function searchTitle(title: string): string {
  const folded = foldHebrewPunctuation(title);
  const clean = folded
    .replace(/\s*[([][^)\]]*[)\]]/g, ' ')
    .replace(/\s+[-–—]\s+.*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  return clean || folded.trim();
}
