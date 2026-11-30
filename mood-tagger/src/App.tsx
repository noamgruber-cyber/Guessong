import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import queueData from '../mood_queue.json';
import previewData from '../data/previews.json';
import { PreviewPlayer, type PlayerState } from './audio.ts';
import { formatExport } from './exportFormat.ts';
import { MOODS, normalizeCodes, toggleCode } from './moods.ts';
import { firstUnreviewed, loadProgress, saveProgress, type Progress } from './storage.ts';
import type { PreviewEntry, PreviewMap, QueueSong } from './types.ts';

const QUEUE = queueData as QueueSong[];
const PREVIEWS = previewData as PreviewMap;
const TOTAL = QUEUE.length;
/** Cards this far from the one on screen get their content (the rest are empty shells). */
const WINDOW = 2;

const spotifyUrl = (id: string) => `https://open.spotify.com/track/${id}`;

function sourceOf(song: QueueSong, failed: ReadonlySet<number>): PreviewEntry {
  const e = PREVIEWS[String(song.i)];
  if (!e) return { s: 'spotify', art: null };
  if (e.s === 'itunes' && failed.has(song.i)) return { s: 'spotify', art: e.art };
  return e;
}

function selectionOf(song: QueueSong, sel: Record<string, string>): string {
  return sel[song.i] ?? normalizeCodes(song.guess);
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, text.length);
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

