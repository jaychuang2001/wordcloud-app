/**
 * 點亮「心」光 文字雲 — Google 試算表後端（Apps Script）
 *
 * 用法：
 * 1. 建立（或打開）一份你自己的 Google 試算表。
 * 2. 擴充功能 → Apps Script，把這整份程式貼上（取代原本內容）並儲存。
 * 3. 回到試算表重新整理，選單會出現「點亮「心」光 → 設定主辦密碼」，按它輸入密碼
 *    （第一次會要求授權）。也可以改在 Apps Script 的專案設定 → 指令碼屬性新增 HOST_PASSWORD。
 * 4. 部署 → 新增部署作業 → 類型選「網頁應用程式」
 *      執行身分：我
 *      誰可以存取：所有人
 *    部署後複製「網頁應用程式網址」（結尾是 /exec），貼到網站主辦方頁的「試算表連線」。
 * 5. 之後改了這份程式，要「管理部署作業 → 編輯 → 新版本」才會生效。
 *
 * 資料放哪：
 *   「設定」工作表：A1 = 活動設定（JSON），B1 = 主題與工作表的對照。
 *   每個主題一張工作表（名稱：編號｜主題名稱），欄位：時間、詞彙、收件人編號、收件人。
 *   「名單」工作表（選用，指定收件人功能）：姓名、組別、分團、email、編號（編號自動產生）。
 */

// 沒有內建敏感詞：只使用主辦方頁自訂的敏感詞。
var BUILT_IN_BLOCKLIST = [];
var CONFIG_SHEET = '設定';
var MAX_RECORDS = 5000;
var MAX_WORD = 200;
var MAX_TOPICS = 12;
var ROSTER_SHEET = '名單';
var MAX_INBOX_FAILS = 5;
var INBOX_LOCK_SECONDS = 600;

/* --------------------------- 試算表選單 --------------------------- */

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('點亮「心」光')
    .addItem('設定主辦密碼', 'setHostPassword')
    .addItem('建立／整理名單工作表', 'setupRoster')
    .addItem('部署說明', 'showSetupHelp')
    .addToUi();
}

