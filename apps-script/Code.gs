/**
 * Robinson Family Calendar — Google Sheets backend.
 * Paste this whole file into Extensions → Apps Script in your shared Google Sheet.
 * See README.md for the step-by-step setup.
 */

/***** EDIT THESE SETTINGS *****/

// A long private phrase. Both phones use it to talk to the sheet. Anyone with it can read/edit the calendar.
const SECRET = 'change-me';

// Family PIN (4 digits). Mum types this once in the app to connect, instead of pasting a link.
// After 10 wrong tries, PIN entry is locked for an hour.
const PIN = '';

// Optional: your GitHub Pages address, so tapping a notification opens the app.
const APP_URL = '';

// ---- Firebase notifications (see README, "Notifications with Firebase") ----
// 1. Firebase console → Settings → General → Your apps → Web app → copy the firebaseConfig { ... }
//    and paste it here in place of null.
const FIREBASE_CONFIG = null;

// 2. Settings → General → Cloud Messaging tab → Web Push certificates → Generate key pair → paste the key here.
const VAPID_KEY = '';

// 3. Settings → General → Service accounts tab → Generate new private key. Open the downloaded .json file,
//    copy ALL of it, and paste it here in place of null. Keep this private.
const SERVICE_ACCOUNT = null;

/***********************************/

const EVENTS = 'Events';
const LOG = 'Log';
const DEVICES = 'Devices';
const DEV_COLS = ['token', 'who', 'updatedAt', 'device'];
const COLS = ['id', 'date', 'end', 'title', 'notes', 'category', 'yearly', 'createdBy', 'updatedBy', 'updatedAt',
  'time', 'endTime', 'people', 'tentative'];
const LOG_COLS = ['when', 'who', 'action', 'title', 'date'];
const CATEGORIES = ['family', 'work', 'holiday', 'birthday', 'other'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}$/;

/* ---------- web app endpoints ---------- */

function doGet(e) {
  try {
    checkKey_(e.parameter.key);
    return json_(snapshot_());
  } catch (err) {
    return json_({ ok: false, error: err.message });
  }
}

function doPost(e) {
  let note = null, test = null, who = 'Someone';
  try {
    const body = JSON.parse(e.postData.contents);
    if (body.action === 'join') return json_(join_(String(body.pin || '')));
    checkKey_(body.key);
    who = String(body.who || 'Someone').slice(0, 40);
    const lock = LockService.getScriptLock();
    lock.waitLock(15000);
    try {
      if (body.action === 'upsert') note = upsert_(clean_(body.event), who);
      else if (body.action === 'delete') note = remove_(String((body.event && body.event.id) || ''), who);
      else if (body.action === 'register') registerDevice_(String(body.token || ''), who, String(body.device || ''));
      else if (body.action === 'test') test = true;
      else throw new Error('Unknown action');
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return json_({ ok: false, error: err.message });
  }
  const snap = snapshot_();
  snap.version = 5;
  snap.notified = note ? notifyOthers_(who, note) : [];
  if (test) snap.notified = sendAll_("Robinson's", who + ' sent a test notification 👋', null);
  return json_(snap);
}

/* ---------- data ---------- */

function sheet_(name, cols) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.getRange(1, 1, sh.getMaxRows(), cols.length).setNumberFormat('@'); // keep dates as plain text
  } else if (sh.getLastColumn() < cols.length) {
    // Sheet made by an older version: add the new column headers
    sh.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold');
    sh.getRange(1, 1, sh.getMaxRows(), cols.length).setNumberFormat('@');
  }
  return sh;
}

function cell_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  return v === null || v === undefined ? '' : String(v);
}

function readEvents_() {
  const values = sheet_(EVENTS, COLS).getDataRange().getValues().slice(1);
  return values.filter(r => r[0] && r[1]).map(r => {
    const o = {};
    COLS.forEach((c, i) => (o[c] = cell_(r[i])));
    o.yearly = o.yearly === 'yes' || o.yearly === 'TRUE' || o.yearly === 'true';
    o.tentative = o.tentative === 'yes';
    o.people = o.people ? o.people.split(',').map(x => x.trim()).filter(String) : [];
    return o;
  });
}

