{
const T = window.Tarmac, $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------- settings ---------- */
const S = { unit: 'km', theme: 'auto', head: true, voice: true, limit: 0, gpsOk: false, last: null };
try { Object.assign(S, JSON.parse(localStorage.tarmac || '{}')); } catch {}
const saveS = () => { try { localStorage.tarmac = JSON.stringify(S); } catch {} };
const mi = () => S.unit === 'mi', K = () => mi() ? 2.236936 : 3.6, UL = () => mi() ? 1609.344 : 1000;
const spd = (v, d = 0) => (v * K()).toFixed(d), dst = (m, d = 2) => (m / UL()).toFixed(d);
const U = () => mi() ? 'mph' : 'km/h', DU = () => mi() ? 'mi' : 'km';
const hms = ms => { const s = Math.floor(ms / 1000), h = s / 3600 | 0, m = (s / 60 | 0) % 60, p = n => String(n).padStart(2, '0'); return h ? `${h}:${p(m)}:${p(s % 60)}` : `${m}:${p(s % 60)}`; };
const near = m => mi() ? (m < 160 ? Math.round(m * 3.28 / 50) * 50 + ' ft' : (m / 1609.3).toFixed(1) + ' mi') : m < 1000 ? Math.max(0, m < 100 ? Math.round(m / 5) * 5 : Math.round(m / 10) * 10) + ' m' : (m / 1000).toFixed(1) + ' km';

/* ---------- speed colours: cool when slow, hot when fast ---------- */
const RAMP = [[0, 203, 214, 209], [12, 134, 205, 190], [24, 242, 207, 64], [36, 247, 160, 54], [50, 240, 104, 74]];
function ramp(v) {
  const k = v * 3.6; let i = 1; while (i < RAMP.length - 1 && k > RAMP[i][0]) i++;
  const a = RAMP[i - 1], b = RAMP[i], t = Math.max(0, Math.min(1, (k - a[0]) / (b[0] - a[0])));
  return `rgb(${[1, 2, 3].map(j => Math.round(a[j] + (b[j] - a[j]) * t)).join()})`;
}
const BANDS = [[10, '#3f9f8c'], [20, '#7fb93f'], [30, '#e0a800'], [40, '#ee7a1c'], [999, '#d93a26']];
const band = v => BANDS.findIndex(b => v * 3.6 < b[0]);

/* ---------- storage ---------- */
const mem = { rides: new Map(), kv: new Map() };
const dbp = new Promise(res => {
  try {
    const q = indexedDB.open('tarmac', 1);
    q.onupgradeneeded = () => { q.result.createObjectStore('rides', { keyPath: 'id' }); q.result.createObjectStore('kv'); };
    q.onsuccess = () => res(q.result); q.onerror = q.onblocked = () => res(null);
  } catch { res(null); }
});
async function store(s, mode, fn, alt) {
  const db = await dbp; if (!db) return alt();
  return new Promise((res, rej) => { const t = db.transaction(s, mode), r = fn(t.objectStore(s)); t.oncomplete = () => res(r.result); t.onerror = t.onabort = () => rej(t.error); });
}
const DB = {
  rides: () => store('rides', 'readonly', o => o.getAll(), () => [...mem.rides.values()]),
  put: r => store('rides', 'readwrite', o => o.put(r), () => mem.rides.set(r.id, r)),
  del: id => store('rides', 'readwrite', o => o.delete(id), () => mem.rides.delete(id)),
  get: k => store('kv', 'readonly', o => o.get(k), () => mem.kv.get(k)),
  set: (k, v) => store('kv', 'readwrite', o => v == null ? o.delete(k) : o.put(v, k), () => mem.kv.set(k, v)),
};

/* ---------- small UI ---------- */
let toastT;
function toast(m, ms = 2600) { $('toast').textContent = m; $('toast').classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => $('toast').classList.remove('on'), ms); }
let onClose = null;
function sheet(html, closed) { onClose = closed || null; $('sheet').innerHTML = html; $('sheet').hidden = $('scrim').hidden = false; }
function shut(run = true) { $('sheet').hidden = $('scrim').hidden = true; const f = onClose; onClose = null; if (run && f) f(); }
$('scrim').onclick = () => shut();
addEventListener('keydown', e => { if (e.key === 'Escape' && !$('sheet').hidden) shut(); });
let view = 'ride';
function show(v) {
  view = v; document.querySelectorAll('.view').forEach(e => e.classList.toggle('on', e.id === v));
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.v === (v === 'detail' ? 'rides' : v)));
  if (v === 'rides') drawRides(); if (v === 'ride') map?.resize(); $(v).scrollTop = 0; tint();
}
document.querySelectorAll('#tabs button').forEach(b => b.onclick = () => show(b.dataset.v));

const dark = () => S.theme === 'dark' || (S.theme === 'auto' && matchMedia('(prefers-color-scheme:dark)').matches);
const themeMeta = document.querySelector('meta[name=theme-color]');
function tint() { themeMeta.content = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(); }
function applyTheme() { document.documentElement.toggleAttribute('data-dark', dark()); tint(); if (map) loadStyle(); }
matchMedia('(prefers-color-scheme:dark)').addEventListener('change', () => applyTheme());

