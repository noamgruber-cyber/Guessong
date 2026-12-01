/**
 * End-to-end check at phone size (expects `npm run build` first).
 *
 *   npm run build && npm run test:e2e
 *
 * Serves dist/ with `vite preview`, opens it in Chromium as an iPhone 13, and:
 *  1. taps start, then swipes (touch scroll gestures) through 5 songs, checking through
 *     Web Audio instrumentation that exactly the shown song's preview plays each time;
 *  2. tags those songs (clear, add, remove, keep the guess) and checks the export string;
 *  3. reloads: the app resumes at song 6, earlier selections are still there and editable;
 *  4. lands on a Spotify-fallback song: its embed mounts and Web Audio goes silent.
 * Screenshots go to ./e2e-screenshots (or $E2E_OUT).
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');

const ROOT = resolve(import.meta.dirname, '..');
const PORT = Number(process.env.E2E_PORT ?? 4199);
const BASE = `http://127.0.0.1:${PORT}/`;
const OUT = process.env.E2E_OUT ?? join(ROOT, 'e2e-screenshots');
const QUEUE = JSON.parse(readFileSync(join(ROOT, 'mood_queue.json'), 'utf8'));
const PREVIEWS = JSON.parse(readFileSync(join(ROOT, 'data/previews.json'), 'utf8'));
const ORDER = 'PFCWHNROSEL';
const LABELS = {
  P: 'מסיבה ורחבה',
  F: 'חפלה',
  C: 'לצעוק באוטו',
  W: 'אימון ואנרגיה',
  H: 'שמח ומרים',
  N: 'נעים וחמים',
  R: 'רגוע ושקט',
  O: 'פוקוס ולימודים',
  S: 'עצוב',
  E: 'מרגש',
  L: 'שירי אהבה',
};
const norm = (codes) => [...ORDER].filter((c) => codes.includes(c)).join('');
const HEBREW = /[\u0590-\u05FF]/;
/** Expected pre-selection: the guess, plus F for a Hebrew song whose guess has P. */
const initial = (s) => norm(s.guess + (s.guess.includes('P') && (HEBREW.test(s.title) || s.artists.some((a) => HEBREW.test(a))) ? 'F' : ''));
const saveKey = 'moodTagger.v1';

mkdirSync(OUT, { recursive: true });
const fail = (msg) => {
  throw new Error(msg);
};
const assert = (cond, msg) => cond || fail(`Assertion failed: ${msg}`);
const log = (...a) => console.log('·', ...a);

const server = spawn(process.execPath, [join(ROOT, 'node_modules/vite/bin/vite.js'), 'preview', '--port', String(PORT), '--strictPort'], {
  cwd: ROOT,
  stdio: ['ignore', 'pipe', 'inherit'],
});

async function waitForServer() {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(BASE)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  fail('preview server did not start');
}

/** Maps every decoded AudioBuffer back to the URL it came from and logs source start/stop. */
const instrument = () => {
  const urlOf = new WeakMap();
  const playing = new Set();
  const fetched = new Set();
  window.__audio = { starts: [], playing, fetched };
  const ab = Response.prototype.arrayBuffer;
  Response.prototype.arrayBuffer = async function () {
    const b = await ab.call(this);
    urlOf.set(b, this.url);
    fetched.add(this.url);
    return b;
  };
  const decode = BaseAudioContext.prototype.decodeAudioData;
  BaseAudioContext.prototype.decodeAudioData = function (b, ...rest) {
    const u = urlOf.get(b);
    return decode.call(this, b, ...rest).then((buf) => {
      if (u) urlOf.set(buf, u);
      return buf;
    });
  };
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...a) {
    const u = this.buffer ? urlOf.get(this.buffer) : undefined;
    if (u) {
      this.__url = u;
      playing.add(this);
      window.__audio.starts.push(u);
    }
    return start.apply(this, a);
  };
  const stop = AudioScheduledSourceNode.prototype.stop;
  AudioBufferSourceNode.prototype.stop = function (...a) {
    playing.delete(this);
    return stop.apply(this, a);
  };
};

const playingUrls = (page) => page.evaluate(() => [...window.__audio.playing].map((s) => s.__url));

async function currentIndex(page) {
  return page.evaluate(() => {
    const f = document.querySelector('.feed');
    return Math.round(f.scrollTop / f.clientHeight);
  });
}