function setHostPassword() {
  var ui = SpreadsheetApp.getUi();
  var res = ui.prompt('設定主辦密碼', '請輸入新的主辦密碼（至少 4 個字元）。\n用於網站的同步、刪除主題、清空資料等管理動作。', ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return;
  var pw = res.getResponseText().trim();
  if (pw.length < 4) {
    ui.alert('密碼至少需要 4 個字元，未變更。');
    return;
  }
  PropertiesService.getScriptProperties().setProperty('HOST_PASSWORD', pw);
  ui.alert('主辦密碼已設定。');
}

function showSetupHelp() {
  SpreadsheetApp.getUi().alert(
    '部署步驟',
    '1. 回到 Apps Script 編輯器（擴充功能 → Apps Script）。\n' +
    '2. 右上角「部署」→「新增部署作業」。\n' +
    '3. 類型選「網頁應用程式」，執行身分選「我」，誰可以存取選「所有人」。\n' +
    '4. 按「部署」並完成授權，複製「網頁應用程式網址」（結尾是 /exec）。\n' +
    '5. 貼到網站主辦方頁的「Google 試算表連線」，按「連線並測試」。\n\n' +
    '之後如果修改了程式，需要「管理部署作業 → 編輯 → 新版本」才會生效。',
    SpreadsheetApp.getUi().ButtonSet.OK
  );
}

function doGet() {
  return json_({ ok: true, service: 'wordcloud-sheet-backend' });
}

function doPost(e) {
  try {
    var req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    switch (req.action) {
      case 'ping': return json_({ ok: true });
      case 'verify': return json_({ ok: checkPassword_(req.password) });
      case 'getConfig': return json_({ ok: true, config: readConfig_() });
      case 'setConfig': return setConfig_(req);
      case 'getData': return getData_(req);
      case 'getSummary': return getSummary_(req);
      case 'submit': return submit_(req);
      case 'replaceData': return replaceData_(req);
      case 'deleteTopic': return deleteTopic_(req);
      case 'searchRoster': return searchRoster_(req);
      case 'inbox': return inbox_(req);
      case 'getExportData': return getExportData_(req);
      default: return json_({ ok: false, reason: 'bad_action' });
    }
  } catch (err) {
    return json_({ ok: false, reason: 'error', message: String(err) });
  }
}

/* ------------------------------ helpers ------------------------------ */

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function ss_() {
  return SpreadsheetApp.getActiveSpreadsheet();
}

function checkPassword_(pw) {
  var expected = PropertiesService.getScriptProperties().getProperty('HOST_PASSWORD');
  return !!expected && String(pw || '') === expected;
}

function needPassword_(req) {
  var expected = PropertiesService.getScriptProperties().getProperty('HOST_PASSWORD');
  if (!expected) return json_({ ok: false, reason: 'password_not_set' });
  if (String(req.password || '') !== expected) return json_({ ok: false, reason: 'bad_password' });
  return null;
}

function configSheet_() {
  var sh = ss_().getSheetByName(CONFIG_SHEET);
  if (!sh) {
    sh = ss_().insertSheet(CONFIG_SHEET);
    sh.getRange('A1').setNumberFormat('@');
    sh.getRange('B1').setNumberFormat('@');
  }
  return sh;
}

function readConfig_() {
  var raw = configSheet_().getRange('A1').getValue();
  if (!raw) return null;
  try { return JSON.parse(String(raw)); } catch (e) { return null; }
}

function readMap_() {
  var raw = configSheet_().getRange('B1').getValue();
  if (!raw) return {};
  try { return JSON.parse(String(raw)) || {}; } catch (e) { return {}; }
}

function writeMap_(map) {
  configSheet_().getRange('B1').setValue(JSON.stringify(map));
}

function sheetTitle_(id, name) {
  var clean = String(name || '').replace(/[\[\]\*\/\\\?\:]/g, '').trim();
  var t = id + '｜' + (clean || '主題 ' + id);
  return t.slice(0, 90);
}

function findSheetById_(gid) {
  var sheets = ss_().getSheets();
  for (var i = 0; i < sheets.length; i++) {
    if (sheets[i].getSheetId() === gid) return sheets[i];
  }
  return null;
}

/** Returns (creating if needed) the worksheet for a topic id. */
function topicSheet_(id, name) {
  var map = readMap_();
  var sh = map[id] !== undefined ? findSheetById_(map[id]) : null;
  var title = sheetTitle_(id, name);
  if (!sh) {
    var existing = ss_().getSheetByName(title);
    sh = existing || ss_().insertSheet(title);
    if (!existing) {
      sh.getRange(1, 1, 1, 4).setValues([['時間', '詞彙', '收件人編號', '收件人']]).setFontWeight('bold');
      sh.setFrozenRows(1);
      sh.getRange(1, 2, sh.getMaxRows(), 3).setNumberFormat('@'); // plain text: never treated as a formula
    }
    map[id] = sh.getSheetId();
    writeMap_(map);
  } else if (name !== undefined && sh.getName() !== title && !ss_().getSheetByName(title)) {
    sh.setName(title);
  }
  return sh;
}

function str_(v, max) {
  return typeof v === 'string' ? v.slice(0, max) : '';
}

function sanitizeConfig_(c) {
  if (!c || typeof c !== 'object') return null;
  var room = str_(c.room, 24);
  if (!room || !Array.isArray(c.topics) || c.topics.length < 1 || c.topics.length > MAX_TOPICS) return null;
  var topics = [];
  for (var i = 0; i < c.topics.length; i++) {
    var t = c.topics[i] || {};
    var id = str_(t.id, 16);
    if (!id) return null;
    var n = Number(t.maxLength);
    topics.push({
      id: id,
      name: str_(t.name, 40) || ('主題 ' + id),
      maxLength: isFinite(n) && n >= 1 ? Math.min(Math.floor(n), MAX_WORD) : undefined,
      mode: t.mode === 'shape' || t.mode === 'board' ? t.mode : 'cloud',
      enabled: t.enabled !== false,
      allowRecipient: t.allowRecipient === true && t.mode === 'board'
    });
  }
  var extra = [];
  if (Array.isArray(c.extraBlocklist)) {
    for (var j = 0; j < c.extraBlocklist.length && extra.length < 300; j++) {
      if (typeof c.extraBlocklist[j] === 'string') extra.push(c.extraBlocklist[j].slice(0, 40));
    }
  }
  var closeAt = Number(c.closeAt);
  return {
    room: room,
    topics: topics,
    filterEnabled: c.filterEnabled !== false,
    extraBlocklist: extra,
    submissionsClosed: c.submissionsClosed === true,
    inboxClosed: c.inboxClosed === true,
    closeAt: isFinite(closeAt) && closeAt > 0 ? Math.floor(closeAt) : 0
  };
}

function normalizeWord_(raw) {
  return String(raw == null ? '' : raw)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim()
    .slice(0, MAX_WORD)
    .trim();
}

function isBlocked_(word, list) {
  var lower = word.toLowerCase();
  for (var i = 0; i < list.length; i++) {
    if (list[i] && lower.indexOf(String(list[i]).toLowerCase()) !== -1) return true;
  }
  return false;
}

function topicName_(config, id) {
  for (var i = 0; i < config.topics.length; i++) if (config.topics[i].id === id) return config.topics[i].name;
  return undefined;
}

/** Reads all submissions of a topic: [{w, t}] oldest first (last MAX_RECORDS). */
function readRows_(sh) {
  var last = sh.getLastRow();
  if (last < 2) return [];
  var start = Math.max(2, last - MAX_RECORDS + 1);
  var values = sh.getRange(start, 1, last - start + 1, 2).getValues();
  var out = [];
  for (var i = 0; i < values.length; i++) {
    var w = values[i][1];
    if (w === '' || w === null) continue;
    var t = values[i][0];
    out.push({ w: String(w), t: t instanceof Date ? t.getTime() : Number(t) || 0 });
  }
  return out;
}

/** All columns: [{w, t, rid, r}] oldest first (last MAX_RECORDS). Host / inbox use only. */
function readRowsFull_(sh) {
  var last = sh.getLastRow();
  if (last < 2) return [];
  var start = Math.max(2, last - MAX_RECORDS + 1);
  var values = sh.getRange(start, 1, last - start + 1, Math.max(4, sh.getLastColumn())).getValues();
  var out = [];
  for (var i = 0; i < values.length; i++) {
    var w = values[i][1];
    if (w === '' || w === null) continue;
    var t = values[i][0];
    out.push({
      w: String(w),
      t: t instanceof Date ? t.getTime() : Number(t) || 0,
      rid: String(values[i][2] || ''),
      r: String(values[i][3] || '')
    });
  }
  return out;
}

/* ------------------------------- roster ------------------------------- */

var ROSTER_HEADERS = ['姓名', '組別', '分團', 'email', '編號'];

function normKey_(v) {
  return String(v == null ? '' : v).normalize('NFKC').replace(/\s+/g, '').toLowerCase();
}

function headerIndex_(headers, names) {
  for (var i = 0; i < headers.length; i++) {
    var h = normKey_(headers[i]);
    for (var j = 0; j < names.length; j++) if (h === normKey_(names[j])) return i;
  }
  return -1;
}

/** Creates the roster sheet if missing and gives every person a stable id. */
function setupRoster() {
  var sh = ss_().getSheetByName(ROSTER_SHEET);
  if (!sh) {
    sh = ss_().insertSheet(ROSTER_SHEET);
    sh.getRange(1, 1, 1, ROSTER_HEADERS.length).setValues([ROSTER_HEADERS]).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.getRange(1, 1, sh.getMaxRows(), 5).setNumberFormat('@');
  }
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { ensureRosterIds_(sh); } finally { lock.releaseLock(); }
  try {
    SpreadsheetApp.getUi().alert('名單工作表已準備好。請把與會者的姓名、組別、分團、email 貼進去（編號會自動產生，請勿修改）。');
  } catch (e) { /* run from the web: no UI */ }
}

function ensureRosterIds_(sh) {
  var lastCol = Math.max(sh.getLastColumn(), 1);
  var headers = sh.getRange(1, 1, 1, lastCol).getValues()[0];
  var idCol = headerIndex_(headers, ['編號', 'id']);
  if (idCol < 0) {
    idCol = headers.filter(function (h) { return h !== ''; }).length;
    sh.getRange(1, idCol + 1).setValue('編號').setFontWeight('bold');
  }
  var last = sh.getLastRow();
  if (last < 2) return;
  var nameCol = headerIndex_(headers, ['姓名', 'name']);
  var props = PropertiesService.getScriptProperties();
  var seq = Number(props.getProperty('ROSTER_SEQ')) || 0;
  var ids = sh.getRange(2, idCol + 1, last - 1, 1).getValues();
  var names = nameCol >= 0 ? sh.getRange(2, nameCol + 1, last - 1, 1).getValues() : null;
  var changed = false;
  for (var i = 0; i < ids.length; i++) {
    if (ids[i][0] === '' && (!names || names[i][0] !== '')) {
      seq++;
      ids[i][0] = 'P' + seq;
      changed = true;
    }
  }
  if (changed) {
    sh.getRange(2, idCol + 1, ids.length, 1).setNumberFormat('@').setValues(ids);
    props.setProperty('ROSTER_SEQ', String(seq));
  }
}

/** [{id, name, group, unit, email}] — email never leaves the server. */
function readRoster_() {
  var sh = ss_().getSheetByName(ROSTER_SHEET);
  if (!sh || sh.getLastRow() < 2) return [];
  var lastCol = sh.getLastColumn();
  var headers = sh.getRange(1, 1, 1, lastCol).getValues()[0];
  var iName = headerIndex_(headers, ['姓名', 'name']);
  var iGroup = headerIndex_(headers, ['組別', 'group']);
  var iUnit = headerIndex_(headers, ['分團', 'unit']);
  var iMail = headerIndex_(headers, ['email', 'e-mail', '電子郵件', '信箱', 'mail']);
  var iId = headerIndex_(headers, ['編號', 'id']);
  if (iName < 0 || iId < 0) return [];
  var rows = sh.getRange(2, 1, sh.getLastRow() - 1, lastCol).getValues();
  var out = [];
  for (var i = 0; i < rows.length; i++) {
    var name = String(rows[i][iName] || '').trim();
    var id = String(rows[i][iId] || '').trim();
    if (!name || !id) continue;
    out.push({
      id: id,
      name: name,
      group: iGroup >= 0 ? String(rows[i][iGroup] || '').trim() : '',
      unit: iUnit >= 0 ? String(rows[i][iUnit] || '').trim() : '',
      email: iMail >= 0 ? String(rows[i][iMail] || '').trim() : ''
    });
  }
  return out;
}

function rosterNeedsIds_() {
  var sh = ss_().getSheetByName(ROSTER_SHEET);
  if (!sh || sh.getLastRow() < 2) return false;
  var headers = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0];
  var iId = headerIndex_(headers, ['編號', 'id']);
  var iName = headerIndex_(headers, ['姓名', 'name']);
  if (iId < 0) return true;
  var ids = sh.getRange(2, iId + 1, sh.getLastRow() - 1, 1).getValues();
  var names = iName >= 0 ? sh.getRange(2, iName + 1, sh.getLastRow() - 1, 1).getValues() : null;
  for (var i = 0; i < ids.length; i++) if (ids[i][0] === '' && (!names || names[i][0] !== '')) return true;
  return false;
}