/* ---------- map ---------- */
const OFM = 'https://tiles.openfreemap.org/styles/';
const RASTER = { version: 8, sources: { osm: { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 19, attribution: '© OpenStreetMap contributors' } }, layers: [{ id: 'osm', type: 'raster', source: 'osm' }] };
let styleP = {};
function getStyle() {
  const n = dark() ? 'dark' : 'liberty';
  return styleP[n] ||= fetch(OFM + n, { signal: AbortSignal.timeout?.(8000) }).then(r => { if (!r.ok) throw 0; return r.json(); }).catch(() => { delete styleP[n]; return RASTER; });
}
const SYD = [151.2093, -33.8688];
let map = null, me = null, pin = null, follow = true, trail = [];
const line = c => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: c } });
function overlays() {
  if (!map || map.getSource('route')) return;
  const cap = { 'line-cap': 'round', 'line-join': 'round' }, d = dark();
  map.addSource('route', { type: 'geojson', data: line(route ? route.c.map(p => [p[1], p[0]]) : []) });
  map.addSource('trail', { type: 'geojson', data: line(trail) });
  map.addLayer({ id: 'routeB', type: 'line', source: 'route', layout: cap, paint: { 'line-color': d ? '#0c1433' : '#fff', 'line-width': 12 } });
  map.addLayer({ id: 'route', type: 'line', source: 'route', layout: cap, paint: { 'line-color': d ? '#7d9cff' : '#2f5bea', 'line-width': 7.5 } });
  map.addLayer({ id: 'trail', type: 'line', source: 'trail', layout: cap, paint: { 'line-color': d ? '#f2cf40' : '#14181a', 'line-width': 4.5 } });
}
let styleN = 0;
async function loadStyle() { const n = ++styleN, st = await getStyle(); if (n === styleN && map) { map.setStyle(st, { diff: false }); map.once('style.load', overlays); } }
function initMap() {
  try {
    const c = S.last || SYD;
    map = new maplibregl.Map({ container: 'map', center: c, zoom: S.last ? 15 : 11, attributionControl: { compact: true }, style: { version: 8, sources: {}, layers: [] }, pitchWithRotate: false });
  } catch { map = null; $('nomap').hidden = false; return; }
  map.on('error', () => {});
  map.on('dragstart', () => { follow = false; $('recenter').hidden = !fix; });
  let hold; const cancel = () => clearTimeout(hold);
  map.on('touchstart', e => { cancel(); if (e.points?.length === 1 && !nav) hold = setTimeout(() => dropPin(e.lngLat), 650); });
  ['touchend', 'touchmove', 'touchcancel', 'movestart'].forEach(k => map.on(k, cancel));
  map.on('contextmenu', e => { cancel(); if (!nav) dropPin(e.lngLat); });
  const el = document.createElement('div'); el.className = 'me'; el.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 2.5 4.5 20.5 12 16.5l7.5 4z"/></svg>';
  me = new maplibregl.Marker({ element: el, rotationAlignment: 'map', pitchAlignment: 'map' });
  loadStyle();
}
function setLine(id, c) { map?.getSource(id)?.setData(line(c)); }
function camera(ms = 900) {
  if (!map || !fix || !follow || view !== 'ride' || document.body.classList.contains('full')) return;
  const on = rec && !rec.pausedAt || nav, h = map.getContainer().clientHeight, v = speedo.v;
  const o = { center: [fix.lng, fix.lat], duration: ms, easing: t => t, zoom: on ? 17.2 - Math.min(1.7, v / 9) : Math.max(15.5, Math.min(17, map.getZoom())), pitch: on && S.head ? 48 : 0,
    padding: { top: nav ? h * .42 : 90, bottom: 40, left: 0, right: 0 } };
  if (S.head && on) { if (speedo.heading != null) o.bearing = speedo.heading; } else o.bearing = 0;
  map.easeTo(o);
}
$('recenter').onclick = () => { follow = true; $('recenter').hidden = true; camera(500); };

/* ---------- GPS ---------- */
const speedo = new T.Speedo();
let fix = null, fixAt = 0, watch = null, watchAt = 0, gpsErr = null, fixes = 0, demo = null;
const framed = (() => { try { return self !== top; } catch { return true; } })();
const ios = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const inApp = matchMedia('(display-mode:standalone)').matches || navigator.standalone === true;
const blocked = () => !isSecureContext ? 'This page was opened as a file or over plain http. Phones only give location to https links, so open Tarmac from its web address.'
  : !('geolocation' in navigator) ? 'This browser has no location support. Open the link in Safari or Chrome.' : null;

