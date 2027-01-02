'use strict';
const $ = (id) => document.getElementById(id);
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('tv2_' + k)) ?? d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('tv2_' + k, JSON.stringify(v)); } catch (e) {} }
};
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const favs = new Set(store.get('favs', []));
const signal = store.get('signal', {});      // url -> 'ok' | 'bad', only from real attempts on this device
const broke = store.get('broke', {});        // url -> time PLAY last failed; the signal check must not turn these green
const FRESH = 6 * 3600e3, SKIPS = 5;
const isBroke = (u) => Date.now() - (broke[u] || 0) < FRESH;
let watchdog = 0, skipped = 0, waiting = -1;
const RETRY = 60000;
/* 24/7: keep the screen on, and never give up for good. waiting = the attempt a retry belongs to. */
let wake = null;
async function stayAwake() {
  if (document.hidden || (wake && !wake.released) || !navigator.wakeLock) return;
  try { wake = await navigator.wakeLock.request('screen'); } catch (e) {}
}
function retryLater(moveOn) {
  const at = waiting = attempt;
  setTimeout(() => { if (at !== attempt) return; skipped = 0; if (moveOn && navigator.onLine) tune(pos + 1); play(); }, RETRY);
}
addEventListener('online', () => { if (waiting === attempt) { skipped = 0; play(); } });
document.addEventListener('visibilitychange', () => { if (!document.hidden && screenEl.classList.contains('live')) stayAwake(); });
let filter = 'English', query = '', view = [], pos = 0, hls = null, bytes = 0, turn = 0, attempt = 0, scanning = false;

const video = $('video'), screenEl = $('screen');
const current = () => view[pos];

