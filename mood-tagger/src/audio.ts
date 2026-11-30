/**
 * Plays iTunes 30-second previews with the Web Audio API.
 *
 * Adapted from Guessong's PreviewEngine (web/src/audio/previewEngine.ts): the whole preview
 * is fetched and decoded up front, iOS output is unlocked with a one-sample silent buffer
 * inside the start tap, and navigator.audioSession is set to "playback" so Safari plays
 * through the silent switch. Once the AudioContext runs, later songs start without a gesture,
 * which is what lets a song start by itself when it scrolls into view.
 *
 * Differences from Guessong: previews loop, pause/resume keep the position, and buffers are
 * fetched straight from Apple's CDN (it sends Access-Control-Allow-Origin: *), so there is
 * no backend.
 */

export type PlayerStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'blocked' | 'error';

export interface PlayerState {
  status: PlayerStatus;
  /** The preview this state is about (null when idle). */
  url: string | null;
}

const FADE_S = 0.012;
const MAX_BUFFERS = 6;

export class PreviewPlayer {
  private ctx: AudioContext | null = null;
  private buffers = new Map<string, Promise<AudioBuffer>>();
  private keep = new Set<string>();
  private token = 0;
  private active: { src: AudioBufferSourceNode; gain: GainNode; startedAt: number; offset: number } | null = null;
  private buffer: AudioBuffer | null = null;
  /** Seconds into the preview where playback stopped (for resume). */
  private pausedAt = 0;
  private state: PlayerState = { status: 'idle', url: null };
  private listeners = new Set<(s: PlayerState) => void>();

  subscribe(fn: (s: PlayerState) => void): () => void {
    this.listeners.add(fn);
    fn(this.state);
    return () => this.listeners.delete(fn);
  }

  get current(): PlayerState {
    return this.state;
  }

  private set(status: PlayerStatus, url: string | null) {
    this.state = { status, url };
    for (const fn of this.listeners) fn(this.state);
  }

  private context(): AudioContext {
    if (!this.ctx) {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new Ctor({ latencyHint: 'playback' });
    }
    return this.ctx;
  }

  /** Call synchronously inside a tap. */
  unlock() {
    const session = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
    if (session) {
      try {
        session.type = 'playback';
      } catch {
        /* ignore */
      }
    }
    const ctx = this.context();
    if (ctx.state !== 'running') void ctx.resume();
    const b = ctx.createBuffer(1, 1, 22050);
    const s = ctx.createBufferSource();
    s.buffer = b;
    s.connect(ctx.destination);
    s.start(0);
  }

  private load(url: string): Promise<AudioBuffer> {
    const cached = this.buffers.get(url);
    if (cached) {
      // Refresh LRU position.
      this.buffers.delete(url);
      this.buffers.set(url, cached);
      return cached;
    }
    const p = (async () => {
      const res = await fetch(url, { credentials: 'omit', mode: 'cors' });
      if (!res.ok) throw new Error(`preview HTTP ${res.status}`);
      const bytes = await res.arrayBuffer();
      return await this.context().decodeAudioData(bytes);
    })();
    this.buffers.set(url, p);
    p.catch(() => this.buffers.delete(url));
    for (const key of this.buffers.keys()) {
      if (this.buffers.size <= MAX_BUFFERS) break;
      if (!this.keep.has(key) && key !== this.state.url) this.buffers.delete(key);
    }
    return p;
  }

  /** Warm the cache for the next songs (fetch + decode). */
  prefetch(urls: string[]) {
    this.keep = new Set(urls);
    if (!this.ctx) return; // nothing decodes before the start tap
    for (const u of urls) void this.load(u).catch(() => {});
  }

  /** Stop whatever plays and start `url` from the beginning, looping. */
  async play(url: string): Promise<void> {
    const my = ++this.token;
    this.stopSource();
    this.buffer = null;
    this.pausedAt = 0;
    this.set('loading', url);
    let buffer: AudioBuffer;
    try {
      buffer = await this.load(url);
    } catch {
      if (my === this.token) this.set('error', url);
      return;
    }
    if (my !== this.token) return;
    this.buffer = buffer;
    this.startAt(0);
  }

  private startAt(offset: number) {
    const buffer = this.buffer;
    const url = this.state.url;
    if (!buffer || !url) return;
    const ctx = this.context();
    if (ctx.state !== 'running') {
      // Not running yet (just unlocked) or iOS suspended/interrupted it (a call, the
      // background). Start as soon as it resumes; if it never does, a tap will.
      const my = this.token;
      this.pausedAt = offset;
      this.set('blocked', url);
      ctx
        .resume()
        .then(() => {
          if (my === this.token && this.state.status === 'blocked' && ctx.state === 'running') this.startAt(offset);
        })
        .catch(() => {});
      return;
    }
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    const gain = ctx.createGain();
    const when = ctx.currentTime + 0.02;
    gain.gain.setValueAtTime(0, when);
    gain.gain.linearRampToValueAtTime(1, when + FADE_S);
    src.connect(gain).connect(ctx.destination);
    src.start(when, offset % buffer.duration);
    this.active = { src, gain, startedAt: when, offset };
    this.set('playing', url);
  }

  private stopSource() {
    const a = this.active;
    if (!a || !this.ctx) return;
    this.active = null;
    const ctx = this.ctx;
    try {
      a.gain.gain.cancelScheduledValues(ctx.currentTime);
      a.gain.gain.setValueAtTime(a.gain.gain.value, ctx.currentTime);
      a.gain.gain.linearRampToValueAtTime(0, ctx.currentTime + FADE_S);
      a.src.stop(ctx.currentTime + FADE_S + 0.005);
    } catch {
      /* already stopped */
    }
  }

  /** Seconds into the (looping) preview. */
  position(): number {
    const a = this.active;
    const b = this.buffer;
    if (!b) return 0;
    if (!a || !this.ctx) return this.pausedAt % b.duration;
    return (a.offset + Math.max(0, this.ctx.currentTime - a.startedAt)) % b.duration;
  }

  duration(): number {
    return this.buffer?.duration ?? 30;
  }

  pause() {
    if (this.state.status !== 'playing') return;
    this.pausedAt = this.position();
    this.stopSource();
    this.set('paused', this.state.url);
  }

  /** Call inside a tap: also revives a suspended iOS context. */
  resume() {
    if (this.state.status !== 'paused' && this.state.status !== 'blocked') return;
    this.startAt(this.pausedAt);
  }

  toggle() {
    if (this.state.status === 'playing') this.pause();
    else this.resume();
  }

  /** Silence and forget the current song (e.g. a Spotify-embed song is now on screen). */
  stop() {
    this.token++;
    this.stopSource();
    this.buffer = null;
    this.pausedAt = 0;
    this.set('idle', null);
  }
}
