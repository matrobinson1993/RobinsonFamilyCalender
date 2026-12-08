'use strict';
const APP_VERSION = 17;
// The family's Google script. Phones connect to it with the family PIN.
const DEFAULT_API = 'https://script.google.com/macros/s/AKfycbzqCbZxxjw4tcW89VBExH_3msKgCvbzrSXoXZ9awCj0SxayXD5iDUEfxuTVQv1_aVYo/exec';
// People who use the app on their own phone
const PHONE_USERS = ['Mum', 'Dad'];
const IS_IOS = /iphone|ipad|ipod/i.test(navigator.userAgent); // shown in Settings

/* ---------- constants & helpers ---------- */
const CATS = {
  family:   { label: 'Family',                 color: '#d9734e' },
  work:     { label: 'Work',                   color: '#6b9080' },
  holiday:  { label: 'Holiday / travel',       color: '#e0a458' },
  birthday: { label: 'Birthday / anniversary', color: '#c97b9b' },
  other:    { label: 'Other',                  color: '#6c8ead' },
};
// The family. Change names or colours here.
const FAMILY = [
  { name: 'Mum',    color: '#d1708a' },
  { name: 'Dad',    color: '#3e7c7f' },
  { name: 'Remi',   color: '#9a7fd1' },
  { name: 'Marley', color: '#e3a23b' },
];
const personColor = n => (FAMILY.find(f => f.name === n) || { color: '#777' }).color;
const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const DOW = ['M','T','W','T','F','S','S'];
// A little seasonal touch for each month (Southern Hemisphere seasons)
const MONTH_EMOJI = ['🏖️','🍉','🍂','🍁','☕','🧣','❄️','🌧️','🌸','🌷','🌼','🎄'];

