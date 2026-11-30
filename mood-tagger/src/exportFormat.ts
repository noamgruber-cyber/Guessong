import { normalizeCodes } from './moods.ts';

/**
 * The export contract: "MOODS 47:HN 52:- 53:SE".
 * Every reviewed song in queue order, codes in button order, "-" for no mood;
 * unreviewed songs are left out.
 */
export function formatExport(
  queue: readonly { i: number }[],
  selections: Readonly<Record<string, string>>,
  reviewed: ReadonlySet<number>,
): string {
  const parts = ['MOODS'];
  for (const song of queue) {
    if (!reviewed.has(song.i)) continue;
    const codes = normalizeCodes(selections[song.i] ?? '');
    parts.push(`${song.i}:${codes || '-'}`);
  }
  return parts.join(' ');
}