function personLabel_(p) {
  return [p.name, p.unit, p.group].filter(function (x) { return x; }).join('｜');
}

function maskEmail_(email) {
  var at = email.indexOf('@');
  if (at < 1) return '';
  return email.charAt(0) + '***' + email.slice(at);
}

/* ------------------------------ actions ------------------------------ */

function setConfig_(req) {
  var denied = needPassword_(req);
  if (denied) return denied;
  var config = sanitizeConfig_(req.config);
  if (!config) return json_({ ok: false, reason: 'bad_config' });
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    configSheet_().getRange('A1').setValue(JSON.stringify(config));
    for (var i = 0; i < config.topics.length; i++) {
      topicSheet_(config.topics[i].id, config.topics[i].name); // create / rename worksheets
    }
  } finally {
    lock.releaseLock();
  }
  return json_({ ok: true });
}

function getData_(req) {
  var config = readConfig_();
  var id = str_(req.topicId, 16);
  if (!config || !id) return json_({ ok: true, data: { counts: {}, records: [] } });
  var name = topicName_(config, id);
  if (name === undefined) return json_({ ok: true, data: { counts: {}, records: [] } });
  var records = readRows_(topicSheet_(id, name));
  var counts = {};
  for (var i = 0; i < records.length; i++) counts[records[i].w] = (counts[records[i].w] || 0) + 1;
  return json_({ ok: true, data: { counts: counts, records: records } });
}

