/** Tagging progress in localStorage. Every read/write is guarded: private mode can throw. */

const KEY = 'moodTagger.v1';

export interface Progress {
  /** Current mood codes per song number (only songs the owner saw or touched). */
  sel: Record<string, string>;
  /** Song numbers that were scrolled away from, i.e. saved. */
  reviewed: number[];
}

export function loadProgress(): Progress {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<Progress>;
      return {
        sel: p.sel && typeof p.sel === 'object' ? p.sel : {},
        reviewed: Array.isArray(p.reviewed) ? p.reviewed.filter((n) => typeof n === 'number') : [],
      };
    }
  } catch {
    /* fall through */
  }
  return { sel: {}, reviewed: [] };
}

export function saveProgress(p: Progress): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
    return true;
  } catch {
    return false;
  }
}

/** Index of the first song not yet reviewed (queue.length when all are). */
export function firstUnreviewed(queue: readonly { i: number }[], reviewed: ReadonlySet<number>): number {
  const k = queue.findIndex((s) => !reviewed.has(s.i));
  return k === -1 ? queue.length : k;
}