function gpsOn() {
  const b = blocked(); if (b) { gpsErr = { code: 0, message: b }; chip(); gpsHelp(); return false; }
  if (watch != null) return true;
  watchAt = Date.now(); gpsErr = null; chip();
  watch = navigator.geolocation.watchPosition(gotFix, gotErr, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
  return true;
}
function gpsOff() { if (watch != null) navigator.geolocation.clearWatch(watch); watch = null; }
function gotFix(p) {
  if (demo) return;
  const c = p.coords, now = Date.now(); let t = p.timestamp;
  if (!(Math.abs(now - t) < 60000)) t = now; // some phones report odd clocks
  if (!S.gpsOk) { S.gpsOk = true; saveS(); }
  take({ lat: c.latitude, lng: c.longitude, acc: c.accuracy, speed: c.speed, heading: c.heading, alt: c.altitude, altAcc: c.altitudeAccuracy, t });
}
function gotErr(e) {
  if (demo) return;
  gpsErr = { code: e.code, message: e.message };
  if (e.code === 1) { gpsOff(); S.gpsOk = false; saveS(); if (rec && !rec.pts.length) endRide(); gpsHelp(); } // "no signal" and "timeout" sort themselves out, so just keep listening
  chip();
}
// If the phone goes quiet, restart the GPS rather than sitting there dead.
setInterval(() => { if (watch != null && !demo && !document.hidden && Date.now() - Math.max(fixAt, watchAt) > 15000) { gpsOff(); gpsOn(); } }, 5000);

function take(f) {
  const first = !fix; fix = f; fixAt = Date.now(); fixes++; gpsErr = null;
  const v = speedo.push(f);
  if (f.acc < 200) S.last = [f.lng, f.lat];
  if (first) saveS();
  if (rec && rec.add(f, v, speedo.raw)) { trail.push([f.lng, f.lat]); setLine('trail', trail); }
  if (me) { me.setLngLat([f.lng, f.lat]).setRotation(speedo.heading ?? 0); if (!me._map && map) me.addTo(map); }
  if (first && follow && map) map.jumpTo({ center: [f.lng, f.lat], zoom: 16 });
  if (nav) guide(f, v);
  limit(v); camera(first ? 0 : 900); chip(); paint();
}
function chip() {
  const c = $('gps'), s = c.lastElementChild, age = Date.now() - fixAt; let k = '', t = 'Turn on GPS';
  if (demo) { k = 'ok'; t = 'Demo, tap to stop'; }
  else if (gpsErr && gpsErr.code <= 1) { k = 'bad'; t = 'Location blocked, tap to fix'; }
  else if (watch != null) {
    if (!fix || age > 6000) { k = 'wait'; t = 'Finding GPS'; }
    else if (fix.acc <= 12) { k = 'good'; t = 'GPS strong'; } else if (fix.acc <= 35) { k = 'ok'; t = 'GPS ok'; } else { k = 'bad'; t = 'GPS weak'; }
  }
  c.className = 'chip ' + k; s.textContent = t;
}
$('gps').onclick = () => { if (demo) return stopDemo(); if (watch == null && !gpsErr) gpsOn(); else if (gpsErr && gpsErr.code <= 1) gpsHelp(); else gpsInfo(); };
function gpsHelp() {
  const b = blocked();
  const steps = framed ? ['This is running inside another app\'s preview, which never passes location through.', 'Open the web address directly in Safari or Chrome.']
    : ios ? ['Open the iPhone Settings app, then Privacy &amp; Security, then Location Services. Make sure it\'s on.', 'In that same list tap <b style="font:inherit;font-weight:600">Safari Websites</b> (or Chrome), choose While Using the App, and turn on Precise Location.', 'Come back here and tap Try again. If it still says no, close Tarmac completely and reopen it.']
    : ['Swipe down and make sure Location is on.', 'Tap the icon beside the web address, then Permissions, then allow Location.', 'Pick Precise if it asks, then tap Try again.'];
  sheet(`<h2>Location is blocked</h2><p>${b ? esc(b) : 'Your phone said no to location for this page. It takes a few taps to undo:'}</p>${b ? '' : `<ol>${steps.map(s => `<li>${s}</li>`).join('')}</ol>`}<button class="btn" id="again">Try again</button>`);
  $('again').onclick = () => { shut(); gpsErr = null; gpsOn(); };
}
function gpsInfo() {
  const rows = () => [['Status', $('gps').textContent.trim()], ['Accuracy', fix ? '±' + Math.round(fix.acc) + ' m' : 'no fix yet'], ['Speed comes from', speedo.source], ['Readings so far', fixes], ['Last reading', fix ? Math.max(0, Math.round((Date.now() - fixAt) / 1000)) + ' s ago' : '-'], ['Last problem', gpsErr ? gpsErr.message || 'code ' + gpsErr.code : 'none']]
    .map(r => `<dt>${r[0]}</dt><dd>${esc(r[1])}</dd>`).join('');
  sheet(`<h2>GPS check</h2><p id="tip"></p><dl id="dl"></dl><button class="btn" id="ok">Done</button>`, () => clearInterval(iv));
  const up = () => { $('dl').innerHTML = rows(); $('tip').textContent = !fix ? 'Looking for satellites. Go outside with a clear view of the sky; the first fix can take up to a minute.' : fix.acc > 500 ? 'Accuracy is very rough. Turn on Precise Location for your browser in phone settings.' : fix.acc > 35 ? 'Weak signal. Move away from buildings or give it a minute.' : 'All good. You\'re ready to ride.'; };
  const iv = setInterval(up, 1000); up(); $('ok').onclick = () => shut();
}
$('diag').onclick = () => { if (gpsOn()) gpsInfo(); };

/* ---------- keep screen awake ---------- */
let lock = null;
async function awake(on) {
  try { if (on && !document.hidden) { if (!lock || lock.released) lock = await navigator.wakeLock.request('screen'); } else if (!on) { await lock?.release(); lock = null; } }
  catch { if (on && !awake.told) { awake.told = 1; toast('Turn off auto-lock in phone settings so the screen stays on', 5000); } }
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { saveActive(); return; }
  if (rec || nav) awake(true);
  if (watch != null) { gpsOff(); gpsOn(); }
});
addEventListener('pagehide', () => saveActive());

/* ---------- sound ---------- */
let ac = null;
function unlock() {
  try { ac ||= new (window.AudioContext || webkitAudioContext)(); ac.resume(); } catch {}
  if (S.voice && window.speechSynthesis && !unlock.done) { unlock.done = 1; const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); }
}
function beep() { try { const o = ac.createOscillator(), g = ac.createGain(); o.frequency.value = 880; g.gain.setValueAtTime(.25, ac.currentTime); g.gain.exponentialRampToValueAtTime(.001, ac.currentTime + .35); o.connect(g).connect(ac.destination); o.start(); o.stop(ac.currentTime + .36); } catch {} navigator.vibrate?.(200); }
function say(t) { if (!S.voice || !window.speechSynthesis) return; try { speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(t); u.lang = navigator.language || 'en-AU'; speechSynthesis.speak(u); } catch {} }
let lastBeep = 0;
function limit(v) { if (S.limit > 0 && v * K() > S.limit && Date.now() - lastBeep > 6000) { lastBeep = Date.now(); beep(); toast('Over ' + S.limit + ' ' + U()); } }