export function App() {
  const [progress, setProgress] = useState<Progress>(loadProgress);
  const reviewed = useMemo(() => new Set(progress.reviewed), [progress.reviewed]);
  const [resumeAt] = useState(() => firstUnreviewed(QUEUE, new Set(loadProgress().reviewed)));
  const [started, setStarted] = useState(false);
  const [active, setActive] = useState(resumeAt);
  const [center, setCenter] = useState(resumeAt);
  const [failed, setFailed] = useState<ReadonlySet<number>>(() => new Set());
  const [sheet, setSheet] = useState<{ text: string; copied: boolean } | null>(null);
  const player = useMemo(() => new PreviewPlayer(), []);
  const [pstate, setPstate] = useState<PlayerState>(player.current);
  const feedRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef(resumeAt);
  const centerRef = useRef(resumeAt);
  const settleTimer = useRef<number>(0);
  const startedRef = useRef(false);

  useEffect(() => player.subscribe(setPstate), [player]);
  useEffect(() => {
    saveProgress(progress);
  }, [progress]);

  const markReviewed = useCallback((k: number) => {
    const song = QUEUE[k];
    if (!song) return;
    setProgress((p) => ({
      sel: { ...p.sel, [song.i]: selectionOf(song, p.sel) },
      reviewed: p.reviewed.includes(song.i) ? p.reviewed : [...p.reviewed, song.i],
    }));
  }, []);

  /** A card snapped into place: the one we left is saved, this one starts playing. */
  const settle = useCallback(
    (k: number) => {
      const prev = activeRef.current;
      if (k === prev) return;
      activeRef.current = k;
      // Only a song that was really on screen after the start tap counts as seen.
      if (startedRef.current) markReviewed(prev);
      setActive(k);
    },
    [markReviewed],
  );

  // ---- scrolling -------------------------------------------------------------
  const indexNow = () => {
    const el = feedRef.current!;
    const h = el.clientHeight || 1;
    return { k: Math.max(0, Math.min(TOTAL, Math.round(el.scrollTop / h))), off: Math.abs(el.scrollTop - Math.round(el.scrollTop / h) * h), h };
  };

  const trySettle = useCallback(() => {
    const { k, off, h } = indexNow();
    // Still between two cards (momentum or snapping): wait for the next quiet moment.
    if (off > h * 0.08) {
      settleTimer.current = window.setTimeout(trySettle, 120);
      return;
    }
    settle(k);
  }, [settle]);

  useEffect(() => {
    const el = feedRef.current!;
    const onScroll = () => {
      const { k } = indexNow();
      if (k !== centerRef.current) {
        centerRef.current = k;
        setCenter(k);
      }
      window.clearTimeout(settleTimer.current);
      settleTimer.current = window.setTimeout(trySettle, 150);
    };
    const onScrollEnd = () => {
      window.clearTimeout(settleTimer.current);
      trySettle();
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    el.addEventListener('scrollend', onScrollEnd);
    return () => {
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('scrollend', onScrollEnd);
    };
  }, [trySettle]);

  // Start at the first unreviewed song; keep the current card in place on resize/rotation.
  useLayoutEffect(() => {
    const el = feedRef.current!;
    el.scrollTop = resumeAt * el.clientHeight;
    let lastH = el.clientHeight;
    const ro = new ResizeObserver(() => {
      if (el.clientHeight !== lastH) {
        lastH = el.clientHeight;
        el.scrollTop = activeRef.current * lastH;
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [resumeAt]);

  const scrollToIndex = (k: number, smooth = true) => {
    const el = feedRef.current!;
    el.scrollTo({ top: Math.max(0, Math.min(TOTAL, k)) * el.clientHeight, behavior: smooth ? 'smooth' : 'auto' });
  };

  // ---- audio -----------------------------------------------------------------
  useEffect(() => {
    if (!started) return;
    const song = QUEUE[active];
    if (!song) {
      player.stop();
      return;
    }
    const src = sourceOf(song, failed);
    if (src.s === 'itunes') {
      const cur = player.current;
      if (cur.url !== src.url || cur.status === 'idle' || cur.status === 'error') void player.play(src.url);
    } else {
      player.stop();
    }
    const next: string[] = [];
    for (const k of [active + 1, active + 2]) {
      const s = QUEUE[k] && sourceOf(QUEUE[k], failed);
      if (s && s.s === 'itunes') next.push(s.url);
    }
    player.prefetch(next);
  }, [active, started, failed, player]);

  // A preview that won't load or decode falls back to the Spotify embed of the exact track.
  useEffect(() => {
    if (pstate.status !== 'error') return;
    const song = QUEUE[activeRef.current];
    const src = song && PREVIEWS[String(song.i)];
    if (song && src?.s === 'itunes' && src.url === pstate.url) setFailed((f) => new Set(f).add(song.i));
  }, [pstate]);

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') player.pause();
    };
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
  }, [player]);

  // ---- tagging -----------------------------------------------------------------
  const setSelection = useCallback((song: QueueSong, update: (cur: string) => string) => {
    setProgress((p) => ({ ...p, sel: { ...p.sel, [song.i]: update(selectionOf(song, p.sel)) } }));
  }, []);

  const start = () => {
    player.unlock();
    startedRef.current = true;
    setStarted(true);
    const el = feedRef.current!;
    el.scrollTop = activeRef.current * el.clientHeight;
  };

  const openExport = () => {
    // Include the song on screen only if it was already saved; export never saves by itself.
    const text = formatExport(QUEUE, progress.sel, reviewed);
    void copyText(text).then((copied) => setSheet({ text, copied }));
  };

  // Keyboard, for tagging from a laptop: ↑/↓ move, 1–9 toggle moods, 0 = none, space = pause.
  useEffect(() => {
    if (!started) return;
    const onKey = (e: KeyboardEvent) => {
      if (sheet || e.metaKey || e.ctrlKey || e.altKey) return;
      const song = QUEUE[activeRef.current];
      if (e.key === 'ArrowDown' || e.key === 'PageDown' || e.key === 'j') {
        e.preventDefault();
        scrollToIndex(activeRef.current + 1);
      } else if (e.key === 'ArrowUp' || e.key === 'PageUp' || e.key === 'k') {
        e.preventDefault();
        scrollToIndex(activeRef.current - 1);
      } else if (song && /^[1-9]$/.test(e.key)) {
        const code = MOODS[Number(e.key) - 1].code;
        setSelection(song, (cur) => toggleCode(cur, code));
      } else if (song && e.key === '0') {
        setSelection(song, () => '');
      } else if (e.key === ' ') {
        e.preventDefault();
        player.toggle();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [started, sheet, player, setSelection]);

  const shownIndex = Math.min(center, TOTAL - 1) + 1;

  return (
    <div className="app">
      <header className="topbar">
        <div className="count num" aria-live="polite">
          <strong>{shownIndex}</strong> / {TOTAL}
        </div>
        <div className="done num">נשמרו {reviewed.size}</div>
        <button className="export-btn" onClick={openExport}>
          ייצוא
        </button>
        <div className="bar" aria-hidden>
          <span style={{ width: `${(reviewed.size / TOTAL) * 100}%` }} />
        </div>
      </header>

      <main className="feed" ref={feedRef}>
        {QUEUE.map((song, k) => (
          <section className="card" key={song.i} data-i={song.i} aria-label={`${k + 1} / ${TOTAL}`}>
            {Math.abs(k - center) <= WINDOW || k === active ? (
              <Card
                song={song}
                source={sourceOf(song, failed)}
                selection={selectionOf(song, progress.sel)}
                saved={reviewed.has(song.i)}
                isActive={started && k === active}
                player={player}
                pstate={pstate}
                onToggle={(code) => setSelection(song, (cur) => toggleCode(cur, code))}
                onClear={() => setSelection(song, () => '')}
              />
            ) : null}
          </section>
        ))}
        <section className="card end-card">
          <div className="end">
            <div className="end-emoji" aria-hidden>
              🎉
            </div>
            <h2>הגעת לסוף הרשימה</h2>
            <p className="num">
              נשמרו {reviewed.size} מתוך {TOTAL} שירים
            </p>
            <button className="primary" onClick={openExport}>
              ייצוא והעתקה
            </button>
            {reviewed.size < TOTAL ? (
              <button className="ghost" onClick={() => scrollToIndex(firstUnreviewed(QUEUE, reviewed), false)}>
                לשיר הראשון שלא נשמר
              </button>
            ) : null}
          </div>
        </section>
      </main>

      {!started ? (
        <div className="start">
          <div className="start-inner">
            <div className="logo" aria-hidden>
              ♪
            </div>
            <h1>תיוג מצבי רוח</h1>
            <p className="num">
              {TOTAL} שירים · נשמרו {reviewed.size}
            </p>
            <p className="muted">
              {resumeAt >= TOTAL ? 'כל השירים נשמרו' : reviewed.size > 0 ? `ממשיכים משיר ${resumeAt + 1}` : 'מתחילים משיר 1'}. מסמנים מצבי רוח
              וגוללים למעלה לשיר הבא: הבחירה נשמרת כשעוברים שיר.
            </p>
            <button className="primary big" onClick={start}>
              הקישו להתחלה
            </button>
          </div>
        </div>
      ) : null}

      {sheet ? <ExportSheet text={sheet.text} copied={sheet.copied} count={reviewed.size} onClose={() => setSheet(null)} /> : null}
    </div>
  );
}

interface CardProps {
  song: QueueSong;
  source: PreviewEntry;
  selection: string;
  saved: boolean;
  isActive: boolean;
  player: PreviewPlayer;
  pstate: PlayerState;
  onToggle: (code: string) => void;
  onClear: () => void;
}

function Card({ song, source, selection, saved, isActive, player, pstate, onToggle, onClear }: CardProps) {
  const art = source.s === 'none' ? null : source.art;
  const mine = isActive && source.s === 'itunes' && pstate.url === source.url ? pstate.status : null;
  const selected = new Set(selection);

  return (
    <div className="card-inner">
      <button
        className={`art-wrap${source.s === 'itunes' ? ' tappable' : ''}`}
        onClick={() => source.s === 'itunes' && isActive && player.toggle()}
        aria-label={mine === 'playing' ? 'השהיה' : 'ניגון'}
        tabIndex={-1}
      >
        <div className="art">
          {art ? <img src={art} alt="" draggable={false} decoding="async" /> : <div className="art-empty">♪</div>}
          {mine && mine !== 'playing' ? (
            <div className="art-overlay">
              {mine === 'loading' ? <span className="spinner" aria-label="טוען" /> : null}
              {mine === 'paused' ? <span className="play-icon" aria-label="מושהה" /> : null}
              {mine === 'blocked' ? <span className="tap-hint">הקישו כדי לנגן</span> : null}
            </div>
          ) : null}
          {mine === 'playing' || mine === 'paused' ? <PlayProgress player={player} /> : null}
          {saved ? <span className="saved-badge">נשמר ✓</span> : null}
        </div>
      </button>

      {source.s === 'spotify' ? (
        <div className="embed">
          {isActive ? (
            <iframe
              title={`Spotify: ${song.title}`}
              src={`https://open.spotify.com/embed/track/${song.spotifyId}?utm_source=generator`}
              width="100%"
              height="152"
              frameBorder="0"
              allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
            />
          ) : null}
        </div>
      ) : null}
      {source.s === 'none' ? (
        <a className="open-spotify" href={spotifyUrl(song.spotifyId)} target="_blank" rel="noreferrer">
          פתח בספוטיפיי
        </a>
      ) : null}

      <div className="meta">
        <h2 className="title" dir="auto">
          {song.title}
        </h2>
        <p className="artists" dir="auto">
          {song.artists.join(', ')}
          {source.s !== 'none' ? (
            <>
              {' · '}
              <a href={spotifyUrl(song.spotifyId)} target="_blank" rel="noreferrer" className="sp-link">
                ספוטיפיי ↗
              </a>
            </>
          ) : null}
        </p>
      </div>

      <div className="chips" role="group" aria-label="מצבי רוח">
        {MOODS.map((m) => (
          <button key={m.code} className={`chip${selected.has(m.code) ? ' on' : ''}`} aria-pressed={selected.has(m.code)} onClick={() => onToggle(m.code)}>
            {m.label}
          </button>
        ))}
      </div>
      <button className={`none-btn${selection === '' ? ' on' : ''}`} aria-pressed={selection === ''} onClick={onClear}>
        אף אחת
      </button>
    </div>
  );
}

/** Thin bar along the artwork's bottom edge; updated per frame without re-rendering. */
function PlayProgress({ player }: { player: PreviewPlayer }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let id = 0;
    const tick = () => {
      if (ref.current) ref.current.style.transform = `scaleX(${player.position() / player.duration()})`;
      id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [player]);
  return (
    <div className="play-progress" aria-hidden>
      <span ref={ref} />
    </div>
  );
}

function ExportSheet({ text, copied, count, onClose }: { text: string; copied: boolean; count: number; onClose: () => void }) {
  const [status, setStatus] = useState(copied ? 'הועתק ללוח ✓' : 'לא הצלחתי להעתיק אוטומטית: אפשר להעתיק ידנית או להוריד');
  const href = useMemo(() => URL.createObjectURL(new Blob([`${text}\n`], { type: 'text/plain;charset=utf-8' })), [text]);
  useEffect(() => () => URL.revokeObjectURL(href), [href]);
  const date = new Date().toISOString().slice(0, 10);
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label="ייצוא" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <h2>ייצוא</h2>
          <button className="close" onClick={onClose} aria-label="סגירה">
            ✕
          </button>
        </div>
        <p className="num">
          {count} שירים נשמרו · {status}
        </p>
        <textarea className="export-text" dir="ltr" readOnly value={text} onFocus={(e) => e.currentTarget.select()} />
        <div className="sheet-actions">
          <button className="primary" onClick={() => void copyText(text).then((ok) => setStatus(ok ? 'הועתק ללוח ✓' : 'ההעתקה נכשלה'))}>
            העתקה
          </button>
          <a className="secondary" href={href} download={`moods-${date}.txt`}>
            הורדת ‎.txt
          </a>
        </div>
      </div>
    </div>
  );
}