function matches(c) {
  const inFilter = filter === 'All' ? true : filter === '★ Kept' ? favs.has(c.u) : filter === 'Playing here' ? signal[c.u] === 'ok'
    : filter === 'English' ? c.l === 'English' : c.c === filter;
  return inFilter && (!query || (c.n + ' ' + c.c + ' ' + c.l).toLowerCase().includes(query));
}
function refresh(keep) {
  const was = keep && current();
  view = CHANNELS.filter(matches).sort((a, b) => (signal[a.u] === 'bad') - (signal[b.u] === 'bad'));   // dead ones sink
  pos = Math.max(0, view.indexOf(was));
  const list = $('list'); list.textContent = '';
  view.forEach((c, i) => {
    const li = document.createElement('li'), b = document.createElement('button'), d = document.createElement('span'), s = document.createElement('small');
    d.className = 'dot ' + (signal[c.u] || '');
    s.textContent = c.l + ' · ' + c.c;
    b.append(d, document.createTextNode(c.n), s);
    b.onclick = () => { tune(i); skipped = 0; play(); };
    li.append(b); list.append(li);
  });
  show();
}
function show() {
  const c = current();
  $('name').textContent = c ? c.n : 'Nothing here yet';
  $('meta').textContent = c ? `${pos + 1} of ${view.length} · ${c.l} · ${c.c}` : '';
  $('fav').textContent = c && favs.has(c.u) ? '★ Kept' : '☆ Keep';
  [...$('list').children].forEach((li, i) => li.firstChild.classList.toggle('on', i === pos));
  $('count').textContent = CHANNELS.length + ' CHANNELS';
  drawDial();
}
/* House promo: after 20 minutes of watching, a 15 s card over the muted live channel. */
const PROMO_EVERY = 1200, PROMO_MS = 15000;
let watched = 0, promoT = 0, wasMuted = false;
function endPromo() {
  if ($('promo').hidden) return;
  clearTimeout(promoT); $('promo').hidden = true; video.muted = wasMuted;
}
function showPromo() {
  watched = 0; wasMuted = video.muted; video.muted = true;
  // A video in its own full screen would hide the card.
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else if (video.webkitDisplayingFullscreen) video.webkitExitFullscreen();
  $('promo').hidden = false;
  promoT = setTimeout(endPromo, PROMO_MS);
}
setInterval(() => {
  if (!$('promo').hidden || document.hidden || video.paused || video.readyState < 3 || !screenEl.classList.contains('live')) return;
  if (++watched >= PROMO_EVERY) showPromo();
}, 1000);
function stop() {
  endPromo();
  attempt++;
  clearInterval(watchdog);
  if (hls) { hls.destroy(); hls = null; }
  video.pause(); video.removeAttribute('src'); video.load();
  screenEl.classList.remove('live');
}
function tune(i) {
  if (!view.length) return;
  const n = (i + view.length) % view.length;
  if (n === pos && i === n) { show(); return; }
  turn += i - pos; pos = n; stop();
  $('state').textContent = 'Press PLAY.';
  show();
}
function mark(c, result) {
  signal[c.u] = result; store.set('signal', signal);
  const i = view.indexOf(c);
  if (i > -1) $('list').children[i].querySelector('.dot').className = 'dot ' + result;
}
function play() {
  const c = current(); if (!c) return;
  stop();
  const mine = attempt;
  let netTries = 0, mediaTries = 0, mediaAt = 0, blocked = false, started = false, lastTime = 0, still = 0;
  const failed = () => {
    if (mine !== attempt) return;
    if (!navigator.onLine) { stop(); $('state').textContent = 'You are offline. The channel returns when the internet does.'; retryLater(); return; }
    broke[c.u] = Date.now(); store.set('broke', broke); mark(c, 'bad'); stop();
    const next = nextAlive();
    if (next !== null && skipped < SKIPS) {
      skipped++;
      $('state').textContent = 'No signal. Trying the next channel…';
      const at = attempt;
      setTimeout(() => { if (at === attempt) { tune(next); play(); } }, 900);
    } else { $('state').textContent = 'No signal. Trying another in a minute, or turn the dial.'; retryLater(true); }
  };
  $('state').textContent = 'Tuning…';
  video.onended = failed;
  video.onplaying = () => { if (mine !== attempt) return; stayAwake(); blocked = false; started = true; skipped = 0; netTries = 0; delete broke[c.u]; store.set('broke', broke); screenEl.classList.add('live'); mark(c, 'ok'); };
  const start = () => video.play().catch(() => { blocked = true; screenEl.classList.add('live'); });   // phone wants a tap
  if (window.Hls && Hls.isSupported()) {
    hls = new Hls({ capLevelToPlayerSize: true, startLevel: 0, maxBufferLength: 30, backBufferLength: 30, liveSyncDurationCount: 4 });
    hls.on(Hls.Events.FRAG_LOADED, (_, d) => { bytes += d.frag.stats.total; $('data').textContent = (bytes / 1048576).toFixed(1) + ' MB used'; });
    hls.on(Hls.Events.MANIFEST_PARSED, start);
    hls.on(Hls.Events.ERROR, (_, d) => {
      if (!d.fatal || mine !== attempt) return;
      if (d.type === Hls.ErrorTypes.MEDIA_ERROR && Date.now() - mediaAt > 60000) mediaTries = 0;
      if (d.type === Hls.ErrorTypes.MEDIA_ERROR && mediaTries++ < 2) { mediaAt = Date.now(); hls.recoverMediaError(); }
      else if (d.type === Hls.ErrorTypes.NETWORK_ERROR && started && netTries++ < 3) setTimeout(() => { if (mine === attempt && hls) hls.startLoad(); }, 1500 * netTries);
      else failed();
    });
    hls.loadSource(c.u); hls.attachMedia(video);
  } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
    video.onerror = failed; video.src = c.u; start();
    $('data').textContent = 'Data count not available on this device';
  } else { failed(); return; }
  // Watchdog: 20 s to start; once playing, a 12 s freeze reloads, a 30 s freeze gives up.
  watchdog = setInterval(() => {
    if (mine !== attempt) return;
    if ((started || blocked) && video.paused) { still = 0; return; }
    still = video.currentTime === lastTime ? still + 1 : 0; lastTime = video.currentTime;
    if (!started && still >= 20) failed();
    else if (started && still === 12 && hls) { hls.stopLoad(); hls.startLoad(-1); }
    else if (started && still >= 30) failed();
  }, 1000);
}
function nextAlive() {
  for (let k = 1; k < view.length; k++) { const i = (pos + k) % view.length; if (signal[view[i].u] !== 'bad') return i; }
  return null;
}
/* Signal check: asks each listed stream for its playlist. An answer means it is reachable from this
   connection; only pressing PLAY proves that it plays. */
