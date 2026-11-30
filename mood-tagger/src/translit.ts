/**
 * Compares a Hebrew name with a Latin transliteration of it ("משינה" / "Mashina").
 *
 * Apple's Israeli store lists many Israeli artists in Latin letters while Spotify
 * lists them in Hebrew, so plain string comparison can't tell "רן דנקר" from
 * "Ran Danker". Both sides are turned into sound units and aligned with an edit
 * distance in which vowel-like letters (Hebrew א ה ו י ע ח, Latin vowels and h)
 * can be skipped for free, because transliterations add or drop them freely.
 */

interface HebUnit {
  /** Latin tokens this letter may be written as. */
  opts: readonly string[];
  /** May be dropped in a transliteration at no cost. */
  weak: boolean;
}

const HEB: Record<string, HebUnit> = {
  א: { opts: ['a', 'e', 'i', 'o', 'u'], weak: true },
  ב: { opts: ['b', 'v'], weak: false },
  ג: { opts: ['g'], weak: false },
  ד: { opts: ['d'], weak: false },
  ה: { opts: ['h', 'a', 'e'], weak: true },
  ו: { opts: ['v', 'w', 'o', 'u'], weak: true },
  ז: { opts: ['z', 's', 'zh'], weak: false },
  ח: { opts: ['h', 'ch', 'kh', 'k'], weak: true },
  ט: { opts: ['t'], weak: false },
  י: { opts: ['y', 'i', 'e', 'j'], weak: true },
  כ: { opts: ['k', 'ch', 'kh', 'c', 'q'], weak: false },
  ך: { opts: ['k', 'ch', 'kh', 'c', 'q'], weak: false },
  ל: { opts: ['l'], weak: false },
  מ: { opts: ['m'], weak: false },
  ם: { opts: ['m'], weak: false },
  נ: { opts: ['n'], weak: false },
  ן: { opts: ['n'], weak: false },
  ס: { opts: ['s', 'c', 'z'], weak: false },
  ע: { opts: ['a', 'e', 'o', 'i', 'u'], weak: true },
  פ: { opts: ['p', 'f', 'ph'], weak: false },
  ף: { opts: ['p', 'f', 'ph'], weak: false },
  צ: { opts: ['tz', 'ts', 'z', 'c', 's'], weak: false },
  ץ: { opts: ['tz', 'ts', 'z', 'c', 's'], weak: false },
  ק: { opts: ['k', 'q', 'c', 'ck'], weak: false },
  ר: { opts: ['r'], weak: false },
  ש: { opts: ['sh', 's'], weak: false },
  ת: { opts: ['t', 'th', 's'], weak: false },
};

/** Letter + geresh: ג׳ (j), ז׳ (zh), צ׳ (ch), ת׳ (th). */
const GERESH: Record<string, HebUnit> = {
  ג: { opts: ['j', 'g', 'dj'], weak: false },
  ז: { opts: ['zh', 'j', 'z', 'g'], weak: false },
  צ: { opts: ['ch', 'tch', 'tsh', 'c'], weak: false },
  ת: { opts: ['th', 't'], weak: false },
};

const GERESH_MARKS = new Set(["'", '׳', '’', '`', '´']);

export const HEBREW_RE = /[א-ת]/;
export const LATIN_RE = /[a-z]/i;

export function isHebrew(s: string): boolean {
  return HEBREW_RE.test(s);
}

interface Unit {
  key: string;
  opts?: readonly string[];
  weak: boolean;
}

/** Hebrew text → letter units (niqqud, spaces and punctuation dropped; digits kept). */
export function hebrewUnits(s: string): Unit[] {
  const chars = Array.from(s.normalize('NFD').replace(/\p{M}+/gu, ''));
  const out: Unit[] = [];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (/\d/.test(ch)) {
      out.push({ key: ch, opts: [ch], weak: false });
      continue;
    }
    const base = HEB[ch];
    if (!base) continue;
    const g = GERESH[ch];
    if (g && GERESH_MARKS.has(chars[i + 1] ?? '')) {
      out.push({ key: ch + "'", ...g });
      i++;
      continue;
    }
    // Doubled ו / י are one letter: וו is the consonant v, יי usually a diphthong (ג'יין = Jane).
    const prev = out[out.length - 1];
    if (prev && prev.key === ch && (ch === 'ו' || ch === 'י')) {
      if (ch === 'ו') prev.weak = false;
      continue;
    }
    out.push({ key: ch, ...base });
  }
  return out;
}