function readLog_() {
  const values = sheet_(LOG, LOG_COLS).getDataRange().getValues().slice(1);
  return values.slice(-60).reverse().map(r => {
    const o = {};
    LOG_COLS.forEach((c, i) => (o[c] = cell_(r[i])));
    return o;
  });
}

function snapshot_() {
  return {
    ok: true, events: readEvents_(), log: readLog_(),
    push: firebaseReady_() ? { config: FIREBASE_CONFIG, vapidKey: VAPID_KEY } : null,
  };
}

function clean_(ev) {
  if (!ev) throw new Error('Missing event');
  const out = {
    id: String(ev.id || '').slice(0, 64),
    title: String(ev.title || '').trim().slice(0, 200),
    date: String(ev.date || ''),
    end: String(ev.end || ''),
    notes: String(ev.notes || '').slice(0, 2000),
    category: CATEGORIES.indexOf(ev.category) >= 0 ? ev.category : 'other',
    yearly: !!ev.yearly,
    time: TIME_RE.test(ev.time || '') ? ev.time : '',
    endTime: TIME_RE.test(ev.endTime || '') ? ev.endTime : '',
    people: (Array.isArray(ev.people) ? ev.people : []).map(x => String(x).replace(/,/g, '').trim().slice(0, 30)).filter(String).slice(0, 12),
    tentative: !!ev.tentative,
  };
  if (!out.time) out.endTime = '';
  if (!out.id) throw new Error('Missing id');
  if (!out.title) throw new Error('Please add a title');
  if (!DATE_RE.test(out.date)) throw new Error('Bad date');
  if (!DATE_RE.test(out.end) || out.end <= out.date) out.end = '';
  return out;
}

function findRow_(sh, id) {
  const ids = sh.getRange(1, 1, Math.max(sh.getLastRow(), 1), 1).getValues();
  for (let i = 1; i < ids.length; i++) if (String(ids[i][0]) === id) return i + 1;
  return -1;
}

function upsert_(ev, who) {
  const sh = sheet_(EVENTS, COLS);
  const row = findRow_(sh, ev.id);
  const createdBy = row > 0 ? cell_(sh.getRange(row, 8).getValue()) || who : who;
  const values = [ev.id, ev.date, ev.end, ev.title, ev.notes, ev.category, ev.yearly ? 'yes' : '',
    createdBy, who, new Date().toISOString(),
    ev.time, ev.endTime, ev.people.join(', '), ev.tentative ? 'yes' : ''];
  const r = row > 0 ? row : sh.getLastRow() + 1;
  sh.getRange(r, 1, 1, COLS.length).setNumberFormat('@').setValues([values]);
  const action = row > 0 ? 'edited' : 'added';
  log_(who, action, ev);
  return { action: action, ev: ev };
}

function remove_(id, who) {
  const sh = sheet_(EVENTS, COLS);
  const row = findRow_(sh, id);
  if (row < 0) return null; // already gone
  const r = sh.getRange(row, 1, 1, COLS.length).getValues()[0];
  const ev = { title: cell_(r[3]), date: cell_(r[1]), end: cell_(r[2]), time: cell_(r[10]), endTime: cell_(r[11]),
    people: cell_(r[12]) ? cell_(r[12]).split(',').map(x => x.trim()) : [], tentative: cell_(r[13]) === 'yes' };
  sh.deleteRow(row);
  log_(who, 'deleted', ev);
  return { action: 'deleted', ev: ev };
}

function log_(who, action, ev) {
  const sh = sheet_(LOG, LOG_COLS);
  const r = sh.getLastRow() + 1;
  sh.getRange(r, 1, 1, LOG_COLS.length).setNumberFormat('@')
    .setValues([[new Date().toISOString(), who, action, ev.title, ev.date]]);
}

/* ---------- devices (phones with app notifications turned on) ---------- */

