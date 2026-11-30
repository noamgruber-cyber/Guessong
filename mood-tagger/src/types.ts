/** One row of mood_queue.json. */
export interface QueueSong {
  /** The owner's song number; the key in the export. Never renumbered. */
  i: number;
  spotifyId: string;
  title: string;
  artists: string[];
  /** Mood codes to pre-select, e.g. "HN". May be empty. */
  guess: string;
}

/** Where a song's audio comes from (data/previews.json, keyed by `i`). */
export type PreviewEntry =
  | { s: 'itunes'; url: string; art: string | null; id: number }
  | { s: 'spotify'; art: string | null }
  | { s: 'none' };

export type PreviewMap = Record<string, PreviewEntry>;