/** A finger swipe (raw touch events; Chromium's synthesized gestures don't scroll headless). */
async function swipe(page, cdp, direction = 'up') {
  const before = await currentIndex(page);
  const [from, to, step] = direction === 'up' ? [480, 140, -24] : [140, 480, 24];
  const at = (y) => [{ x: 195, y }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(from) });
  for (let y = from + step; direction === 'up' ? y >= to : y <= to; y += step) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(y) });
    await page.waitForTimeout(8);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const want = before + (direction === 'up' ? 1 : -1);
  await page.waitForFunction(
    (w) => {
      const f = document.querySelector('.feed');
      return Math.abs(f.scrollTop - w * f.clientHeight) < 2;
    },
    want,
    { timeout: 5000 },
  );
  // Let the app's settle timer fire.
  await page.waitForTimeout(400);
  return want;
}

function cardFor(page, song) {
  return page.locator(`section.card[data-i="${song.i}"]`);
}

async function expectAudioFor(page, k) {
  const song = QUEUE[k];
  const src = PREVIEWS[String(song.i)];
  if (src?.s === 'itunes') {
    await page.waitForFunction((u) => [...window.__audio.playing].some((s) => s.__url === u), src.url, { timeout: 15000 });
    const urls = await playingUrls(page);
    assert(urls.length === 1 && urls[0] === src.url, `song ${song.i}: expected only its preview playing, got ${JSON.stringify(urls)}`);
    const ahead = [QUEUE[k + 1], QUEUE[k + 2]].map((x) => x && PREVIEWS[String(x.i)]).filter((x) => x?.s === 'itunes').map((x) => x.url);
    await page.waitForFunction((urls) => urls.every((u) => window.__audio.fetched.has(u)), ahead, { timeout: 15000 });
    log(`song #${k + 1} (i=${song.i}) plays its iTunes preview; the next ${ahead.length} are prefetched`);
  } else {
    await cardFor(page, song).locator('iframe').waitFor({ timeout: 5000 });
    const frameSrc = await cardFor(page, song).locator('iframe').getAttribute('src');
    assert(frameSrc.includes(`/embed/track/${song.spotifyId}`), `song ${song.i}: embed is for the wrong track (${frameSrc})`);
    await page.waitForTimeout(200);
    const urls = await playingUrls(page);
    assert(urls.length === 0, `song ${song.i}: Web Audio should be silent under the Spotify embed, got ${JSON.stringify(urls)}`);
    log(`song #${k + 1} (i=${song.i}) shows the Spotify embed of its exact track; Web Audio is silent`);
  }
}

async function chipsOf(page, song) {
  const card = cardFor(page, song);
  let out = '';
  for (const code of ORDER) {
    if ((await card.getByRole('button', { name: LABELS[code], exact: true }).getAttribute('aria-pressed')) === 'true') out += code;
  }
  return out;
}

async function exportString(page) {
  await page.locator('.export-btn').click();
  await page.locator('.sheet').waitFor();
  const text = await page.locator('.export-text').inputValue();
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  assert(clip === text, `clipboard (${clip}) differs from the sheet (${text})`);
  const dl = await page.locator('.sheet a[download]').getAttribute('download');
  assert(/^moods-\d{4}-\d{2}-\d{2}\.txt$/.test(dl), `download name ${dl}`);
  await page.locator('.sheet .close').click();
  return text;
}

let browser;