function readDevices_() {
  return sheet_(DEVICES, DEV_COLS).getDataRange().getValues().slice(1)
    .filter(r => r[0]).map(r => ({ token: String(r[0]), who: String(r[1]), updatedAt: cell_(r[2]), device: String(r[3]) }));
}

function registerDevice_(token, who, device) {
  if (!token || token.length > 4096) throw new Error('Bad notification token');
  const sh = sheet_(DEVICES, DEV_COLS);
  const row = findRow_(sh, token);
  const r = row > 0 ? row : sh.getLastRow() + 1;
  sh.getRange(r, 1, 1, DEV_COLS.length).setNumberFormat('@')
    .setValues([[token, who, new Date().toISOString(), device.slice(0, 100)]]);
}

function removeDevice_(token) {
  const sh = sheet_(DEVICES, DEV_COLS);
  const row = findRow_(sh, token);
  if (row > 0) sh.deleteRow(row);
}

/* ---------- notifications ---------- */

function firebaseReady_() {
  return !!(FIREBASE_CONFIG && VAPID_KEY && SERVICE_ACCOUNT && SERVICE_ACCOUNT.private_key);
}

// Google login for Firebase, made from the service account key. Cached for 50 minutes.
function accessToken_() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('fcm_access_token');
  if (hit) return hit;
  const enc = o => Utilities.base64EncodeWebSafe(Utilities.newBlob(JSON.stringify(o)).getBytes()).replace(/=+$/, '');
  const now = Math.floor(Date.now() / 1000);
  const input = enc({ alg: 'RS256', typ: 'JWT' }) + '.' + enc({
    iss: SERVICE_ACCOUNT.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
  });
  const sig = Utilities.base64EncodeWebSafe(Utilities.computeRsaSha256Signature(input, SERVICE_ACCOUNT.private_key)).replace(/=+$/, '');
  const res = UrlFetchApp.fetch('https://oauth2.googleapis.com/token', {
    method: 'post', muteHttpExceptions: true,
    payload: { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: input + '.' + sig },
  });
  const j = JSON.parse(res.getContentText());
  if (!j.access_token) throw new Error('Firebase login failed: ' + (j.error_description || j.error || res.getResponseCode()));
  cache.put('fcm_access_token', j.access_token, 3000);
  return j.access_token;
}

// Sends one notification to one phone through Firebase. Returns 200 when Firebase accepted it.
function fcm_(token, title, body) {
  try {
    const res = UrlFetchApp.fetch('https://fcm.googleapis.com/v1/projects/' + SERVICE_ACCOUNT.project_id + '/messages:send', {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { Authorization: 'Bearer ' + accessToken_() },
      payload: JSON.stringify({ message: {
        token: token,
        data: { title: title, body: body, url: APP_URL || '' },
        webpush: { headers: { Urgency: 'high', TTL: '86400' } },
      } }),
    });
    const code = res.getResponseCode(), text = res.getContentText();
    console.log('firebase -> ' + code + (code === 200 ? '' : ' ' + text.slice(0, 300)));
    if (code === 404 || /UNREGISTERED/.test(text)) removeDevice_(token); // phone uninstalled or turned it off
    return code;
  } catch (err) {
    console.warn('firebase failed: ' + err);
    return String(err.message || err).slice(0, 120);
  }
}

// Notify everyone except `except` (pass null to notify everyone).
function sendAll_(title, body, except) {
  const results = [];
  if (!firebaseReady_()) {
    console.log('Firebase is not set up yet: fill in FIREBASE_CONFIG, VAPID_KEY and SERVICE_ACCOUNT at the top.');
    return results;
  }
  readDevices_().forEach(d => {
    if (d.who === except) return;
    results.push({ name: d.who, via: 'app', status: fcm_(d.token, title, body) });
  });
  console.log(JSON.stringify(results));
  return results;
}

/* ---------- message text ---------- */

function prettyDate_(ds) {
  const p = ds.split('-').map(Number);
  return Utilities.formatDate(new Date(p[0], p[1] - 1, p[2]), Session.getScriptTimeZone(), 'EEE d MMM yyyy');
}