function topicMode_(config, id) {
  for (var i = 0; i < config.topics.length; i++) if (config.topics[i].id === id) return config.topics[i].mode;
  return 'cloud';
}

function getSummary_(req) {
  var config = readConfig_();
  var ids = Array.isArray(req.topicIds) ? req.topicIds : [];
  var counts = {};
  for (var i = 0; i < ids.length; i++) {
    var id = str_(ids[i], 16);
    var name = config ? topicName_(config, id) : undefined;
    if (name === undefined) { counts[id] = 0; continue; }
    var rows = readRows_(topicSheet_(id, name));
    if (topicMode_(config, id) === 'board') { counts[id] = rows.length; continue; }
    var seen = {};
    var n = 0;
    for (var j = 0; j < rows.length; j++) if (!seen[rows[j].w]) { seen[rows[j].w] = 1; n++; }
    counts[id] = n;
  }
  return json_({ ok: true, counts: counts });
}

function submit_(req) {
  var config = readConfig_();
  if (!config) return json_({ ok: false, reason: 'no_config' });
  if (str_(req.room, 24) !== config.room) return json_({ ok: false, reason: 'room_mismatch' });
  var id = str_(req.topicId, 16);
  var topic = null;
  for (var i = 0; i < config.topics.length; i++) if (config.topics[i].id === id) topic = config.topics[i];
  if (!topic || topic.enabled === false) return json_({ ok: false, reason: 'topic_disabled' });
  if (config.submissionsClosed === true || (config.closeAt > 0 && Date.now() >= config.closeAt)) {
    return json_({ ok: false, reason: 'closed' });
  }

  var words = [];
  var incoming = Array.isArray(req.words) ? req.words.slice(0, 3) : [];
  for (var k = 0; k < incoming.length; k++) {
    var w = normalizeWord_(incoming[k]);
    if (w) words.push(w);
  }
  if (words.length === 0) return json_({ ok: false, reason: 'empty' });
  if (config.filterEnabled) {
    var list = BUILT_IN_BLOCKLIST.concat(config.extraBlocklist || []);
    for (var b = 0; b < words.length; b++) {
      if (isBlocked_(words[b], list)) return json_({ ok: false, reason: 'blocked', word: words[b] });
    }
  }

  var recipientId = '';
  var recipientLabel = '';
  var wantedRecipient = str_(req.recipientId, 40);
  if (wantedRecipient) {
    if (!topic.allowRecipient) return json_({ ok: false, reason: 'recipient_not_allowed' });
    var person = findPerson_(wantedRecipient);
    if (!person) return json_({ ok: false, reason: 'recipient_unknown' });
    recipientId = person.id;
    recipientLabel = personLabel_(person);
  }

  var ts = Number(req.ts) || Date.now();
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = topicSheet_(id, topic.name);
    var rows = [];
    for (var r = 0; r < words.length; r++) rows.push([new Date(ts), words[r], recipientId, recipientLabel]);
    var first = sh.getLastRow() + 1;
    if (first + rows.length > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), rows.length + 200);
    if (recipientId && !sh.getRange(1, 3).getValue()) {
      sh.getRange(1, 3, 1, 2).setValues([['收件人編號', '收件人']]).setFontWeight('bold');
    }
    sh.getRange(first, 2, rows.length, 3).setNumberFormat('@');
    sh.getRange(first, 1, rows.length, 4).setValues(rows);
  } finally {
    lock.releaseLock();
  }
  return json_({ ok: true, words: words });
}