const LATIN_DIGRAPHS = ['tch', 'tsh', 'sch', 'sh', 'ch', 'kh', 'tz', 'ts', 'zh', 'ph', 'th', 'ck', 'dj'];
const LATIN_WEAK = new Set(['a', 'e', 'i', 'o', 'u', 'y', 'h', 'w']);

/** Latin text → sound tokens ("Shlomo Artzi" → sh l o m o a r tz i). Doubled letters collapse. */
export function latinUnits(s: string): Unit[] {
  const t = s
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    // French silent x (Bordeaux).
    .replace(/(?<=[aeo]u)x$/, '');
  const out: Unit[] = [];
  let i = 0;
  while (i < t.length) {
    let tok = t[i];
    for (const d of LATIN_DIGRAPHS) {
      if (t.startsWith(d, i)) {
        tok = d === 'sch' ? 'sh' : d;
        i += d.length - 1;
        break;
      }
    }
    i++;
    // "x" is two sounds: Ethnix = אתניקס.
    for (const part of tok === 'x' ? ['k', 's'] : [tok]) {
      const prev = out[out.length - 1];
      if (prev && prev.key === part) continue;
      out.push({ key: part, weak: LATIN_WEAK.has(part) });
    }
  }
  return out;
}

/**
 * 1 = the Latin text is a plausible transliteration of the Hebrew text, 0 = unrelated.
 * Cost of the cheapest alignment divided by the number of strong (consonant) units.
 */
export function translitSimilarity(hebrew: string, latin: string): number {
  const h = hebrewUnits(hebrew);
  const l = latinUnits(latin);
  const strongH = h.filter((u) => !u.weak).length;
  const strongL = l.filter((u) => !u.weak).length;
  const denom = Math.max(strongH, strongL, 1);
  if (h.length === 0 || l.length === 0) return 0;
  // dp[i][j] = cost of aligning h[0..i) with l[0..j)
  let prev = new Array<number>(l.length + 1);
  let cur = new Array<number>(l.length + 1);
  prev[0] = 0;
  for (let j = 1; j <= l.length; j++) prev[j] = prev[j - 1] + (l[j - 1].weak ? 0 : 1);
  for (let i = 1; i <= h.length; i++) {
    const hu = h[i - 1];
    const skipH = hu.weak ? 0 : 1;
    cur[0] = prev[0] + skipH;
    for (let j = 1; j <= l.length; j++) {
      const lu = l[j - 1];
      const matches = hu.opts!.includes(lu.key);
      // A weak Hebrew letter written as a consonant it can't stand for costs 1, like any mismatch.
      const sub = prev[j - 1] + (matches ? 0 : hu.weak && lu.weak ? 0 : 1);
      cur[j] = Math.min(sub, prev[j] + skipH, cur[j - 1] + (lu.weak ? 0 : 1));
    }
    [prev, cur] = [cur, prev];
  }
  return Math.max(0, 1 - prev[l.length] / denom);
}

/** Number of consonant units: short names need an exact skeleton match. */
export function strongUnitCount(s: string): number {
  return (isHebrew(s) ? hebrewUnits(s) : latinUnits(s)).filter((u) => !u.weak).length;
}

function words(s: string): string[] {
  return s
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/[׳’`´']/g, "'")
    .split(/[^\p{L}\p{N}']+/u)
    .map((w) => w.replace(/^'+|'+$/g, ''))
    // Articles and conjunctions come and go in transliterations ("דה וויס" = "The Voice", "Amir Ve Ben" = "אמיר ובן").
    .filter((w) => w && !/^(the|and|ve|va|דה)$/i.test(w));
}

/**
 * Word-by-word transliteration similarity of two names: the smallest per-word score,
 * 0 when the word counts differ. Whole-name alignment lets one good surname carry an
 * unrelated first name ("יהודית רביץ" ≈ "Danny Robas"); word by word it can't.
 */
export function translitNameSimilarity(hebrew: string, latin: string): number {
  const hw = words(hebrew);
  const lw = words(latin);
  if (hw.length === 0 || hw.length !== lw.length) return 0;
  let min = 1;
  for (let k = 0; k < hw.length; k++) min = Math.min(min, translitSimilarity(hw[k], lw[k]));
  return min;
}