const $ = s => document.querySelector(s);
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
const pad = n => String(n).padStart(2, '0');
const iso = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`;
const todayIso = () => { const t = new Date(); return iso(t.getFullYear(), t.getMonth(), t.getDate()); };
const parse = ds => { const [y, m, d] = ds.split('-').map(Number); return new Date(y, m - 1, d); };
const fmt = (ds, o = { weekday: 'short', day: 'numeric', month: 'short' }) => parse(ds).toLocaleDateString('en-AU', o);
const addDays = (ds, n) => { const d = parse(ds); d.setDate(d.getDate() + n); return iso(d.getFullYear(), d.getMonth(), d.getDate()); };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const cat = e => CATS[e.category] || CATS.other;
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

/* ---------- state ---------- */
let cfg = store.get('oy.cfg', {});
let server = store.get('oy.server', { events: [], log: [], push: null });
let outbox = store.get('oy.outbox', []);
let events = [];
let year = new Date().getFullYear();
let openDay = null;
let view = store.get('oy.view', 'month');
let cur = { y: new Date().getFullYear(), m: new Date().getMonth() }; // month shown in Month view
let filter = store.get('oy.filter', 'all');

// One-tap setup link: ?api=...&key=...
// The link stays in the address so that "Add to Home Screen" keeps the connection
// (an iPhone home-screen app doesn't share saved settings with Safari).
(() => {
  const p = new URLSearchParams(location.search);
  if (p.get('api')) {
    cfg.api = p.get('api'); cfg.key = p.get('key') || '';
    store.set('oy.cfg', cfg);
    history.replaceState(null, '', location.pathname);
  }
})();
function keepSetupInUrl() {}

/* ---------- event logic ---------- */
function covers(e, ds) {
  const end = e.end && e.end >= e.date ? e.end : e.date;
  if (!e.yearly) return ds >= e.date && ds <= end;
  if (ds.slice(0, 4) < e.date.slice(0, 4)) return false;
  const md = ds.slice(5), s = e.date.slice(5), en = end.slice(5);
  return s <= en ? (md >= s && md <= en) : (md >= s || md <= en);
}
const forFilter = e => filter === 'all' || !(e.people || []).length || e.people.includes(filter);
const eventsOn = ds => events.filter(e => forFilter(e) && covers(e, ds))
  .sort((a, b) => (a.time || '').localeCompare(b.time || '') || a.title.localeCompare(b.title));

function fmtTime(t) {
  if (!t) return '';
  let [h, m] = t.split(':').map(Number);
  const ap = h >= 12 ? 'pm' : 'am'; h = h % 12 || 12;
  return `${h}${m ? ':' + pad(m) : ''}${ap}`;
}
const timeText = e => e.time ? fmtTime(e.time) + (e.endTime ? '–' + fmtTime(e.endTime) : '') : '';

// For yearly events, show the dates of the occurrence that includes day `ds`
function occurrence(e, ds) {
  if (!e.yearly || !ds) return e;
  let y = +ds.slice(0, 4);
  if (y + e.date.slice(4) > ds) y--;
  const shift = d => d ? (y + (+d.slice(0, 4) - +e.date.slice(0, 4))) + d.slice(4) : d;
  return { ...e, date: shift(e.date), end: shift(e.end) };
}

function rangeText(e) {
  if (!e.end || e.end === e.date) return fmt(e.date, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  return `${fmt(e.date)} → ${fmt(e.end, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}`;
}

// Server data + any changes still waiting to upload
function rebuild() {
  events = server.events.slice();
  for (const op of outbox) {
    events = events.filter(x => x.id !== op.event.id);
    if (op.action === 'upsert') events.push(op.event);
  }
}

/* ---------- rendering ---------- */
function renderGreeting() {
  const now = new Date(), h = now.getHours();
  const hello = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
  const t = todayIso();
  let next = null, nextDay = null;
  for (let i = 0; i < 60 && !next; i++) {
    const ds = addDays(t, i);
    const evs = eventsOn(ds).filter(e => i === 0 || !covers(e, addDays(ds, -1)));
    if (evs.length) { next = evs[0]; nextDay = i; }
  }
  const when = nextDay === 0 ? 'today' : nextDay === 1 ? 'tomorrow' : nextDay !== null ? 'on ' + fmt(addDays(t, nextDay), { weekday: 'long', day: 'numeric', month: 'short' }) : '';
  $('#greeting').innerHTML = `<p>${hello}${cfg.name ? ', ' + esc(cfg.name) : ''} 👋 ` +
    (next ? `Next up: <strong>${esc(next.title)}</strong> ${when}${next.time && nextDay < 2 ? ' at ' + fmtTime(next.time) : ''}.` : 'Nothing planned yet. Tap + to add something.') + '</p>';
}

function renderTitle() {
  const h = $('#yearTitle');
  h.textContent = view === 'month' ? `${MONTHS[cur.m]} ${cur.y}` : year;
  h.classList.toggle('small', view === 'month');
  $('#prevYear').hidden = $('#nextYear').hidden = view !== 'year';
}

function shiftMonth(n) {
  const d = new Date(cur.y, cur.m + n, 1);
  cur = { y: d.getFullYear(), m: d.getMonth() };
  year = cur.y;
  renderTitle(); renderMonth();
}

function renderMonth() {
  const { y, m } = cur, t = todayIso();
  const days = new Date(y, m + 1, 0).getDate(), offset = (new Date(y, m, 1).getDay() + 6) % 7;
  let cells = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => `<span class="mdow">${d}</span>`).join('') +
    '<span class="mcell blank"></span>'.repeat(offset);
  for (let d = 1; d <= days; d++) {
    const ds = iso(y, m, d), evs = eventsOn(ds);
    const chips = evs.slice(0, 3).map(e =>
      `<span class="mchip${e.tentative ? ' hold' : ''}" style="--c:${cat(e).color}">${esc(e.title)}</span>`).join('') +
      (evs.length > 3 ? `<span class="more">+${evs.length - 3} more</span>` : '');
    cells += `<button class="mcell${ds === t ? ' today' : ds < t ? ' past' : ''}" data-date="${ds}"><span class="mnum">${d}</span>${chips}</button>`;
  }
  const trailing = (7 - ((offset + days) % 7)) % 7;
  cells += '<span class="mcell blank"></span>'.repeat(trailing);

  // List of this month's events under the grid
  let list = '';
  for (let d = 1; d <= days; d++) {
    const ds = iso(y, m, d);
    const evs = eventsOn(ds).filter(e => d === 1 || !covers(e, addDays(ds, -1)));
    if (evs.length) list += `<div class="group-date">${fmt(ds, { weekday: 'long', day: 'numeric' })}</div>` + evs.map(e => card(e, ds)).join('');
  }
  const isThisMonth = y === new Date().getFullYear() && m === new Date().getMonth();
  $('#monthView').innerHTML =
    `<div class="mbar"><button class="btn small" data-shift="-1">‹ ${MONTHS[(m + 11) % 12].slice(0, 3)}</button>` +
    `${isThisMonth ? '' : '<button class="btn small" data-today>Today</button>'}` +
    `<button class="btn small" data-shift="1">${MONTHS[(m + 1) % 12].slice(0, 3)} ›</button></div>` +
    `<div class="mgrid">${cells}</div>` +
    `<h3 class="mlist-title">In ${MONTHS[m]}</h3>` +
    (list || '<p class="empty">Nothing planned this month yet. Tap a day or + to add something.</p>');
}

function renderYear() {
  renderTitle();
  const t = todayIso(), now = new Date();
  let html = '';
  for (let m = 0; m < 12; m++) {
    const days = new Date(year, m + 1, 0).getDate();
    const offset = (new Date(year, m, 1).getDay() + 6) % 7; // Monday first
    let cells = DOW.map(d => `<span class="dow">${d}</span>`).join('') + '<span></span>'.repeat(offset);
    for (let d = 1; d <= days; d++) {
      const ds = iso(year, m, d), evs = eventsOn(ds);
      const dots = evs.slice(0, 3).map(e => `<i style="background:${cat(e).color}"></i>`).join('');
      const hold = evs.length && evs.every(e => e.tentative);
      cells += `<button class="day${ds === t ? ' today' : ds < t ? ' past' : ''}${evs.length ? ' has' : ''}${hold ? ' hold' : ''}" data-date="${ds}"` +
        `${evs.length ? ` style="--c:${cat(evs[0]).color}"` : ''} aria-label="${fmt(ds)}${evs.length ? `, ${evs.length} event(s)` : ''}">` +
        `<b>${d}</b><span class="dots">${dots}</span></button>`;
    }
    const current = year === now.getFullYear() && m === now.getMonth();
    html += `<div class="month${current ? ' current' : ''}"><h2 data-m="${m}">${MONTHS[m]} <span>${MONTH_EMOJI[m]}</span></h2><div class="grid">${cells}</div></div>`;
  }
  $('#yearView').innerHTML = html;
}

function card(e, ds) {
  const o = occurrence(e, ds);
  const by = e.updatedBy ? `${e.updatedBy === e.createdBy ? 'Added' : 'Edited'} by ${esc(e.updatedBy)}` : '';
  const tt = timeText(e);
  const people = (e.people || []).length
    ? e.people.map(n => `<span style="--p:${personColor(n)}">${esc(n)}</span>`).join('')
    : '<span style="--p:#a08b7d">Whole family</span>';
  return `<button class="event${e.tentative ? ' hold' : ''}" data-id="${esc(e.id)}" style="--c:${cat(e).color}"><span class="bar"></span><span class="body">` +
    `${e.tentative ? '<span class="tag-hold">ON HOLD</span>' : ''}` +
    `<strong>${tt ? `<span class="time">${tt}</span> · ` : ''}${esc(e.title)}</strong>` +
    `<span class="who">${people}</span>` +
    `<small>${rangeText(o)}${e.yearly ? ' · every year' : ''} · ${cat(e).label}</small>` +
    `${e.notes ? `<em>${esc(e.notes)}</em>` : ''}${by ? `<small>${by}</small>` : ''}</span></button>`;
}

function renderUpcoming() {
  const t = todayIso();
  let html = '';
  for (let i = 0; i < 180; i++) {
    const ds = addDays(t, i);
    // show each event on the first day it appears (or today if already running)
    const evs = eventsOn(ds).filter(e => i === 0 || !covers(e, addDays(ds, -1)));
    if (!evs.length) continue;
    const label = i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : fmt(ds, { weekday: 'long', day: 'numeric', month: 'long' });
    html += `<div class="group-date">${label}</div>` + evs.map(e => card(e, ds)).join('');
  }
  $('#upcomingView').innerHTML = html || '<p class="empty">Nothing in the next six months. Tap + to add something.</p>';
}

function ago(isoStr) {
  const s = (Date.now() - new Date(isoStr)) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(isoStr).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });
}
function renderActivity() {
  const icons = { added: '＋', edited: '✎', deleted: '🗑' };
  const log = server.log || [];
  $('#activityView').innerHTML = log.length ? log.map(l =>
    `<div class="log"><span class="ico">${icons[l.action] || '•'}</span><div>` +
    `<strong>${esc(l.who)}</strong> ${esc(l.action)} <strong>${esc(l.title)}</strong>` +
    `<small>${l.date ? fmt(l.date, { day: 'numeric', month: 'short', year: 'numeric' }) + ' · ' : ''}${ago(l.when)}</small></div></div>`
  ).join('') : '<p class="empty">No changes yet.</p>';
}

function renderSheet() {
  if (!openDay) return;
  const evs = eventsOn(openDay);
  $('#sheetTitle').textContent = fmt(openDay, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  $('#sheetList').innerHTML = evs.length ? evs.map(e => card(e, openDay)).join('') : '<p class="empty">Nothing on yet.</p>';
}

function renderFilters() {
  const opts = [{ name: 'all', label: 'Everyone', color: '' }, ...FAMILY.map(f => ({ name: f.name, label: f.name, color: f.color }))];
  $('#filters').innerHTML = opts.map(o =>
    `<button class="chip${filter === o.name ? ' on' : ''}" data-filter="${esc(o.name)}"${o.color ? ` style="--p:${o.color}"` : ''}>` +
    `${o.color ? '<span class="dot"></span>' : ''}${esc(o.label)}</button>`).join('');
}

function renderAll() {
  rebuild();
  renderFilters();
  renderGreeting();
  renderTitle();
  if (view === 'month') renderMonth();
  if (view === 'year') renderYear();
  if (view === 'upcoming') renderUpcoming();
  if (view === 'activity') renderActivity();
  renderSheet();
}

/* ---------- UI plumbing ---------- */
let toastTimer;
function toast(msg) {
  const el = $('#toast'); el.textContent = msg; el.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (el.hidden = true), 3500);
}
function setSync(s) { $('#syncDot').className = 'sync ' + s; }

function setView(v) {
  view = v; store.set('oy.view', v);
  document.querySelectorAll('.tab').forEach(b => b.classList.toggle('active', b.dataset.view === v));
  $('#monthView').hidden = v !== 'month';
  $('#yearView').hidden = v !== 'year';
  renderTitle();
  if (v === 'month') renderMonth();
  if (v === 'year') { renderYear(); requestAnimationFrame(() => document.querySelector('.month.current')?.scrollIntoView({ block: 'center' })); }
  $('#upcomingView').hidden = v !== 'upcoming';
  $('#activityView').hidden = v !== 'activity';
  if (v === 'activity') { markSeen(); renderActivity(); }
  if (v === 'upcoming') renderUpcoming();
  window.scrollTo(0, 0);
}

function openSheet(ds) { openDay = ds; renderSheet(); $('#sheet').hidden = false; }
function closeSheet() { openDay = null; $('#sheet').hidden = true; }

const form = $('#editForm'), F = n => form.elements[n];
$('[name=category]').innerHTML = Object.entries(CATS).map(([k, c]) => `<option value="${k}">${c.label}</option>`).join('');

function openEditor(e, ds) {
  form.reset();
  F('eid').value = e?.id || '';
  F('title').value = e?.title || '';
  F('date').value = e?.date || ds || todayIso();
  F('end').value = e?.end || '';
  F('category').value = e?.category || 'family';
  F('yearly').checked = !!e?.yearly;
  F('notes').value = e?.notes || '';
  F('allDay').checked = !e?.time;
  F('time').value = e?.time || '';
  F('endTime').value = e?.endTime || '';
  F('tentative').checked = !!e?.tentative;
  $('#timeRow').hidden = F('allDay').checked;
  const chosen = e?.people || (filter !== 'all' && !e ? [filter] : []);
  $('#whoChips').innerHTML = FAMILY.map(f =>
    `<button type="button" class="chip${chosen.includes(f.name) ? ' on' : ''}" data-person="${esc(f.name)}" style="--p:${f.color}">` +
    `<span class="dot"></span>${esc(f.name)}</button>`).join('');
  $('#editTitle').textContent = e ? 'Edit event' : 'New event';
  const del = $('#deleteBtn'); del.hidden = !e; del.classList.remove('armed'); del.textContent = 'Delete';
  $('#editor').showModal();
}

/* ---------- sync ---------- */
async function post(op) {
  const r = await fetch(cfg.api, { method: 'POST', body: JSON.stringify({ key: cfg.key, who: cfg.name, ...op }) });
  const j = await r.json();
  if (!j.ok) throw new Error(j.error || 'Server error');
  return j;
}

function queue(action, event) {
  outbox.push({ action, event });
  store.set('oy.outbox', outbox);
  renderAll();
  flush();
}

let flushing = false;
// Tell the person whether their partner was notified
function reportNotify(j) {
  if (j.version === undefined) {
    return toast('Saved. Your Google script is an old version: redeploy it as a New version to get notifications.');
  }
  const n = j.notified || [];
  if (!n.length) return toast(j.push ? "Saved. Nobody else has turned on notifications yet." : 'Saved. Nobody else to notify.');
  const bad = n.filter(x => x.status !== 200);
  const names = [...new Set(n.map(x => x.name))];
  if (!bad.length) toast(`Saved 🔔 Sent to ${names.join(' & ')}`);
  else toast(`Saved, but the notification to ${bad.map(x => `${x.name} failed (${x.status})`).join(', ')}`);
}

async function flush() {
  if (flushing || !cfg.api) return !outbox.length;
  flushing = true; setSync('busy');
  try {
    while (outbox.length) {
      const j = await post(outbox[0]);
      outbox.shift(); store.set('oy.outbox', outbox);
      applyServer(j);
      reportNotify(j);
    }
    setSync('ok');
    return true;
  } catch (err) {
    setSync('err');
    toast(navigator.onLine ? `Couldn't save: ${err.message}` : "You're offline. Changes will sync when you're back.");
    return false;
  } finally { flushing = false; }
}