function replaceData_(req) {
  var denied = needPassword_(req);
  if (denied) return denied;
  var config = readConfig_();
  var id = str_(req.topicId, 16);
  var name = config ? topicName_(config, id) : undefined;
  if (name === undefined) return json_({ ok: false, reason: 'bad_input' });
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = topicSheet_(id, name);
    // Remember who each existing message was addressed to, so clearing/importing
    // doesn't lose the link for rows that are kept.
    var keep = {};
    var existing = readRowsFull_(sh);
    for (var e = 0; e < existing.length; e++) {
      if (!existing[e].rid) continue;
      var kk = existing[e].t + '|' + existing[e].w;
      (keep[kk] = keep[kk] || []).push([existing[e].rid, existing[e].r]);
    }
    if (sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, Math.max(4, sh.getLastColumn())).clearContent();
    var data = req.data;
    var rows = [];
    var recorded = {};
    if (data && Array.isArray(data.records)) {
      var recs = data.records.slice(-MAX_RECORDS);
      for (var i = 0; i < recs.length; i++) {
        var w = normalizeWord_(recs[i].w);
        if (!w) continue;
        var rt = Number(recs[i].t) || Date.now();
        var kept = keep[rt + '|' + w];
        var who = kept && kept.length ? kept.shift() : ['', ''];
        rows.push([new Date(rt), w, who[0], who[1]]);
        recorded[w] = (recorded[w] || 0) + 1;
      }
    }
    if (data && data.counts) {
      // Only per-word totals are stored as rows, so top up any word whose
      // count is higher than its individual records (e.g. an old CSV import).
      var now = Date.now();
      for (var word in data.counts) {
        var cw = normalizeWord_(word);
        if (!cw) continue;
        var missing = Math.min(Math.floor(Number(data.counts[word])) || 0, 500) - (recorded[cw] || 0);
        for (var c = 0; c < missing && rows.length < MAX_RECORDS; c++) rows.push([new Date(now), cw, '', '']);
      }
    }
    if (rows.length > 0) {
      if (1 + rows.length > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), rows.length + 100);
      sh.getRange(2, 2, rows.length, 3).setNumberFormat('@');
      sh.getRange(2, 1, rows.length, 4).setValues(rows);
    }
  } finally {
    lock.releaseLock();
  }
  return json_({ ok: true });
}