/* ---------- riding ---------- */
let rec = null, savedAt = 0;
const saveActive = () => { if (rec && !demo) { savedAt = Date.now(); return DB.set('active', rec.toJSON()).catch(() => {}); } };
function begin() {
  unlock(); if (!demo && !gpsOn()) return;
  rec = new T.Recorder(Date.now()); trail = []; setLine('trail', trail); follow = true; $('recenter').hidden = true;
  navigator.storage?.persist?.(); awake(true); mode(); camera(500);
  if (!fix) toast('Ride started. Waiting for GPS, best outdoors.', 4000);
}
function mode() {
  const p = rec && rec.pausedAt != null;
  $('start').hidden = !!rec; $('pause').hidden = $('pocketOn').hidden = !rec || p; $('resume').hidden = $('finish').hidden = !p;
  document.body.classList.toggle('riding', !!rec || !!nav); document.body.classList.toggle('navving', !!nav);
  $('nav').hidden = !nav; $('where').hidden = !!nav; $('etaCell').hidden = !nav; $('climbCell').hidden = !!nav;
  paint(); map?.resize();
}
$('start').onclick = begin;
$('pause').onclick = () => { rec.pause(Date.now()); saveActive(); mode(); };
$('resume').onclick = () => { unlock(); rec.resume(Date.now()); awake(true); if (!demo) gpsOn(); mode(); };
$('finish').onclick = () => {
  if (demo) { stopDemo(); return; }
  const short = rec.dist < 50;
  sheet(`<h2>${short ? 'That was a short one' : 'Nice ride'}</h2><div class="nums"><div><b>${dst(rec.dist)}</b><em>${DU()}</em></div><div><b>${hms(rec.moving)}</b><em>riding</em></div><div><b>${spd(rec.top, 1)}</b><em>top ${U()}</em></div></div>
  <button class="btn" id="save">Save ride</button><button class="btn quiet" id="bin">Discard</button>`);
  $('save').onclick = async () => {
    const h = new Date(rec.start).getHours(); rec.end = rec.pausedAt || Date.now(); rec.pausedAt = null;
    rec.name = (h < 5 ? 'Night' : h < 11 ? 'Morning' : h < 14 ? 'Midday' : h < 18 ? 'Arvo' : 'Evening') + ' ride';
    const r = rec.toJSON();
    try { await DB.put(r); } catch { rec.pausedAt = rec.end; rec.end = null; return toast('Couldn\'t save, phone storage may be full'); }
    shut(false); endRide(); detail(r);
  };
  let sure = 0; $('bin').onclick = e => { if (!sure++) { e.target.textContent = 'Tap again to delete this ride'; return; } shut(false); endRide(); };
};
function endRide() { rec = null; if (pocket) pocketMode(false); DB.set('active', null).catch(() => {}); trail = []; setLine('trail', trail); if (nav) endNav(); awake(false); document.body.classList.remove('full'); mode(); if (map) map.easeTo({ pitch: 0, bearing: 0 }); }

/* ---------- pocket mode: page stays awake and tracking, but black and deaf to taps ---------- */
let pocket = false, dimT, drag = null;
const wakeup = () => { $('pocket').classList.remove('off'); clearTimeout(dimT); dimT = setTimeout(() => $('pocket').classList.add('off'), 5000); };
async function pocketMode(on) {
  pocket = on; $('pocket').hidden = !on; drag = null; $('knob').style.transform = ''; clearTimeout(dimT);
  themeMeta.content = on ? '#000000' : getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
  if (!on) return camera(0);
  $('pmsg').textContent = 'Still recording. Put it away, but don\'t press the side button.'; paint(); wakeup();
  await awake(true);
  if (!lock || lock.released) { $('pmsg').textContent = 'This phone won\'t let me hold the screen on. Turn off Low Power Mode, or set Auto-Lock to Never for the ride.'; wakeup(); }
}
$('pocketOn').onclick = () => { unlock(); pocketMode(true); };
$('pocket').addEventListener('touchstart', e => e.preventDefault(), { passive: false });
$('pocket').addEventListener('pointerdown', e => {
  const hid = $('pocket').classList.contains('off'); wakeup();
  if (!hid && e.isPrimary && e.target.closest('#knob')) { drag = { id: e.pointerId, x: e.clientX, y: e.clientY }; $('pocket').setPointerCapture(e.pointerId); }
});
$('pocket').addEventListener('pointermove', e => {
  if (!drag || e.pointerId !== drag.id) return;
  const max = $('slide').clientWidth - 72, x = Math.max(0, Math.min(max, e.clientX - drag.x));
  if (Math.abs(e.clientY - drag.y) > 90) { drag = null; $('knob').style.transform = ''; return; }
  $('knob').style.transform = `translateX(${x}px)`; drag.done = x > max * .92; wakeup();
});
['pointerup', 'pointercancel'].forEach(k => $('pocket').addEventListener(k, e => { if (!drag) return; const ok = drag.done && k === 'pointerup'; drag = null; $('knob').style.transform = ''; if (ok) pocketMode(false); }));

let shown = '';
function paint() {
  const now = Date.now(), stale = fix && now - fixAt > 5000, v = stale ? 0 : speedo.v, s = spd(v, 1).split('.');
  $('sInt').textContent = s[0]; $('sDec').textContent = '.' + s[1];
  $('speed').classList.toggle('three', s[0].length > 2); $('speed').classList.toggle('stale', !!stale && !!rec);
  const c = ramp(v); if (c !== shown) { shown = c; document.documentElement.style.setProperty('--field', c); }
  $('unit').textContent = U();
  $('top1').textContent = spd(rec?.top || 0, 1); $('avg1').textContent = spd(rec?.avg || 0, 1);
  $('dist1').innerHTML = dst(rec?.dist || 0) + `<u>${DU()}</u>`; $('time1').textContent = hms(rec?.moving || 0);
  if (pocket) $('pstat').textContent = hms(rec?.moving || 0) + '   ' + dst(rec?.dist || 0) + ' ' + DU();
  $('climb1').innerHTML = (mi() ? Math.round((rec?.gain || 0) * 3.281) + '<u>ft</u>' : Math.round(rec?.gain || 0) + '<u>m</u>');
}
setInterval(() => { chip(); paint(); if (rec && Date.now() - savedAt > 3000) saveActive(); }, 1000);
$('expand').onclick = () => { document.body.classList.toggle('full'); map?.resize(); camera(0); };

