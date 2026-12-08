/**
 * Robinson Family Calendar — Google Sheets backend.
 * Paste this whole file into Extensions → Apps Script in your shared Google Sheet.
 * See README.md for the step-by-step setup.
 */

/***** EDIT THESE THREE THINGS *****/

// A long private phrase. Both phones use it to talk to the sheet. Anyone with it can read/edit the calendar.
const SECRET = 'change-me';

// Everyone who uses the app on their own phone, with a private ntfy notification topic each.
// Names must match what each person types in the app's Settings.
// Make the topics hard to guess: anyone who knows a topic name can read its notifications.
// If Remi or Marley get their own phones later, just add them here, e.g.
//   'Remi': 'robinsons-remi-CHANGE-ME-h3k8w2',
const PEOPLE = {
  'Mum': 'robinsons-mum-CHANGE-ME-7k2p9x',
  'Dad': 'robinsons-dad-CHANGE-ME-q4m8z1',
};

// Optional: your GitHub Pages address, so tapping a notification opens the app.
const APP_URL = '';

/***********************************/

const NTFY_SERVER = 'https://ntfy.sh';
const EVENTS = 'Events';
const LOG = 'Log';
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
  let note = null, who = 'Someone';
  try {
    const body = JSON.parse(e.postData.contents);
    checkKey_(body.key);
    who = String(body.who || 'Someone').slice(0, 40);
    const lock = LockService.getScriptLock();
    lock.waitLock(15000);
    try {
      if (body.action === 'upsert') note = upsert_(clean_(body.event), who);
      else if (body.action === 'delete') note = remove_(String((body.event && body.event.id) || ''), who);
      else throw new Error('Unknown action');
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return json_({ ok: false, error: err.message });
  }
  const snap = snapshot_();
  snap.version = 3;
  snap.notified = note ? notifyOthers_(who, note) : [];
  snap.people = Object.keys(PEOPLE);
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
  return { ok: true, events: readEvents_(), log: readLog_(), topics: PEOPLE };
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

/* ---------- notifications (ntfy) ---------- */

function prettyDate_(ds) {
  const p = ds.split('-').map(Number);
  return Utilities.formatDate(new Date(p[0], p[1] - 1, p[2]), Session.getScriptTimeZone(), 'EEE d MMM yyyy');
}

function push_(topic, title, message) {
  const headers = { Title: title, Tags: 'spiral_calendar' };
  if (APP_URL) headers.Click = APP_URL;
  try {
    const res = UrlFetchApp.fetch(NTFY_SERVER + '/' + encodeURIComponent(topic), {
      method: 'post', payload: message, contentType: 'text/plain; charset=utf-8',
      headers: headers, muteHttpExceptions: true,
    });
    const code = res.getResponseCode();
    console.log('ntfy ' + topic + ' -> ' + code + ' ' + (code === 200 ? '' : res.getContentText().slice(0, 200)));
    return code;
  } catch (err) {
    console.warn('ntfy failed: ' + err);
    return String(err.message || err).slice(0, 120);
  }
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
  const results = [];
  Object.keys(PEOPLE).forEach(name => {
    if (name === who) return;
    let status;
    try { status = push_(PEOPLE[name], who + ' ' + note.action + ' an event', describe_(note.ev)); }
    catch (err) { status = String(err.message || err).slice(0, 120); }
    results.push({ name: name, status: status });
  });
  return results;
}

/* ---------- optional extras (run from the editor) ---------- */

// Run once to check both phones get a test notification.
function testNotification() {
  Object.keys(PEOPLE).forEach(name => push_(PEOPLE[name], 'Robinson Family Calendar', 'Hi ' + name + ', notifications are working!'));
}

function covers_(e, ds) {
  const end = e.end && e.end >= e.date ? e.end : e.date;
  if (!e.yearly) return ds >= e.date && ds <= end;
  if (ds.slice(0, 4) < e.date.slice(0, 4)) return false;
  const md = ds.slice(5), s = e.date.slice(5), en = end.slice(5);
  return s <= en ? md >= s && md <= en : md >= s || md <= en;
}

// Morning summary of today's events, sent to both of you.
function dailyDigest() {
  const today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  const evs = readEvents_().filter(e => covers_(e, today))
    .sort((a, b) => (a.time || '').localeCompare(b.time || ''));
  if (!evs.length) return;
  const msg = evs.map(e => '• ' + (e.time ? prettyTime_(e.time) + ' ' : '') + e.title +
    (e.people.length ? ' (' + e.people.join(', ') + ')' : '')).join('\n');
  Object.keys(PEOPLE).forEach(name => push_(PEOPLE[name], "Today's plans", msg));
}

// Run once to send the daily digest every morning around 7am.
function setUpDailyDigest() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'dailyDigest')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('dailyDigest').timeBased().everyDays(1).atHour(7).create();
}

/* ---------- helpers ---------- */

function checkKey_(key) {
  if (SECRET === 'change-me') throw new Error('Set SECRET in the Apps Script first');
  if (key !== SECRET) throw new Error('Wrong key');
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