function searchRoster_(req) {
  var q = normKey_(str_(req.q, 30));
  if (!q) return json_({ ok: true, people: [] });
  if (rosterNeedsIds_()) {
    var lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try { ensureRosterIds_(ss_().getSheetByName(ROSTER_SHEET)); } finally { lock.releaseLock(); }
  }
  var roster = readRoster_();
  var hits = [];
  for (var i = 0; i < roster.length; i++) {
    var key = normKey_(roster[i].name);
    if (key.indexOf(q) !== -1) hits.push({ p: roster[i], exact: key === q });
  }
  hits.sort(function (a, b) {
    if (a.exact !== b.exact) return a.exact ? -1 : 1;
    return a.p.name < b.p.name ? -1 : a.p.name > b.p.name ? 1 : 0;
  });
  var more = hits.length > 8;
  hits = hits.slice(0, 8);
  var dupCount = {};
  for (var d = 0; d < hits.length; d++) {
    var k = normKey_(hits[d].p.name + '|' + hits[d].p.unit + '|' + hits[d].p.group);
    dupCount[k] = (dupCount[k] || 0) + 1;
  }
  var people = hits.map(function (h) {
    var k = normKey_(h.p.name + '|' + h.p.unit + '|' + h.p.group);
    return {
      id: h.p.id, name: h.p.name, unit: h.p.unit, group: h.p.group,
      hint: dupCount[k] > 1 ? maskEmail_(h.p.email) : ''
    };
  });
  return json_({ ok: true, people: people, more: more });
}