async function run() {
  await waitForServer();
  log('preview server up');
  const proxy = process.env.HTTPS_PROXY ? { server: process.env.HTTPS_PROXY, bypass: '127.0.0.1,localhost' } : undefined;
  browser = await chromium.launch({ proxy });
  const phone = devices['iPhone 13'];
  const context = await browser.newContext({ ...phone });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
  await context.addInitScript(instrument);
  const page = await context.newPage();
  page.on('pageerror', (e) => fail(`page error: ${e.message}`));
  const cdp = await context.newCDPSession(page);

  // ---- 1. start, swipe through 5 songs, audio follows ----
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  log('page loaded');
  await page.getByRole('button', { name: 'הקישו להתחלה' }).waitFor();
  await page.screenshot({ path: join(OUT, '01-start.png') });
  await page.getByRole('button', { name: 'הקישו להתחלה' }).click();
  assert((await currentIndex(page)) === 0, 'fresh start should open song 1');

  const expected = {};
  const actions = [
    (cur) => ({ click: ['none'], result: '' }),
    (cur) => ({ click: [cur.includes('N') ? 'E' : 'N'], result: norm(cur + (cur.includes('N') ? 'E' : 'N')) }),
    (cur) => ({ click: [], result: cur }),
    (cur) => {
      const drop = cur[0];
      const add = cur.includes('W') ? 'C' : 'W';
      return { click: [drop, add].filter(Boolean), result: norm(cur.replace(drop ?? '', '') + add) };
    },
    (cur) => ({ click: ['L', 'L'], result: cur }),
  ];
  for (let k = 0; k < 5; k++) {
    await expectAudioFor(page, k);
    const song = QUEUE[k];
    const cur = await chipsOf(page, song);
    assert(cur === initial(song), `song ${song.i}: chips ${cur} should be preselected as ${initial(song)} (guess "${song.guess}")`);
    const { click, result } = actions[k](cur);
    for (const c of click) {
      if (c === 'none') await cardFor(page, song).getByRole('button', { name: 'אף אחת' }).click();
      else await cardFor(page, song).getByRole('button', { name: LABELS[c], exact: true }).click();
    }
    assert((await chipsOf(page, song)) === result, `song ${song.i}: chips after tapping should be ${result}`);
    expected[song.i] = result;
    if (k === 1) {
      // Tapping the artwork pauses and resumes.
      await cardFor(page, song).locator('.art-wrap').click();
      await page.waitForTimeout(150);
      assert((await playingUrls(page)).length === 0, 'artwork tap should pause');
      await page.screenshot({ path: join(OUT, '03-paused.png') });
      await cardFor(page, song).locator('.art-wrap').click();
      await page.waitForFunction(() => window.__audio.playing.size === 1);
      log('artwork tap pauses and resumes');
    }
    if (k === 0) await page.screenshot({ path: join(OUT, '02-song1.png') });
    await swipe(page, cdp, 'up');
  }
  await expectAudioFor(page, 5);
  await page.screenshot({ path: join(OUT, '04-song6.png') });

  const want = `MOODS ${QUEUE.slice(0, 5)
    .map((s) => `${s.i}:${expected[s.i] || '-'}`)
    .join(' ')}`;
  const got = await exportString(page);
  assert(got === want, `export\n  got  ${got}\n  want ${want}`);
  log(`export matches the contract: ${got}`);
  assert(/^MOODS( \d+:([PCWHNRSEL]+|-))*$/.test(got), 'export grammar');

  // ---- 2. reload: resume at song 6, selections kept and editable ----
  await page.reload();
  await page.getByText('ממשיכים משיר 6').waitFor();
  await page.getByText('נשמרו 5').first().waitFor();
  await page.getByRole('button', { name: 'הקישו להתחלה' }).click();
  assert((await currentIndex(page)) === 5, 'reload should resume at song 6 (first unreviewed)');
  await expectAudioFor(page, 5);
  await swipe(page, cdp, 'down');
  await expectAudioFor(page, 4);
  await swipe(page, cdp, 'down');
  await expectAudioFor(page, 3);
  for (const k of [3, 4]) {
    const s = QUEUE[k];
    assert((await chipsOf(page, s)) === expected[s.i], `after reload song ${s.i} should show ${expected[s.i]}`);
    assert(await cardFor(page, s).locator('.saved-badge').isVisible(), `song ${s.i} should show the saved badge`);
  }
  log('after reload: resumed at song 6, saved selections shown on songs 4–5');
  // Edit song 4 again, scroll away, export.
  const s4 = QUEUE[3];
  const before = expected[s4.i];
  const toggle = before.includes('R') ? 'R' : 'R';
  await cardFor(page, s4).getByRole('button', { name: LABELS[toggle], exact: true }).click();
  expected[s4.i] = before.includes('R') ? before.replace('R', '') : norm(before + 'R');
  await page.screenshot({ path: join(OUT, '05-edited.png') });
  await swipe(page, cdp, 'up');
  // Song 6 was on screen after the reload and then scrolled away from: saved with its guess.
  expected[QUEUE[5].i] = initial(QUEUE[5]);
  const got2 = await exportString(page);
  const want2 = `MOODS ${QUEUE.slice(0, 6)
    .map((s) => `${s.i}:${expected[s.i] || '-'}`)
    .join(' ')}`;
  assert(got2 === want2, `export after edit\n  got  ${got2}\n  want ${want2}`);
  log(`edit after reload is exported: ${got2}`);

  // ---- 3. a Spotify-fallback song ----
  const f = QUEUE.findIndex((s, k) => k > 0 && PREVIEWS[String(s.i)]?.s === 'spotify' && PREVIEWS[String(QUEUE[k + 1]?.i)]?.s === 'itunes');
  if (f > 0) {
    const ctx2 = await browser.newContext({ ...phone });
    await ctx2.addInitScript(instrument);
    await ctx2.addInitScript((reviewed) => localStorage.setItem('moodTagger.v1', JSON.stringify({ sel: {}, reviewed })), QUEUE.slice(0, f).map((s) => s.i));
    const p2 = await ctx2.newPage();
    p2.on('pageerror', (e) => fail(`page error: ${e.message}`));
    const cdp2 = await ctx2.newCDPSession(p2);
    await p2.goto(BASE);
    await p2.getByRole('button', { name: 'הקישו להתחלה' }).click();
    assert((await currentIndex(p2)) === f, `should resume at the fallback song #${f + 1}`);
    await expectAudioFor(p2, f);
    await p2.waitForTimeout(1500);
    await p2.screenshot({ path: join(OUT, '06-spotify-fallback.png') });
    await swipe(p2, cdp2, 'up');
    await expectAudioFor(p2, f + 1);
    assert((await cardFor(p2, QUEUE[f]).locator('iframe').count()) === 0, 'the embed should unmount (and stop) once scrolled away');
    log('leaving the fallback song unmounts its embed and the next iTunes preview plays');
    await ctx2.close();
  } else {
    log('no Spotify-fallback song followed by an iTunes song: skipped the fallback check');
  }

  // ---- 4. all 11 chips fit without scrolling inside the card (iTunes and Spotify cards) ----
  const spotifyAt = QUEUE.findIndex((x) => PREVIEWS[String(x.i)]?.s === 'spotify');
  for (const name of ['iPhone SE', 'iPhone 13']) {
    for (const [label, k] of [
      ['iTunes card', 0],
      ['Spotify card', spotifyAt],
    ]) {
      const c = await browser.newContext({ ...devices[name] });
      if (k > 0) await c.addInitScript(([key, reviewed]) => localStorage.setItem(key, JSON.stringify({ sel: {}, reviewed })), [saveKey, QUEUE.slice(0, k).map((x) => x.i)]);
      const p = await c.newPage();
      await p.goto(BASE);
      await p.getByRole('button', { name: 'הקישו להתחלה' }).click();
      assert((await currentIndex(p)) === k, `${name}: should open song #${k + 1}`);
      if (k > 0) await cardFor(p, QUEUE[k]).locator('iframe').waitFor();
      await p.waitForTimeout(600);
      const fit = await p.evaluate((i) => {
        const card = document.querySelector(`section.card[data-i="${i}"] .card-inner`);
        const boxes = [...card.querySelectorAll('.chip, .none-btn')].map((b) => b.getBoundingClientRect());
        return {
          chips: card.querySelectorAll('.chip').length,
          lowest: Math.max(...boxes.map((b) => b.bottom)),
          highest: Math.min(...boxes.map((b) => b.top)),
          vh: window.innerHeight,
          overflow: card.scrollHeight - card.clientHeight,
          art: Math.round(card.querySelector('.art').getBoundingClientRect().width),
        };
      }, QUEUE[k].i);
      assert(fit.chips === 11, `${name} ${label}: ${fit.chips} chips`);
      assert(fit.highest >= 0 && fit.lowest <= fit.vh, `${name} ${label}: chips run off screen (${fit.highest}..${fit.lowest} of ${fit.vh})`);
      assert(fit.overflow <= 0, `${name} ${label}: card content overflows by ${fit.overflow}px`);
      for (const code of ORDER) assert(await cardFor(p, QUEUE[k]).getByRole('button', { name: LABELS[code], exact: true }).isVisible(), `${name}: ${code} hidden`);
      log(`${name}, ${label}: all 11 chips and "אף אחת" on screen, no overflow, artwork ${fit.art}px`);
      await p.screenshot({ path: join(OUT, `07-${name.replace(/\W+/g, '-')}-${label.split(' ')[0]}.png`) });
      await c.close();
    }
  }

  // ---- 5. selections saved by the 9-mood version survive; F and O export ----
  {
    const c = await browser.newContext({ ...devices['iPhone 13'] });
    await c.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
    // Exactly what the old version wrote: same key and shape, 47 tagged HN, 52 tagged "-".
    await c.addInitScript(
      ([key, v]) => {
        if (!sessionStorage.getItem('seeded')) {
          localStorage.setItem(key, v);
          sessionStorage.setItem('seeded', '1');
        }
      },
      [saveKey, JSON.stringify({ sel: { 47: 'HN', 52: '' }, reviewed: [47, 52] })],
    );
    const p = await c.newPage();
    p.on('pageerror', (e) => fail(`page error: ${e.message}`));
    const t = await c.newCDPSession(p);
    await p.goto(BASE);
    await p.getByText('ממשיכים משיר 3').waitFor();
    await p.getByRole('button', { name: 'הקישו להתחלה' }).click();
    assert((await exportString(p)) === 'MOODS 47:HN 52:-', 'old saved data should export unchanged');
    await swipe(p, t, 'down');
    await swipe(p, t, 'down');
    assert((await chipsOf(p, QUEUE[0])) === 'HN', 'song 47 should still show HN');
    assert((await cardFor(p, QUEUE[1]).getByRole('button', { name: 'אף אחת' }).getAttribute('aria-pressed')) === 'true', 'song 52 should still show none');
    log('selections saved by the 9-mood version load unchanged (47:HN, 52:-)');
    // Still editable: 47 → P + F.
    for (const code of ['H', 'N', 'P', 'F']) await cardFor(p, QUEUE[0]).getByRole('button', { name: LABELS[code], exact: true }).click();
    assert((await chipsOf(p, QUEUE[0])) === 'PF', 'song 47 should now be PF');
    await swipe(p, t, 'up');
    await swipe(p, t, 'up');
    // 56 (guess empty) → R + O.
    for (const code of ['O', 'R']) await cardFor(p, QUEUE[2]).getByRole('button', { name: LABELS[code], exact: true }).click();
    await p.screenshot({ path: join(OUT, '08-new-moods.png') });
    await swipe(p, t, 'up');
    const want = `MOODS 47:PF 52:- ${QUEUE[2].i}:RO`;
    let got = await exportString(p);
    assert(got === want, `F/O export\n  got  ${got}\n  want ${want}`);
    await p.reload();
    await p.getByRole('button', { name: 'הקישו להתחלה' }).click();
    got = await exportString(p);
    assert(got === want, `F/O export after reload\n  got  ${got}\n  want ${want}`);
    log(`F and O export in button order, also after a reload: ${got}`);
    await c.close();
  }

  // ---- 6. F is pre-selected for a Hebrew party guess only ----
  for (const k of [QUEUE.findIndex((x) => x.guess.includes('P') && HEBREW.test(x.title)), QUEUE.findIndex((x) => x.guess.includes('P') && !HEBREW.test(x.title + x.artists.join('')))]) {
    if (k < 0) continue;
    const song = QUEUE[k];
    const c = await browser.newContext({ ...devices['iPhone 13'] });
    await c.addInitScript(([key, reviewed]) => localStorage.setItem(key, JSON.stringify({ sel: {}, reviewed })), [saveKey, QUEUE.slice(0, k).map((x) => x.i)]);
    const p = await c.newPage();
    await p.goto(BASE);
    await p.getByRole('button', { name: 'הקישו להתחלה' }).click();
    const chips = await chipsOf(p, song);
    assert(chips === initial(song), `song ${song.i} (${song.title}, guess ${song.guess}): chips ${chips}, want ${initial(song)}`);
    log(`song ${song.i} "${song.title}" (guess ${song.guess}) opens with ${chips}`);
    await c.close();
  }

  await browser.close();
  console.log(`\nE2E passed. Screenshots in ${OUT}`);
}

run()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await browser?.close().catch(() => {});
    server.kill();
  });
