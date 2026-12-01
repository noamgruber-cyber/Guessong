# Mood Tagger

A phone-first, Reels-style feed for labelling the 890 songs in `mood_queue.json` by how they
sound. One song per screen: its 30-second preview starts when it snaps into view, you tap mood
chips, and you swipe up to the next one. A static site with no backend and no login, built with
the same stack as Guessong (Vite, React 18, TypeScript, Vitest).

## Use

- **Tap to start.** This one tap unlocks audio on iPhone and Android. The app opens at the first
  song you haven't saved yet.
- **Chips** are multi-select toggles (11 moods). They start out set from `guess`. When the guess
  has P and the title or an artist is in Hebrew, F (חפלה) is added too. **אף אחת** clears them
  all.
- **Swipe up or down** to move. Leaving a song saves its selection; there is no confirm button.
  When you scroll back, a saved song shows **נשמר ✓**, and you can still change it.
- **Tap the artwork** to pause or resume. Previews loop.
- **ייצוא** (always at the top) copies the export string to the clipboard and opens a sheet with
  the text and a `.txt` download.
- Progress lives in `localStorage` (key `moodTagger.v1`) in that browser on that device.
- On a laptop: ↑/↓ move, 1–9 toggle the first nine moods in button order (E and L have no key),
  0 = none, space = pause.

### Export contract

```
MOODS 47:HN 52:- 53:SE
```

The line starts with `MOODS`. After it comes one `i:codes` entry for every saved song, in queue
order. Codes inside an entry follow the button order `P F C W H N R O S E L`. `-` means no mood.
Songs you haven't saved are left out. Selections saved before F and O were added load and export
unchanged (same `localStorage` key and shape). The song on screen is saved when you scroll away from it
(or reach the end card), not when you export.

| Code | Mood |
| --- | --- |
| P | מסיבה ורחבה |
| F | חפלה |
| C | לצעוק באוטו |
| W | אימון ואנרגיה |
| H | שמח ומרים |
| N | נעים וחמים |
| R | רגוע ושקט |
| O | פוקוס ולימודים |
| S | עצוב |
| E | מרגש |
| L | שירי אהבה |

## Audio sources

`data/previews.json` is precomputed by `npm run match` and holds one entry per song number:

1. **iTunes preview** (`s: "itunes"`): the app fetches Apple's 30-second AAC preview straight
   from Apple's CDN, which sends CORS headers, and decodes it with Web Audio. The playback code
   is adapted from Guessong's `PreviewEngine`. The next 2 previews are fetched and decoded ahead
   of time, so swiping is instant.
2. **Spotify embed** (`s: "spotify"`): no confident Apple match, so the screen shows Spotify's
   embed of the exact track (`open.spotify.com/embed/track/{spotifyId}`). On some devices it
   needs a tap on its own play button. It mounts only while the song is on screen, so it stops
   when you scroll away. If an iTunes preview fails to load at runtime, that song switches to
   the embed as well.
3. **Neither** (`s: "none"`): Spotify's oEmbed endpoint doesn't know the track. The screen shows
   a **פתח בספוטיפיי** button, and tagging still works.

### Matching (`scripts/match-previews.ts`)

```
npm run match              # resumable; every response is cached in scripts/.cache/
npm run match -- --offline # re-decide from the cache only, no network
```

- **Candidates.** The script first checks Guessong's Apple catalog
  (`../server/data/catalog/apple-*.json`) offline and fetches those tracks with batched lookups
  (150 IDs per call). The rest go through the Search API in this order: IL title+artist,
  IL title, US title+artist, US title.
- **Acceptance** (`src/match.ts`, `acceptMatch`) is Guessong's canonical title/artist matcher
  plus three rules:
  - Version tags must agree, so a remix, live take, karaoke, cover or sped-up version is never
    played for the studio track. A live source may use the studio recording.
  - A Hebrew name can match its Latin transliteration ("רן דנקר" = "Ran Danker"), because
    Apple's Israeli store often spells Israeli artists in Latin letters. The comparison goes word
    by word through a consonant skeleton (`src/translit.ts`). Guessong's `aliases.json` adds
    known spellings.
  - Hebrew geresh, gershayim and maqaf are folded before comparing.
- **Rate limit.** Apple documents "approximately 20 calls per minute"
  (performance-partners.apple.com/search-api). Calls are spaced 3.1 s apart, and a 403/429
  backs off for at least a minute.
- **Outputs.** The script writes `data/previews.json` (used by the app) and
  `data/match_report.tsv` (every decision, with Apple's title, artist and ID, for spot checks).
- **Spotify.** Leftover songs get one call each to Spotify's public oEmbed endpoint (no
  credentials). It confirms the track exists and supplies the cover art.

`mood_queue.json` is never modified.

Current data (2026-11-30): **870** iTunes previews (643 found through Guessong's catalog and 227
through search), **20** Spotify embeds, **0** with neither. A rerun only fetches what isn't cached:
the whole queue took 341 Apple calls the first time.

## Develop

```
npm install
npm run dev        # http://127.0.0.1:5174
npm test           # export formatter + match acceptance
npm run typecheck
npm run build      # → dist/ (relative paths: host it anywhere)
npm run test:e2e   # needs a build; Chromium at iPhone size, screenshots in e2e-screenshots/
```

The e2e test swipes through 5 songs with real touch events. On each one it checks, through Web
Audio instrumentation, that only that song's preview plays and the next 2 are prefetched. It also
checks the artwork tap, the export string (sheet and clipboard), and that a reload resumes at the
first unsaved song with earlier selections still editable. It runs a Spotify-fallback song, whose
embed has to unmount when you scroll away, and checks the layout at iPhone SE size.


## Deploy (Render static site)

Render dashboard → **New** → **Static Site** → repository `noamgruber-cyber/guessong`, then:

| Field | Value |
| --- | --- |
| Branch | `claude/spotify-mood-tagger-ynmbk3` |
| Root Directory | `mood-tagger` |
| Build Command | `npm ci && npm run build` |
| Publish Directory | `dist` |

No environment variables are needed. Static sites are free and don't sleep. Each push to the
branch redeploys. The build uses relative paths, so any other static host works too.