function findPerson_(id) {
  var roster = readRoster_();
  for (var i = 0; i < roster.length; i++) if (roster[i].id === id) return roster[i];
  return null;
}

/** A recipient proves who they are with the email on the roster, then reads their messages. */
function inbox_(req) {
  var id = str_(req.id, 40);
  var email = String(req.email || '').trim().toLowerCase();
  if (!id || !email) return json_({ ok: false, reason: 'bad_input' });
  var cfg0 = readConfig_();
  if (cfg0 && cfg0.inboxClosed === true) return json_({ ok: false, reason: 'inbox_closed' });
  var cache = CacheService.getScriptCache();
  var failKey = 'inboxfail:' + id;
  var fails = Number(cache.get(failKey)) || 0;
  if (fails >= MAX_INBOX_FAILS) return json_({ ok: false, reason: 'locked' });
  var person = findPerson_(id);
  if (!person) return json_({ ok: false, reason: 'not_found' });
  if (!person.email) return json_({ ok: false, reason: 'no_email' });
  if (person.email.toLowerCase() !== email) {
    cache.put(failKey, String(fails + 1), INBOX_LOCK_SECONDS);
    return json_({ ok: false, reason: 'mismatch', left: MAX_INBOX_FAILS - fails - 1 });
  }
  cache.remove(failKey);
  var config = readConfig_();
  var messages = [];
  if (config) {
    for (var i = 0; i < config.topics.length; i++) {
      var t = config.topics[i];
      if (!t.allowRecipient) continue;
      var rows = readRowsFull_(topicSheet_(t.id, t.name));
      for (var j = 0; j < rows.length; j++) {
        if (rows[j].rid === id) messages.push({ w: rows[j].w, t: rows[j].t, topic: t.name });
      }
    }
  }
  messages.sort(function (a, b) { return b.t - a.t; });
  return json_({ ok: true, name: person.name, messages: messages });
}

/** Host-only export with the recipient column. */
function getExportData_(req) {
  var denied = needPassword_(req);
  if (denied) return denied;
  var config = readConfig_();
  var id = str_(req.topicId, 16);
  var name = config ? topicName_(config, id) : undefined;
  if (name === undefined) return json_({ ok: true, data: { counts: {}, records: [] } });
  var rows = readRowsFull_(topicSheet_(id, name));
  var counts = {};
  var records = [];
  for (var i = 0; i < rows.length; i++) {
    counts[rows[i].w] = (counts[rows[i].w] || 0) + 1;
    records.push({ w: rows[i].w, t: rows[i].t, r: rows[i].r });
  }
  return json_({ ok: true, data: { counts: counts, records: records } });
}

function deleteTopic_(req) {
  var denied = needPassword_(req);
  if (denied) return denied;
  var id = str_(req.topicId, 16);
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var map = readMap_();
    if (map[id] !== undefined) {
      var sh = findSheetById_(map[id]);
      if (sh && ss_().getSheets().length > 1) ss_().deleteSheet(sh);
      delete map[id];
      writeMap_(map);
    }
  } finally {
    lock.releaseLock();
  }
  return json_({ ok: true });
}