/* ---------- search and directions ---------- */
let route = null, nav = false, dest = null, offN = 0, rerouteAt = 0, spoke = {}, busy = false;
const J = (u, ms = 12000) => { const a = new AbortController(), t = setTimeout(() => a.abort(), ms); return fetch(u, { signal: a.signal }).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); }).finally(() => clearTimeout(t)); };
const recents = () => S.recent || (S.recent = []);
$('where').onclick = () => {
  gpsOn();
  sheet(`<h2>Where to?</h2><form id="sf"><input type="search" id="q" placeholder="Street, suburb or place" enterkeyhint="search" autocomplete="off" aria-label="Destination"><button>Search</button></form><div id="hits"></div><p style="margin-top:12px">Or press and hold anywhere on the map.</p>`);
  hits(recents()); $('q').focus();
  $('sf').onsubmit = async e => {
    e.preventDefault(); const q = $('q').value.trim(); if (!q) return; $('q').blur(); $('hits').innerHTML = '<p>Searching</p>';
    try { const h = await find(q); if ($('hits')) h.length ? hits(h) : $('hits').innerHTML = '<p>Nothing found. Try adding the suburb.</p>'; }
    catch { if ($('hits')) $('hits').innerHTML = `<p>${navigator.onLine ? 'Search isn\'t answering. Try again in a moment, or hold on the map to pick a spot.' : 'You\'re offline. Search needs internet.'}</p>`; }
  };
};
function hits(h) { $('hits').innerHTML = h.map((x, i) => `<button class="hit" data-i="${i}"><strong>${esc(x.name)}</strong><span>${esc([x.sub, fix ? near(T.hav(fix.lat, fix.lng, x.lat, x.lng)) + ' away' : ''].filter(Boolean).join(' · '))}</span></button>`).join(''); $('hits').querySelectorAll('.hit').forEach(b => b.onclick = () => { const x = h[b.dataset.i]; S.recent = [x, ...recents().filter(r => r.name !== x.name || r.sub !== x.sub)].slice(0, 6); saveS(); plan(x); }); }
async function find(q) {
  const c = fix ? [fix.lng, fix.lat] : S.last;
  const box = r => c ? `&viewbox=${c[0] - r},${c[1] + r},${c[0] + r},${c[1] - r}` : '';
  const nm = async x => (await J('https://nominatim.openstreetmap.org/search?format=jsonv2&limit=7&q=' + encodeURIComponent(q) + x)).map(o => { const p = o.display_name.split(', '); return { name: o.name || p.slice(0, 2).join(' '), sub: p.slice(1, 4).join(', '), lat: +o.lat, lng: +o.lon }; });
  try { let r = c ? await nm(box(.35) + '&bounded=1') : []; if (!r.length) { if (c) await new Promise(k => setTimeout(k, 1100)); r = await nm(box(1.5)); } return r; }
  catch {
    const g = await J('https://photon.komoot.io/api/?limit=7&q=' + encodeURIComponent(q) + (c ? `&lat=${c[1]}&lon=${c[0]}` : ''));
    return g.features.map(f => { const p = f.properties; return { name: p.name || [p.housenumber, p.street].filter(Boolean).join(' '), sub: [p.street, p.district || p.city, p.state].filter(Boolean).join(', '), lng: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] }; });
  }
}
function dropPin(ll) { navigator.vibrate?.(20); plan({ name: 'Dropped pin', lat: ll.lat, lng: ll.lng }); }
const ask = (a, b) => J(`https://routing.openstreetmap.de/routed-bike/route/v1/driving/${a.lng.toFixed(6)},${a.lat.toFixed(6)};${b.lng.toFixed(6)},${b.lat.toFixed(6)}?overview=full&steps=true&geometries=geojson`, 15000).then(r => { if (r.code !== 'Ok') throw new Error('none'); return new T.Route(r.routes[0], b); });
async function plan(d) {
  dest = d; follow = false; setPin(d); $('sheet').innerHTML = '';
  sheet(`<h2>${esc(d.name)}</h2><p>${fix ? 'Finding the best bike route' : 'Waiting for your GPS position'}</p>`, clearPlan);
  if (!fix && !gpsOn()) return;
  for (let i = 0; i < 40 && !fix && dest === d; i++) await new Promise(r => setTimeout(r, 500));
  if (dest !== d) return;
  try {
    if (!fix) throw new Error('gps');
    const r = await ask(fix, d); if (dest !== d) return; route = r;
    setLine('route', r.c.map(p => [p[1], p[0]])); follow = false; map?.setPadding({ top: 0, bottom: 0, left: 0, right: 0 }); fit(map, r.c, { top: 130, bottom: 50, left: 40, right: 40 });
    sheet(`<h2>${esc(d.name)}</h2>${d.sub ? `<p>${esc(d.sub)}</p>` : ''}<div class="nums"><div><b>${dst(r.dist, 1)}</b><em>${DU()}</em></div><div><b>${Math.max(1, Math.round(r.dur / 60))}</b><em>min by bike</em></div></div><button class="btn" id="goNav">${rec ? 'Start directions' : 'Start ride with directions'}</button><button class="btn quiet" id="noNav">Cancel</button>`, clearPlan);
    $('scrim').hidden = true; $('noNav').onclick = () => shut(); $('goNav').onclick = () => { shut(false); startNav(); };
  } catch (e) {
    if (dest !== d) return;
    sheet(`<h2>No route yet</h2><p>${e.message === 'gps' ? 'I need a GPS position first. Step outside and try again.' : e.message === 'none' ? 'There\'s no bike route to that spot. Try a point nearer a road.' : navigator.onLine ? 'The free route server didn\'t answer. Give it a few seconds.' : 'You\'re offline. Directions need internet to plan the route.'}</p><button class="btn" id="re">Try again</button>`, clearPlan);
    $('re').onclick = () => { onClose = null; plan(d); };
  }
}
function setPin(d) { pin?.remove(); pin = null; if (!map || !d) return; const e = document.createElement('div'); e.className = 'pin'; e.innerHTML = '<svg viewBox="0 0 24 31"><path d="M12 1.5a9.5 9.5 0 0 0-9.500 9.500c0 7 9.500 18.500 9.500 18.500s9.500-11.500 9.500-18.500A9.500 9.500 0 0 0 12 1.500z"/><circle cx="12" cy="11" r="3.500" fill="#fff"/></svg>'; pin = new maplibregl.Marker({ element: e, anchor: 'bottom' }).setLngLat([d.lng, d.lat]).addTo(map); }
function clearPlan() { dest = null; route = null; setPin(null); setLine('route', []); follow = true; camera(500); }
function fit(m, c, padding) { if (!m || !c.length) return; const b = new maplibregl.LngLatBounds(); c.forEach(p => b.extend([p[1], p[0]])); try { m.fitBounds(b, { padding, duration: 500, maxZoom: 17, pitch: 0, bearing: 0 }); } catch { m.fitBounds(b, { duration: 0 }); } }
const ICON = { up: 'M12 21V4M6 10l6-6 6 6', left: 'M18 21v-8a4 4 0 0 0-4-4H5M10 4 5 9l5 5', right: 'M6 21v-8a4 4 0 0 1 4-4h9M14 4l5 5-5 5', sleft: 'M17 21v-6L7 5M7 12V5h7', sright: 'M7 21v-6L17 5M10 5h7v7', uturn: 'M17 21V9a5 5 0 0 0-10 0v7M3 12l4 4 4-4', round: 'M12 21v-5M12 16a5 5 0 1 1 5-5M14 8l3 3 3-3', flag: 'M6 21V4h12l-3 4 3 4H6' };
function startNav() { nav = true; spoke = {}; offN = 0; follow = true; $('recenter').hidden = true; if (!rec) begin(); else { unlock(); awake(true); } mode(); say(route.steps[0].text); if (fix) guide(fix, speedo.v); camera(600); }
function endNav() { nav = false; clearPlan(); mode(); if (!rec) awake(false); }
$('navend').onclick = endNav;
function guide(f, v) {
  const p = route.progress(f.lat, f.lng), n = p.next;
  if (n.icon === 'flag' && p.left < 25 && p.off < 40) { say('You have arrived'); toast('You\'ve arrived at ' + dest.name, 5000); return endNav(); }
  $('navicon').innerHTML = `<path d="${ICON[n.icon]}"/>`; $('navdist').textContent = near(p.to); $('navtext').textContent = n.icon === 'flag' ? 'to ' + dest.name : n.text;
  const pace = Math.max(3, rec && rec.moving > 120000 ? rec.avg : route.dist / Math.max(1, route.dur));
  $('eta1').innerHTML = dst(p.left, 1) + `<u>${DU()}, ${Math.max(1, Math.round(p.left / pace / 60))} min</u>`;
  const k = Math.round(n.at), s = spoke[k] || 0, close = Math.max(30, v * 6), far = Math.max(180, v * 22);
  const words = n.icon === 'flag' ? 'you will arrive' : n.text.charAt(0).toLowerCase() + n.text.slice(1);
  if (p.to < close && s < 2) { spoke[k] = 2; say(n.icon === 'flag' ? 'Almost there' : n.text); }
  else if (p.to < far && p.to > close * 1.5 && s < 1) { spoke[k] = 1; say('In ' + near(p.to).replace(/ m$/, ' metres').replace(/ km$/, ' kilometres').replace(/ ft$/, ' feet').replace(/ mi$/, ' miles') + ', ' + words); }
  if (p.off > Math.max(45, f.acc * 1.5)) offN++; else offN = 0;
  if (offN >= 4 && !busy && !demo && Date.now() - rerouteAt > 15000) {
    busy = true; rerouteAt = Date.now(); $('navtext').textContent = 'Finding a new way'; const d = dest;
    ask(f, d).then(r => { if (!nav || dest !== d) return; route = r; spoke = {}; offN = 0; setLine('route', r.c.map(q => [q[1], q[0]])); say('New route. ' + r.steps[0].text); }).catch(() => {}).finally(() => busy = false);
  }
}