async function refresh() {
  if (!cfg.api || !cfg.key) return;
  if (!(await flush())) return;
  setSync('busy');
  try {
    const r = await fetch(`${cfg.api}?key=${encodeURIComponent(cfg.key)}&t=${Date.now()}`);
    const j = await r.json();
    if (!j.ok) throw new Error(j.error || 'Server error');
    applyServer(j);
    setSync('ok');
    refreshPushToken();
  } catch (err) {
    setSync('err');
    if (navigator.onLine) toast(`Sync problem: ${err.message}`);
  }
}

function applyServer(j) {
  server = { events: j.events || [], log: j.log || [], push: j.push || null };
  store.set('oy.server', server);
  // Tell me what my partner changed since I last looked
  const seen = store.get('oy.seen', '');
  const fresh = server.log.filter(l => l.when > seen && l.who !== cfg.name);
  const badge = $('#badge');
  badge.hidden = !(seen && fresh.length) || view === 'activity';
  badge.textContent = fresh.length;
  if (!seen) markSeen();
  else if (fresh.length && view !== 'activity') {
    const key = fresh[0].when;
    if (store.get('oy.toasted', '') !== key) {
      toast(`${fresh[0].who} ${fresh[0].action} "${fresh[0].title}"${fresh.length > 1 ? ` + ${fresh.length - 1} more` : ''}`);
      store.set('oy.toasted', key);
    }
  }
  renderAll();
}
function markSeen() {
  const latest = (server.log[0] && server.log[0].when) || new Date().toISOString();
  store.set('oy.seen', latest);
  $('#badge').hidden = true;
}