async function answers(url) {
  const get = async (u) => {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 9000);
    try { const r = await fetch(u, { signal: ctl.signal, cache: 'no-store' }); const body = r.ok ? await r.text() : ''; return body.includes('#EXTM3U') ? { body, url: r.url } : null; }
    catch (e) { return null; } finally { clearTimeout(t); }
  };
  const top = await get(url); if (!top) return false;
  if (!top.body.includes('#EXT-X-STREAM-INF')) return true;
  const line = top.body.split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('#'));   // first quality level
  return !!line && !!(await get(new URL(line, top.url).href));
}
async function scan(list) {
  if (scanning) { scanning = false; return; }
  scanning = true;
  const queue = [...list], total = queue.length; let done = 0;
  const worker = async () => {
    while (scanning && queue.length) {
      const c = queue.shift(), ok = await answers(c.u);
      if (!navigator.onLine) { scanning = false; break; }
      mark(c, ok && !isBroke(c.u) ? 'ok' : 'bad');
      $('scan').textContent = `Stop check (${++done}/${total})`;
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  if (done === total) store.set('checked', Date.now());
  scanning = false; $('scan').textContent = 'Signal check';
  if (!screenEl.classList.contains('live') && $('state').textContent !== 'Tuning…') { const c = current(); refresh(!!c && signal[c.u] !== 'bad'); }   // re-order only when nothing is playing
  drawDial();
}

/* The dial: every channel is a star on an arc; turning moves the arc under a fixed needle. */
const dialArt = $('dialArt'), dx = dialArt.getContext('2d');
let drawn = 0, raf = 0;
function drawDial() { if (!raf) raf = requestAnimationFrame(step); }
function step() {
  raf = 0;
  const w = dialArt.clientWidth, h = dialArt.clientHeight, k = devicePixelRatio || 1;
  dialArt.width = w * k; dialArt.height = h * k; dx.setTransform(k, 0, 0, k, 0, 0);
  drawn += calm ? turn - drawn : (turn - drawn) * 0.18;
  const R = Math.max(w * 0.8, 260), cy = R + 34, gap = 30 / R;
  for (let o = -16; o <= 16; o++) {
    const v = Math.round(drawn) + o, a = (v - drawn) * gap;
    const i = view.length ? ((((v - turn + pos) % view.length) + view.length) % view.length) : -1;
    const c = view[i], x = w / 2 + Math.sin(a) * R, y = cy - Math.cos(a) * R;
    dx.strokeStyle = 'rgba(148,141,179,.35)'; dx.beginPath(); dx.moveTo(x, y + 14); dx.lineTo(w / 2 + Math.sin(a) * (R - 24), cy - Math.cos(a) * (R - 24)); dx.stroke();
    if (!c) continue;
    const s = signal[c.u], r = Math.max(2, 7 - Math.abs(v - drawn) * 0.7);
    dx.fillStyle = s === 'ok' ? '#00D4AA' : s === 'bad' ? '#FF5470' : c.l === 'English' ? '#E3C077' : '#7B2FFF';
    dx.shadowColor = dx.fillStyle; dx.shadowBlur = 12;
    dx.beginPath(); dx.arc(x, y, r, 0, 7); dx.fill(); dx.shadowBlur = 0;
  }
  dx.fillStyle = '#F1EEFA'; dx.beginPath(); dx.moveTo(w / 2, 20); dx.lineTo(w / 2 - 6, 4); dx.lineTo(w / 2 + 6, 4); dx.fill();
  if (Math.abs(turn - drawn) > 0.01) drawDial();
}
const dial = $('dial'); let dragX = null;
dial.onpointerdown = (e) => { dragX = e.clientX; dial.setPointerCapture(e.pointerId); };
dial.onpointermove = (e) => { if (dragX === null) return; const d = Math.trunc((dragX - e.clientX) / 28); if (d) { dragX = e.clientX; tune(pos + d); } };
dial.onpointerup = dial.onpointercancel = () => { dragX = null; };
let lastWheel = 0;
dial.addEventListener('wheel', (e) => { e.preventDefault(); if (Date.now() - lastWheel < 90) return; lastWheel = Date.now(); tune(pos + Math.sign(e.deltaY || e.deltaX)); }, { passive: false });
dial.onkeydown = (e) => { if (e.key === 'ArrowRight') tune(pos + 1); else if (e.key === 'ArrowLeft') tune(pos - 1); else if (e.key === 'Enter') { skipped = 0; play(); } else return; e.preventDefault(); };

$('prev').onclick = () => tune(pos - 1);
$('next').onclick = () => tune(pos + 1);
$('play').onclick = () => { skipped = 0; play(); };
$('scan').onclick = () => scan(view);
$('fav').onclick = () => { const c = current(); if (!c) return; favs.has(c.u) ? favs.delete(c.u) : favs.add(c.u); store.set('favs', [...favs]); show(); };
$('q').oninput = (e) => { query = e.target.value.trim().toLowerCase(); stop(); refresh(); };
['English', 'All', 'Playing here', '★ Kept', ...new Set(CHANNELS.map((c) => c.c))].forEach((f) => {
  const b = document.createElement('button'); b.textContent = f; if (f === filter) b.className = 'on';
  b.onclick = () => { filter = f; [...$('filters').children].forEach((x) => x.classList.toggle('on', x === b)); refresh(true); };
  $('filters').append(b);
});
OUTSIDE.forEach((o) => {
  const li = document.createElement('li'), a = document.createElement('a'), s = document.createElement('small');
  a.href = o.u; a.target = '_blank'; a.rel = 'noopener';
  s.textContent = o.s === 'abroad' ? 'Abroad only' : 'May need an account';
  a.append(document.createTextNode(o.n), s); li.append(a); $('outside').append(li);
});

/* Sky, static and the New Year clock */
const sky = $('sky'), sx = sky.getContext('2d'), nx = $('noise').getContext('2d'), img = nx.createImageData(160, 90);
let stars = [], sparks = [];
function size() {
  sky.width = innerWidth; sky.height = innerHeight;
  stars = Array.from({ length: 170 }, (_, i) => ({ r: 30 + Math.sqrt(i / 170) * Math.hypot(innerWidth, innerHeight) * 0.7, a: i * 2.39996, s: (i % 3) * 0.5 + 0.6 }));
  drawDial();
}
const newYear = new Date(2027, 0, 1);
function clock() {
  const ms = newYear - Date.now(), p = (n) => String(n).padStart(2, '0');
  if (ms <= 0) { $('year').textContent = '✦ HELLO 2027'; return; }
  $('year').textContent = `2027 IN ${Math.floor(ms / 864e5)}d ${p(Math.floor(ms / 36e5) % 24)}:${p(Math.floor(ms / 6e4) % 60)}:${p(Math.floor(ms / 1e3) % 60)}`;
}
let last = 0;
function paint(t) {
  if (!calm) requestAnimationFrame(paint);
  if (document.hidden || t - last < 66) return; last = t;
  sx.clearRect(0, 0, sky.width, sky.height);
  stars.forEach((s, i) => {
    const a = s.a + t / 90000;
    sx.fillStyle = i % 9 === 0 ? 'rgba(0,212,170,.7)' : i % 7 === 0 ? 'rgba(227,192,119,.7)' : 'rgba(241,238,250,.35)';
    sx.fillRect(sky.width / 2 + Math.cos(a) * s.r, sky.height * 0.35 + Math.sin(a) * s.r * 0.6, s.s + 0.6, s.s + 0.6);
  });
  if (Date.now() >= newYear && Date.now() < +newYear + 864e5 && !calm) {          // fireworks on 1 January 2027
    if (Math.random() < 0.08) { const x = Math.random() * sky.width, y = Math.random() * sky.height * 0.5, c = ['#00D4AA', '#7B2FFF', '#E3C077'][sparks.length % 3];
      for (let i = 0; i < 26; i++) sparks.push({ x, y, vx: Math.cos(i / 4.14) * 5, vy: Math.sin(i / 4.14) * 5, c, life: 22 }); }
    sparks = sparks.filter((s) => --s.life > 0);
    sparks.forEach((s) => { s.x += s.vx; s.y += s.vy; s.vy += 0.2; sx.fillStyle = s.c; sx.fillRect(s.x, s.y, 3, 3); });
  }
  if (!screenEl.classList.contains('live')) {
    for (let i = 0; i < img.data.length; i += 4) { const v = Math.random() * 120; img.data[i] = v * 0.7; img.data[i + 1] = v * 0.6; img.data[i + 2] = v; img.data[i + 3] = 255; }
    nx.putImageData(img, 0, 0);
  }
}
addEventListener('resize', size);
size(); refresh(); clock(); setInterval(clock, 1000); requestAnimationFrame(paint);
// check every channel on first visit, then every six hours
if (navigator.onLine && Date.now() - store.get('checked', 0) > FRESH) scan(CHANNELS);

let ask = null;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); ask = e; $('install').hidden = false; });
$('install').onclick = async () => { if (!ask) return; $('install').hidden = true; ask.prompt(); await ask.userChoice; ask = null; };
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