function prettyTime_(t) {
  if (!t) return '';
  const p = t.split(':').map(Number), h = p[0] % 12 || 12;
  return h + (p[1] ? ':' + ('0' + p[1]).slice(-2) : '') + (p[0] >= 12 ? 'pm' : 'am');
}

function describe_(ev) {
  let when = prettyDate_(ev.date) + (ev.end ? ' to ' + prettyDate_(ev.end) : '');
  if (ev.time) when += ', ' + prettyTime_(ev.time) + (ev.endTime ? '–' + prettyTime_(ev.endTime) : '');
  const forWho = ev.people && ev.people.length ? ' (' + ev.people.join(', ') + ')' : '';
  return ev.title + forWho + (ev.tentative ? ' [on hold]' : '') + '\n' + when;
}

// Returns who was notified and how it went, so the app can show it.
function notifyOthers_(who, note) {
  try {
    return sendAll_(who + ' ' + note.action + ' an event', describe_(note.ev), who);
  } catch (err) {
    return [{ name: '?', status: String(err.message || err).slice(0, 120) }];
  }
}

/* ---------- optional extras (run from the editor) ---------- */

// Run to check every phone gets a test notification. Results show in the log below.
function testNotification() {
  if (firebaseReady_() && !readDevices_().length) console.log('Firebase is set up, but no phone has tapped "Turn on notifications" in the app yet.');
  sendAll_("Robinson's", 'Notifications are working! 🎉', null);
}

function covers_(e, ds) {
  const end = e.end && e.end >= e.date ? e.end : e.date;
  if (!e.yearly) return ds >= e.date && ds <= end;
  if (ds.slice(0, 4) < e.date.slice(0, 4)) return false;
  const md = ds.slice(5), s = e.date.slice(5), en = end.slice(5);
  return s <= en ? md >= s && md <= en : md >= s || md <= en;
}

// Morning summary: what's on today, sent to every phone with notifications on.
const DIGEST_HOUR = 6;            // 6am (uses the time zone in Project Settings)
const DIGEST_WHEN_EMPTY = true;   // false = no message on days with nothing on

function dailyDigest() {
  if (!firebaseReady_()) return;
  const today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  const evs = readEvents_().filter(e => covers_(e, today))
    .sort((a, b) => (a.time || '').localeCompare(b.time || ''));
  if (!evs.length && !DIGEST_WHEN_EMPTY) return;
  const msg = evs.length
    ? evs.map(e => '• ' + (e.time ? prettyTime_(e.time) + ' ' : '') + e.title +
        (e.people.length ? ' (' + e.people.join(', ') + ')' : '') + (e.tentative ? ' [on hold]' : '')).join('\n')
    : 'Nothing on today. Enjoy! 🌞';
  readDevices_().forEach(d => {
    fcm_(d.token, 'Morning ' + d.who + ' ☀️ ' + (evs.length ? "Here's today" : ''), msg);
  });
}

// Run once from the editor to switch on the morning summary.
function setUpDailyDigest() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'dailyDigest')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('dailyDigest').timeBased().everyDays(1).atHour(DIGEST_HOUR).nearMinute(0).create();
  console.log('Morning summary is on: every day around ' + DIGEST_HOUR + 'am.');
}

/* ---------- family PIN ---------- */

// Swaps the family PIN for the shared key, so a phone can connect without a link.
function join_(pin) {
  if (!/^\d{4,8}$/.test(String(PIN))) return { ok: false, error: 'The family PIN is not set up in the script yet' };
  const cache = CacheService.getScriptCache();
  const fails = Number(cache.get('pin_fails') || 0);
  if (fails >= 10) return { ok: false, error: 'Too many wrong tries. Wait an hour and try again.' };
  if (pin !== String(PIN)) {
    cache.put('pin_fails', String(fails + 1), 3600);
    return { ok: false, error: 'Wrong PIN' };
  }
  return { ok: true, key: SECRET };
}

/* ---------- helpers ---------- */

function checkKey_(key) {
  if (SECRET === 'change-me') throw new Error('Set SECRET in the Apps Script first');
  if (key !== SECRET) throw new Error('Wrong key');
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