/* ---------- background photo ---------- */
// A photo picked in Settings wins (this phone only). Otherwise, if the repo has a
// background.jpg file, everyone sees that.
function applyBackground() {
  const mine = store.get('oy.bg', '');
  const set = url => {
    $('#bgLayer').style.backgroundImage = url ? `url("${url}")` : '';
    document.body.classList.toggle('has-bg', !!url);
  };
  if (mine) return set(mine);
  set('');
  fetch('background.jpg', { method: 'HEAD' }).then(r => { if (r.ok && !store.get('oy.bg', '')) set('background.jpg'); }).catch(() => {});
}

function shrinkImage(file, max = 1600) {
  return new Promise((resolve, reject) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.8));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Couldn't read that photo")); };
    img.src = url;
  });
}

$('#bgFile').addEventListener('change', async e => {
  const file = e.target.files[0]; if (!file) return;
  try {
    const data = await shrinkImage(file);
    try { localStorage.setItem('oy.bg', JSON.stringify(data)); }
    catch { return toast('That photo is too big. Try a smaller one.'); }
    applyBackground(); toast('Background updated');
  } catch (err) { toast(err.message); }
  e.target.value = '';
});
$('#bgRemove').onclick = () => { localStorage.removeItem('oy.bg'); applyBackground(); toast('Background removed'); };