/* ---------- rides ---------- */
const when = t => new Date(t).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
function mini(p) {
  if (p.length < 2) return '<svg viewBox="0 0 60 60"></svg>';
  const k = Math.cos(p[0][0] * Math.PI / 180), n = Math.ceil(p.length / 80), q = p.filter((_, i) => i % n === 0 || i === p.length - 1).map(a => [a[1] * k, -a[0]]);
  const xs = q.map(a => a[0]), ys = q.map(a => a[1]), x0 = Math.min(...xs), y0 = Math.min(...ys), w = Math.max(...xs) - x0, h = Math.max(...ys) - y0, z = 54 / Math.max(w, h, 1e-6);
  return `<svg viewBox="0 0 60 60" aria-hidden="true"><path d="M${q.map(a => ((a[0] - x0) * z + (60 - w * z) / 2).toFixed(1) + ' ' + ((a[1] - y0) * z + (60 - h * z) / 2).toFixed(1)).join('L')}"/></svg>`;
}
async function drawRides() {
  const rs = (await DB.rides().catch(() => [])).sort((a, b) => b.start - a.start);
  const day = new Date(); day.setHours(0, 0, 0, 0); const days = [...Array(7)].map((_, i) => { const d = new Date(day); d.setDate(d.getDate() - 6 + i); return d; });
  const tot = days.map(d => { const e = new Date(d); e.setDate(e.getDate() + 1); return rs.filter(r => r.start >= +d && r.start < +e).reduce((s, r) => s + r.dist, 0); });
  const wk = rs.filter(r => r.start >= +days[0]), mx = Math.max(...tot, 1);
  $('week').innerHTML = `<div class="big">${dst(tot.reduce((a, b) => a + b, 0), 1)}<u>${DU()}</u></div><p>Last 7 days, ${wk.length} ride${wk.length === 1 ? '' : 's'}, ${hms(wk.reduce((s, r) => s + r.moving, 0))} riding</p><div class="bars">${days.map((d, i) => `<div class="${tot[i] ? '' : 'z'}"><i style="height:${(tot[i] / mx * 70).toFixed()}%"></i>${d.toLocaleDateString([], { weekday: 'short' }).slice(0, 2)}</div>`).join('')}</div>`;
  const m = f => rs.length ? Math.max(...rs.map(f)) : 0;
  $('bests').innerHTML = [['Top speed', spd(m(r => r.top), 1), U()], ['Longest ride', dst(m(r => r.dist), 1), DU()], ['All rides', dst(rs.reduce((s, r) => s + r.dist, 0), 0), DU()]].map(x => `<div><em>${x[0]}</em><b>${x[1]}<u>${x[2]}</u></b></div>`).join('');
  $('list').innerHTML = rs.length ? rs.map((r, i) => `<button class="item" data-i="${i}">${mini(r.pts)}<div><strong>${esc(r.name)}</strong><p>${esc(when(r.start))}</p><b>${dst(r.dist, 1)}<u>${DU()}</u></b><b>${hms(r.moving)}</b><b>${spd(r.top)}<u>top</u></b></div></button>`).join('') : '<div class="empty"><strong>No rides yet</strong>Tap Ride, then Start ride. It shows up here when you finish.</div>';
  $('list').querySelectorAll('.item').forEach(b => b.onclick = () => detail(rs[b.dataset.i]));
}
let cur = null, dm = null;
function detail(r) {
  cur = r; show('detail'); $('dname').value = r.name; $('dwhen').textContent = when(r.start);
  const el = (r.end || r.start) - r.start - (r.pausedMs || 0), avg = r.moving ? r.dist / (r.moving / 1000) : 0;
  $('dstats').innerHTML = [['Distance', dst(r.dist), DU()], ['Riding time', hms(r.moving), ''], ['Total time', hms(el), ''], ['Top speed', spd(r.top, 1), U()], ['Average', spd(avg, 1), U()], ['Climb', Math.round(r.gain * (mi() ? 3.281 : 1)), mi() ? 'ft' : 'm']].map(x => `<div><em>${x[0]}</em><b>${x[1]}<u>${x[2]}</u></b></div>`).join('') ;
  $('key').innerHTML = BANDS.map((b, i) => `<span style="border-color:${b[1]}">${i === 4 ? Math.round(40 / 3.6 * K()) + '+' : 'to ' + Math.round(b[0] / 3.6 * K())}${i === 4 ? ' ' + U() : ''}</span>`).join('');
  chart(r.pts); const sp = T.splits(r.pts, UL()), best = Math.max(...sp.map(s => s.d / s.ms), 1e-9);
  $('splith').textContent = mi() ? 'Mile splits' : 'Kilometre splits'; $('splith').hidden = !sp.length;
  $('splits').innerHTML = sp.map((s, i) => { const v = s.d / (s.ms / 1000); return `<div class="sp"><span>${s.part ? dst(s.d, 1) : i + 1}</span><i style="width:${(s.d / s.ms / best * 100).toFixed()}%;background:${BANDS[band(v)][1]}"></i><span>${spd(v, 1)}</span></div>`; }).join('');
  dm?.remove(); dm = null; $('dmap').innerHTML = ''; $('dmap').hidden = $('key').hidden = r.pts.length < 2 || !map; if ($('dmap').hidden) return;
  dm = new maplibregl.Map({ container: 'dmap', style: { version: 8, sources: {}, layers: [] }, center: [r.pts[0][1], r.pts[0][0]], zoom: 14, attributionControl: { compact: true }, cooperativeGestures: false, dragRotate: false });
  const M = dm; dm.on('error', () => {});
  getStyle().then(st => { if (dm !== M) return; M.setStyle(st, { diff: false }); M.once('style.load', () => {
    const fs = []; let run = null;
    for (let i = 1; i < r.pts.length; i++) { const a = r.pts[i - 1], b = r.pts[i], k = band(b[3]); if (run && run.k === k) run.c.push([b[1], b[0]]); else { run = { k, c: [[a[1], a[0]], [b[1], b[0]]] }; fs.push(run); } }
    M.addSource('r', { type: 'geojson', data: { type: 'FeatureCollection', features: fs.map(f => ({ ...line(f.c), properties: { c: BANDS[f.k][1] } })) } });
    const cap = { 'line-cap': 'round', 'line-join': 'round' };
    M.addLayer({ id: 'rb', type: 'line', source: 'r', layout: cap, paint: { 'line-color': dark() ? '#000' : '#fff', 'line-width': 9 } });
    M.addLayer({ id: 'r', type: 'line', source: 'r', layout: cap, paint: { 'line-color': ['get', 'c'], 'line-width': 5.5 } });
    fit(M, r.pts, 34);
  }); });
}
function chart(p) {
  if (p.length < 3) { $('chart').innerHTML = '<p class="fine">Not enough GPS points to draw this one.</p>'; return; }
  const W = $('chart').clientWidth || 340, H = 150, L = 30, B = 22, n = Math.min(160, p.length), D = p[p.length - 1][5] || 1, mx = Math.max(10, Math.ceil(Math.max(...p.map(a => a[3])) * K() / 10) * 10);
  const b = [...Array(n)].map(() => [0, 0]); p.forEach(a => { const i = Math.min(n - 1, a[5] / D * n | 0); b[i][0] += a[3]; b[i][1]++; });
  let last = p[1][3]; const y = v => (H - B) * (1 - v * K() / mx) + 4, pts = b.map((q, i) => { if (q[1]) last = q[0] / q[1]; return [L + (W - L) * i / (n - 1), y(last)]; });
  const path = pts.map(q => q.map(z => z.toFixed(1)).join(' ')).join('L');
  $('chart').innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Speed over distance"><defs><linearGradient id="g" x1="0" y1="${y(50 / 3.6)}" x2="0" y2="${y(0)}" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#d93a26"/><stop offset=".3" stop-color="#ee7a1c"/><stop offset=".5" stop-color="#e0a800"/><stop offset=".75" stop-color="#7fb93f"/><stop offset="1" stop-color="#3f9f8c"/></linearGradient></defs>
  ${[0, mx / 2, mx].map(t => `<path d="M${L} ${y(t / K())}H${W}" stroke="var(--line)"/><text x="0" y="${y(t / K()) + 4}">${t}</text>`).join('')}<path d="M${L} ${y(0)}L${path}L${W} ${y(0)}Z" fill="url(#g)" opacity=".28"/><path d="M${path}" fill="none" stroke="url(#g)" stroke-width="2.5" stroke-linejoin="round"/><text x="${L}" y="${H}">0</text><text x="${W}" y="${H}" text-anchor="end">${dst(D, 1)} ${DU()}</text></svg>`;
}
$('back').onclick = () => show('rides');
$('dname').onchange = () => { cur.name = $('dname').value.trim() || 'Ride'; DB.put(cur).catch(() => toast('Couldn\'t save the name')); };
$('share').onclick = async () => {
  const f = new File([T.gpx(cur)], cur.name.replace(/[^\w ]/g, '').trim().replace(/ +/g, '-') + '-' + new Date(cur.start).toISOString().slice(0, 10) + '.gpx', { type: 'application/gpx+xml' });
  try { if (navigator.canShare?.({ files: [f] })) return await navigator.share({ files: [f] }); } catch (e) { if (e.name === 'AbortError') return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 9000);
};
$('del').onclick = () => { sheet('<h2>Delete this ride?</h2><p>It only lives on this phone, so it can\'t be brought back.</p><button class="btn" id="yes">Delete</button><button class="btn quiet" id="no">Keep it</button>'); $('no').onclick = () => shut(); $('yes').onclick = async () => { await DB.del(cur.id); shut(); show('rides'); }; };

/* ---------- settings ---------- */
$('setUnit').value = S.unit; $('setTheme').value = S.theme; $('setHead').checked = S.head; $('setVoice').checked = S.voice; $('setLimit').value = S.limit;
$('setUnit').onchange = e => { S.unit = e.target.value; saveS(); paint(); };
$('setTheme').onchange = e => { S.theme = e.target.value; saveS(); applyTheme(); };
$('setHead').onchange = e => { S.head = e.target.checked; saveS(); };
$('setVoice').onchange = e => { S.voice = e.target.checked; saveS(); };
$('setLimit').onchange = e => { S.limit = Math.max(0, +e.target.value || 0); e.target.value = S.limit; saveS(); unlock(); };

/* ---------- demo: made-up ride so you can see it work indoors; never saved ---------- */
function startDemo() {
  gpsOff(); fix = null; Object.assign(speedo, new T.Speedo()); show('ride');
  const c = [-33.8975, 151.2345]; let a = 0, v = 0, n = 0;
  const pos = q => [c[0] + .0042 * Math.sin(q) + .0009 * Math.sin(3 * q), c[1] + .0062 * Math.cos(q)];
  const step = () => {
    n++; const want = n < 4 ? 0 : 7.5 + 4.5 * Math.sin(n / 9) + (n % 60 > 48 ? -7 : 0); v += Math.max(-2.4, Math.min(1.7, Math.max(0, want) - v));
    const p0 = pos(a), q = pos(a + .001), per = T.hav(...p0, ...q) / .001; a += v / per; const p = pos(a), h = pos(a + .001);
    take({ lat: p[0], lng: p[1], acc: 5, speed: v, heading: T.bearing(...p, ...h), alt: 40 + 9 * Math.sin(a * 2), altAcc: 4, t: Date.now() });
  };
  demo = setInterval(step, 1000); step(); begin(); toast('Demo ride: made-up data, nothing is saved', 3500);
}
function stopDemo() { clearInterval(demo); demo = null; fix = null; Object.assign(speedo, new T.Speedo()); me?.remove(); endRide(); if (S.gpsOk) gpsOn(); chip(); }
$('demo').onclick = startDemo;

/* ---------- boot ---------- */
document.documentElement.toggleAttribute('data-dark', dark());
initMap(); tint(); mode();
if (S.gpsOk) gpsOn();
DB.get('active').then(o => {
  if (!o || rec || demo) return;
  if (!o.pts?.length) return DB.set('active', null);
  rec = T.Recorder.from(o); if (rec.pausedAt == null) rec.pause(Math.max(o.start, o.pts[o.pts.length - 1][2]));
  trail = rec.pts.map(p => [p[1], p[0]]); setLine('trail', trail); mode(); toast('Your ride is safe. Tap Resume to keep going.', 5000);
}).catch(() => {});
if ('serviceWorker' in navigator && isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});
window.__t = { get rec() { return rec; }, get map() { return map; }, get route() { return route; }, speedo };
}
