/** Mood codes in button order. The export sorts codes in this order too. */
export const MOODS = [
  { code: 'P', label: 'מסיבה ורחבה' },
  { code: 'F', label: 'חפלה' },
  { code: 'C', label: 'לצעוק באוטו' },
  { code: 'W', label: 'אימון ואנרגיה' },
  { code: 'H', label: 'שמח ומרים' },
  { code: 'N', label: 'נעים וחמים' },
  { code: 'R', label: 'רגוע ושקט' },
  { code: 'O', label: 'פוקוס ולימודים' },
  { code: 'S', label: 'עצוב' },
  { code: 'E', label: 'מרגש' },
  { code: 'L', label: 'שירי אהבה' },
] as const;

export type MoodCode = (typeof MOODS)[number]['code'];

const ORDER = MOODS.map((m) => m.code as string);

/** Keeps known codes only, once each, in button order: "LHX H" → "HL". */
export function normalizeCodes(codes: string): string {
  const set = new Set(codes.toUpperCase());
  return ORDER.filter((c) => set.has(c)).join('');
}

/** Adds or removes one code, keeping button order. */
export function toggleCode(codes: string, code: string): string {
  const set = new Set(normalizeCodes(codes));
  if (set.has(code)) set.delete(code);
  else set.add(code);
  return ORDER.filter((c) => set.has(c)).join('');
}

const HEBREW_RE = /[\u0590-\u05FF]/;

/**
 * The pre-selection for a song nobody has saved yet: its guess, plus F (חפלה) when the guess
 * has P (party) and the title or an artist is in Hebrew. Saved selections never go through this.
 */
export function initialCodes(song: { guess: string; title: string; artists: readonly string[] }): string {
  const codes = normalizeCodes(song.guess);
  const hebrew = HEBREW_RE.test(song.title) || song.artists.some((a) => HEBREW_RE.test(a));
  return codes.includes('P') && hebrew ? normalizeCodes(`${codes}F`) : codes;
}