/* ---------- app notifications (Firebase) ---------- */
const FB_VER = '10.12.2';
let fbReady = null;
function fbMessaging() {
  if (!fbReady) fbReady = (async () => {
    const [{ initializeApp }, m] = await Promise.all([
      import(`https://www.gstatic.com/firebasejs/${FB_VER}/firebase-app.js`),
      import(`https://www.gstatic.com/firebasejs/${FB_VER}/firebase-messaging.js`),
    ]);
    if (!(await m.isSupported())) throw new Error("this phone's browser doesn't support app notifications");
    return { m, messaging: m.getMessaging(initializeApp(server.push.config)) };
  })();
  fbReady.catch(() => (fbReady = null));
  return fbReady;
}
async function fbToken() {
  const { m, messaging } = await fbMessaging();
  const reg = await navigator.serviceWorker.ready;
  return m.getToken(messaging, { vapidKey: server.push.vapidKey, serviceWorkerRegistration: reg });
}
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
function pushStatus(msg) { const el = $('#pushStatus'); if (el) el.textContent = msg; }

async function enablePush() {
  if (!server.push) return pushStatus('Firebase isn\'t set up in the Google script yet.');
  if (isIOS && !isStandalone()) return pushStatus("On iPhone, add Robinson's to your Home Screen first, then open it from there and tap this again.");
  if (!('Notification' in window) || !('serviceWorker' in navigator)) return pushStatus("This browser can't show notifications. Update your phone, then try again.");
  if (!cfg.name) return pushStatus('Save your name first.');
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return pushStatus("Notifications are blocked. Allow them for Robinson's in your phone's Settings, then try again.");
  pushStatus('Connecting…');
  try {
    const token = await fbToken();
    applyServer(await post({ action: 'register', token, device: navigator.userAgent.slice(0, 100) }));
    store.set('oy.push', token);
    pushStatus('✅ Notifications are on for this phone.');
  } catch (err) {
    pushStatus("Couldn't turn on notifications: " + err.message);
  }
}

// Firebase can change a phone's token now and then: keep the sheet up to date.
let pushChecked = false;
async function refreshPushToken() {
  if (pushChecked || !server.push || !store.get('oy.push', '') || !('Notification' in window) || Notification.permission !== 'granted') return;
  pushChecked = true;
  try {
    const token = await fbToken();
    if (token && token !== store.get('oy.push', '')) {
      await post({ action: 'register', token, device: navigator.userAgent.slice(0, 100) });
      store.set('oy.push', token);
    }
  } catch {}
}

// "Send test notification" button: notifies everyone, including you, and shows how each one went.
function statusText(s) {
  if (s === 200) return 'sent ✓';
  if (s === 404) return 'phone no longer registered (404)';
  if (s === 401 || s === 403) return `not allowed (${s}): check the Firebase settings in the script`;
  return `failed (${s})`;
}
async function sendTest() {
  const el = $('#testStatus');
  if (!cfg.api || !cfg.key || !cfg.name) { el.textContent = 'Save your settings first.'; return; }
  el.textContent = 'Sending…';
  try {
    const j = await post({ action: 'test' });
    if (j.version === undefined || j.version < 5) {
      el.textContent = 'Your Google script is an older version. Paste in the latest Code.gs and redeploy as a New version.';
      return;
    }
    const n = j.notified || [];
    el.innerHTML = n.length
      ? n.map(x => `${esc(x.name)} ${esc(statusText(x.status))}`).join('<br>')
      : 'Nobody has notifications set up yet.';
  } catch (err) {
    el.textContent = "Couldn't reach the sheet: " + err.message;
  }
}

/* ---------- settings ---------- */
const setForm = $('#setForm');
function openSettings() {
  $('#adv').open = !cfg.api || !cfg.key;
  document.querySelectorAll('.app-version').forEach(el => el.remove());
  setForm.elements.name.value = cfg.name || '';
  setForm.elements.api.value = cfg.api || '';
  setForm.elements.key.value = cfg.key || '';
  $('#peopleList').innerHTML = PHONE_USERS.map(n => `<option value="${esc(n)}">`).join('');
  const pushOn = store.get('oy.push', '') && 'Notification' in window && Notification.permission === 'granted';
  if (server.push) {
    $('#notifyInfo').innerHTML = `🔔 <b>Notifications</b><br>Get a notification when someone else changes the calendar.` +
      `<button type="button" id="pushBtn" class="btn wide">${pushOn ? 'Notifications are on ✓ (tap to refresh)' : 'Turn on notifications on this phone'}</button>` +
      `<div id="pushStatus" class="push-status">${isIOS && !isStandalone() ? "On iPhone this only works once Robinson's is on your Home Screen." : ''}</div>`;
    $('#pushBtn').onclick = enablePush;
  } else $('#notifyInfo').innerHTML = '🔔 <b>Notifications</b><br>Not set up yet: Firebase needs adding to the Google script (see the README).';
  $('#notifyInfo').insertAdjacentHTML('beforeend',
    '<button type="button" id="testBtn" class="btn wide">Send test notification</button><div id="testStatus" class="push-status"></div>');
  $('#testBtn').onclick = sendTest;
  $('#notifyInfo').insertAdjacentHTML('afterend', `<small class="app-version">App version ${APP_VERSION}</small>`);
  $('#settings').showModal();
}

/* ---------- wiring ---------- */
$('#prevYear').onclick = () => { if (view === 'month') shiftMonth(-1); else { year--; renderYear(); } };
$('#nextYear').onclick = () => { if (view === 'month') shiftMonth(1); else { year++; renderYear(); } };

// Month view: tap a day, use the buttons, or swipe left/right to change month
$('#monthView').addEventListener('click', e => {
  const c = e.target.closest('.mcell[data-date]'); if (c) return openSheet(c.dataset.date);
  const s = e.target.closest('[data-shift]'); if (s) return shiftMonth(+s.dataset.shift);
  if (e.target.closest('[data-today]')) { cur = { y: new Date().getFullYear(), m: new Date().getMonth() }; year = cur.y; renderTitle(); renderMonth(); }
});
let touchX = null, touchY = null;
$('#monthView').addEventListener('touchstart', e => { touchX = e.touches[0].clientX; touchY = e.touches[0].clientY; }, { passive: true });
$('#monthView').addEventListener('touchend', e => {
  if (touchX === null) return;
  const dx = e.changedTouches[0].clientX - touchX, dy = e.changedTouches[0].clientY - touchY;
  if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 1.5) shiftMonth(dx < 0 ? 1 : -1);
  touchX = null;
}, { passive: true });

// Year view: tap a month name to open it in Month view
$('#yearView').addEventListener('click', e => {
  const h = e.target.closest('.month h2[data-m]');
  if (h) { cur = { y: year, m: +h.dataset.m }; setView('month'); }
});
$('#settingsBtn').onclick = openSettings;
$('#fab').onclick = () => openEditor(null, openDay || todayIso());
$('#sheetAdd').onclick = () => openEditor(null, openDay);
document.querySelectorAll('.tab').forEach(b => (b.onclick = () => setView(b.dataset.view)));
document.querySelectorAll('[data-close]').forEach(b => (b.onclick = closeSheet));
document.querySelectorAll('[data-cancel]').forEach(b => (b.onclick = () => b.closest('dialog').close()));

$('#filters').addEventListener('click', e => {
  const b = e.target.closest('[data-filter]'); if (!b) return;
  filter = b.dataset.filter; store.set('oy.filter', filter); renderAll();
  if (view === 'year') { renderYear(); }
});
$('#whoChips').addEventListener('click', e => { const b = e.target.closest('.chip'); if (b) b.classList.toggle('on'); });
$('#lengthChips').addEventListener('click', e => {
  const b = e.target.closest('[data-days]'); if (!b || !F('date').value) return;
  const n = +b.dataset.days;
  F('end').value = n > 1 ? addDays(F('date').value, n - 1) : '';
  F('allDay').checked = true; $('#timeRow').hidden = true;
});
F('allDay').addEventListener('change', () => { $('#timeRow').hidden = F('allDay').checked; if (!F('allDay').checked && !F('time').value) F('time').value = '09:00'; });

$('#yearView').addEventListener('click', e => { const d = e.target.closest('.day'); if (d) openSheet(d.dataset.date); });
document.addEventListener('click', e => {
  const c = e.target.closest('.event');
  if (c) { const ev = events.find(x => x.id === c.dataset.id); if (ev) openEditor(ev); }
});

form.addEventListener('submit', e => {
  e.preventDefault();
  if (!cfg.name) { openSettings(); return; }
  const prev = events.find(x => x.id === F('eid').value);
  let date = F('date').value, end = F('end').value;
  if (end && end < date) [date, end] = [end, date];
  queue('upsert', {
    id: prev?.id || uid(),
    title: F('title').value.trim(),
    date, end: end === date ? '' : end,
    category: F('category').value,
    yearly: F('yearly').checked,
    notes: F('notes').value.trim(),
    time: F('allDay').checked ? '' : F('time').value,
    endTime: F('allDay').checked || !F('time').value ? '' : F('endTime').value,
    people: [...document.querySelectorAll('#whoChips .chip.on')].map(b => b.dataset.person),
    tentative: F('tentative').checked,
    createdBy: prev?.createdBy || cfg.name,
    updatedBy: cfg.name,
    updatedAt: new Date().toISOString(),
  });
  $('#editor').close();
  closeSheet();
});

$('#deleteBtn').onclick = function () {
  if (!this.classList.contains('armed')) { this.classList.add('armed'); this.textContent = 'Tap again to delete'; return; }
  const ev = events.find(x => x.id === F('eid').value);
  if (ev) queue('delete', { id: ev.id, title: ev.title });
  $('#editor').close();
  closeSheet();
};

setForm.addEventListener('submit', e => {
  e.preventDefault();
  cfg = { name: setForm.elements.name.value.trim(), api: setForm.elements.api.value.trim(), key: setForm.elements.key.value.trim() };
  store.set('oy.cfg', cfg);
  keepSetupInUrl();
  $('#settings').close();
  refresh();
});

/* ---------- first-time "who are you?" ---------- */
// No connection saved on this phone: type the family PIN once
function showConnect() {
  document.querySelector('.whoami-card p').textContent = 'Enter the family PIN';
  $('#whoamiBtns').innerHTML =
    `<div class="connect"><input id="pinInput" class="pin" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="8" autocomplete="off" placeholder="••••">` +
    `<button class="btn primary wide" id="pinGo">Continue</button>` +
    `<button class="link-btn" id="connectDad" type="button">Dad: connection settings</button></div>`;
  $('#whoamiNote').textContent = '';
  $('#whoami').hidden = false;
  const go = async () => {
    const pin = $('#pinInput').value.trim();
    if (!pin) return;
    $('#pinGo').disabled = true; $('#whoamiNote').textContent = 'Checking…';
    try {
      const r = await fetch(DEFAULT_API, { method: 'POST', body: JSON.stringify({ action: 'join', pin }) });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error || 'Wrong PIN');
      cfg.api = DEFAULT_API; cfg.key = j.key; store.set('oy.cfg', cfg);
      document.querySelector('.whoami-card p').textContent = "Who's this phone for?";
      showWhoami(); refresh();
    } catch (err) {
      $('#whoamiNote').textContent = err.message === 'Failed to fetch' ? 'No internet connection. Try again.' : err.message;
      $('#pinGo').disabled = false;
    }
  };
  $('#pinGo').onclick = go;
  $('#pinInput').addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
  setTimeout(() => $('#pinInput').focus(), 50);
  $('#connectDad').onclick = () => { $('#whoami').hidden = true; openSettings(); };
}

function showWhoami() {
  $('#whoamiBtns').innerHTML = PHONE_USERS.map(n =>
    `<button class="btn big" data-me="${esc(n)}" style="--p:${personColor(n)}">${esc(n)}</button>`).join('');
  $('#whoamiNote').textContent = IS_IOS && !isStandalone()
    ? "Tip: after this, tap Share → Add to Home Screen, then open Robinson's from your home screen."
    : '';
  document.querySelector('.whoami-card p').textContent = "Who's this phone for?";
  $('#whoami').hidden = false;
}

async function pickMe(name) {
  cfg.name = name; store.set('oy.cfg', cfg); store.set('oy.picked', true);
  // Ask for notifications straight away, while it still counts as a tap (needed on iPhone)
  let perm = 'default';
  const canPush = 'Notification' in window && 'serviceWorker' in navigator && (!IS_IOS || isStandalone());
  if (canPush) { try { perm = await Notification.requestPermission(); } catch {} }
  $('#whoami').hidden = true;
  renderAll();
  await refresh();
  if (perm === 'granted' && server.push) {
    try {
      const token = await fbToken();
      applyServer(await post({ action: 'register', token, device: navigator.userAgent.slice(0, 100) }));
      store.set('oy.push', token);
      toast(`Hi ${name}! You're all set 🔔`);
    } catch (err) { toast("Couldn't turn on notifications: " + err.message); }
  } else if (IS_IOS && !isStandalone()) {
    toast("Now tap Share → Add to Home Screen");
  } else {
    toast(`Hi ${name}! 👋`);
  }
}
$('#whoamiBtns').addEventListener('click', e => { const b = e.target.closest('[data-me]'); if (b) pickMe(b.dataset.me); });

$('#shareSetup').onclick = async () => {
  const link = location.origin + location.pathname;
  try {
    if (navigator.share) await navigator.share({ title: "Robinson's", text: 'Our family calendar 💛 Open it, type the family PIN, and tap Mum.', url: link });
    else { await navigator.clipboard.writeText(link); toast('Link copied'); }
  } catch {}
};

document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(); });
window.addEventListener('online', refresh);
setInterval(() => { if (document.visibilityState === 'visible') refresh(); }, 45000);

if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
    .then(reg => { reg.update(); document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update(); }); })
    .catch(() => {});
  // When a new version takes over, reload once so the update shows straight away.
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && !reloaded) { reloaded = true; location.reload(); }
  });
}

/* ---------- start ---------- */
applyBackground();
renderAll();
setView(view);
if (!cfg.api || !cfg.key) showConnect();
else if (!cfg.name || !store.get('oy.picked', false)) { showWhoami(); refresh(); }
else refresh();
