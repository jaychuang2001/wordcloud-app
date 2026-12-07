import type { RoomConfig, TopicData } from "./wordcloud-core";

/*
 * Browser-side client for the organiser's own Google Sheet backend (an Apps
 * Script web app, see apps-script/Code.gs). Each organiser connects their own
 * sheet, so nothing here is tied to one person's spreadsheet. With no sheet
 * connected every call answers "no_store" and the app stays in its browser-only
 * mode.
 */

const URL_KEY = "wc:scriptUrl";
const TAB_URL_KEY = "wc:scriptUrl:tab";
const PW_KEY = "wc:hostPw";

/* --------------------------- connection URL --------------------------- */

/** Accepts a full /exec URL or just the deployment id; returns a clean /exec URL or null. */
export function parseScriptUrl(input: string): string | null {
  const t = input.trim();
  if (/^[A-Za-z0-9_-]{20,}$/.test(t)) return `https://script.google.com/macros/s/${t}/exec`;
  try {
    const u = new URL(t);
    if (u.protocol !== "https:") return null;
    if (u.hostname !== "script.google.com" && u.hostname !== "script.googleusercontent.com") return null;
    return u.origin + u.pathname;
  } catch {
    return null;
  }
}

/** Short form for share links: just the deployment id when the URL is the standard kind. */
export function scriptParam(url: string): string {
  const m = /^https:\/\/script\.google\.com\/macros\/s\/([A-Za-z0-9_-]+)\/exec$/.exec(url);
  return m ? m[1]! : url;
}

/**
 * The sheet this browser TAB is connected to. Each tab keeps its own connection,
 * so one computer can have different tabs (or windows) on different sheets:
 *   1. a `?s=` in the page address wins and is remembered for this tab,
 *   2. otherwise the tab's own remembered connection,
 *   3. otherwise the browser-wide default (the first / most recently chosen sheet),
 *      which the tab then keeps for itself.
 */
export function getScriptUrl(): string {
  if (typeof window === "undefined") return "";
  try {
    const p = new URLSearchParams(window.location.search).get("s");
    if (p) {
      const parsed = parseScriptUrl(p);
      if (parsed) {
        rememberForTab(parsed);
        // A link opened on a computer with no sheet yet makes that sheet the default.
        try {
          if (!window.localStorage.getItem(URL_KEY)) window.localStorage.setItem(URL_KEY, parsed);
        } catch {
          /* ignore */
        }
        return parsed;
      }
    }
    const tab = readTab();
    if (tab) return tab;
    const def = window.localStorage.getItem(URL_KEY) ?? "";
    if (def) rememberForTab(def);
    return def;
  } catch {
    return "";
  }
}

function readTab(): string {
  try {
    return window.sessionStorage.getItem(TAB_URL_KEY) ?? "";
  } catch {
    return "";
  }
}

function rememberForTab(url: string) {
  try {
    window.sessionStorage.setItem(TAB_URL_KEY, url);
  } catch {
    /* ignore */
  }
}

/** Connect (or, with "", disconnect) this tab; the choice also becomes the browser default. */
export function setScriptUrl(url: string) {
  try {
    if (url) {
      window.localStorage.setItem(URL_KEY, url);
      rememberForTab(url);
    } else {
      window.localStorage.removeItem(URL_KEY);
      window.sessionStorage.removeItem(TAB_URL_KEY);
    }
  } catch {
    /* ignore */
  }
}

/** Stable short id of the connected sheet, used to keep different organisers' live channels apart. */
export function tenantId(): string {
  return tenantIdOf(getScriptUrl());
}

export function tenantIdOf(url: string): string {
  if (!url) return "";
  const id = scriptParam(url);
  if (id.length <= 24 && !id.includes("/")) return id.slice(0, 24);
  let h = 5381;
  for (let i = 0; i < id.length; i++) h = ((h << 5) + h + id.charCodeAt(i)) | 0;
  return `t${(h >>> 0).toString(36)}`;
}

/* --------------------------- saved connections --------------------------- */

export type SavedConnection = { url: string; name: string };
const CONN_LIST_KEY = "wc:connections";

export function listConnections(): SavedConnection[] {
  try {
    const raw = JSON.parse(window.localStorage.getItem(CONN_LIST_KEY) ?? "[]") as unknown;
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((c): c is SavedConnection => Boolean(c) && typeof c.url === "string" && typeof c.name === "string")
      .slice(0, 20);
  } catch {
    return [];
  }
}

function writeConnections(list: SavedConnection[]) {
  try {
    window.localStorage.setItem(CONN_LIST_KEY, JSON.stringify(list.slice(0, 20)));
  } catch {
    /* ignore */
  }
}

/** Adds the connection to the saved list if it is new (a default name is given). */
export function saveConnection(url: string, name?: string): SavedConnection[] {
  const list = listConnections();
  if (!list.some((c) => c.url === url)) {
    list.push({ url, name: (name ?? "").trim() || `連線 ${list.length + 1}` });
    writeConnections(list);
  }
  return list;
}

export function renameConnection(url: string, name: string): SavedConnection[] {
  const list = listConnections().map((c) => (c.url === url ? { ...c, name: name.slice(0, 24) } : c));
  writeConnections(list);
  return list;
}

export function removeConnection(url: string): SavedConnection[] {
  const list = listConnections().filter((c) => c.url !== url);
  writeConnections(list);
  return list;
}

/* ------------------------------ host password ------------------------------ */

// One password slot per connected sheet (kept only for this tab's session), so switching
// between sheets never sends one sheet's password to another.
function pwKey(url?: string): string {
  return `${PW_KEY}:${url === undefined ? tenantId() : tenantIdOf(url)}`;
}

export function getHostPassword(): string {
  try {
    return window.sessionStorage.getItem(pwKey()) ?? "";
  } catch {
    return "";
  }
}

export function setHostPassword(pw: string) {
  try {
    if (pw) window.sessionStorage.setItem(pwKey(), pw);
    else window.sessionStorage.removeItem(pwKey());
  } catch {
    /* ignore */
  }
}

/* ---------------------------------- calls ---------------------------------- */

type Reply = { ok: boolean; reason?: string; [k: string]: unknown };

async function call(
  payload: Record<string, unknown>,
  timeoutMs = 25000,
  urlOverride?: string,
): Promise<Reply> {
  const url = urlOverride ?? getScriptUrl();
  if (!url) return { ok: false, reason: "no_store" };
  const ctl = new AbortController();
  const timer = window.setTimeout(() => ctl.abort(), timeoutMs);
  try {
    // A plain-text body keeps this a "simple" request (no CORS preflight), which Apps Script requires.
    const res = await fetch(url, { method: "POST", body: JSON.stringify(payload), signal: ctl.signal });
    const text = await res.text();
    return JSON.parse(text) as Reply;
  } catch {
    return { ok: false, reason: "network" };
  } finally {
    window.clearTimeout(timer);
  }
}

export type UnlockResult = "ok" | "bad_password" | "password_not_set" | "network" | "no_store";

/** Checks a password against the sheet's HOST_PASSWORD; remembered for this tab when right. */
export async function unlockHost(password: string): Promise<UnlockResult> {
  const res = await call({ action: "verify", password });
  if (res.ok) {
    setHostPassword(password);
    return "ok";
  }
  if (res.reason === "no_store") return "no_store";
  if (res.reason === "password_not_set") return "password_not_set";
  if (res.reason === "network" || res.reason === "error") return "network";
  return "bad_password";
}

/** Returns the cached host password, or asks for it (used by screen-side clear/import). */
export async function ensureHostPassword(): Promise<string | null> {
  const cached = getHostPassword();
  if (cached) return cached;
  const entered = window.prompt("這個動作需要主辦密碼，請輸入：");
  if (!entered) return null;
  return (await unlockHost(entered)) === "ok" ? entered : null;
}

/** Tests a connection URL without saving it. */
export async function testConnection(url: string): Promise<boolean> {
  const ctl = new AbortController();
  const timer = window.setTimeout(() => ctl.abort(), 25000);
  try {
    const res = await fetch(url, { method: "POST", body: JSON.stringify({ action: "ping" }), signal: ctl.signal });
    const j = (await res.json()) as Reply;
    return j.ok === true;
  } catch {
    return false;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function fetchRemoteConfig(): Promise<
  { state: "off" } | { state: "on"; config: RoomConfig | null }
> {
  const res = await call({ action: "getConfig" });
  return res.ok ? { state: "on", config: (res.config as RoomConfig | null) ?? null } : { state: "off" };
}

/** Reads the config of a specific sheet (used while connecting, before it is saved). */
export async function fetchConfigFromUrl(
  url: string,
): Promise<{ ok: true; config: RoomConfig | null } | { ok: false }> {
  const res = await call({ action: "getConfig" }, 25000, url);
  return res.ok ? { ok: true, config: (res.config as RoomConfig | null) ?? null } : { ok: false };
}

export async function pushRemoteConfig(config: RoomConfig): Promise<"ok" | "locked" | "error"> {
  const password = getHostPassword();
  if (!password) return "locked";
  const res = await call({ action: "setConfig", password, config });
  if (res.ok) return "ok";
  if (res.reason === "bad_password") {
    setHostPassword("");
    return "locked";
  }
  return "error";
}

export async function fetchRemoteData(_room: string, topicId: string): Promise<TopicData | null> {
  const res = await call({ action: "getData", topicId });
  return res.ok ? (res.data as TopicData) : null;
}

export async function fetchRemoteSummary(
  _room: string,
  topicIds: string[],
): Promise<Record<string, number> | null> {
  const res = await call({ action: "getSummary", topicIds });
  return res.ok ? (res.counts as Record<string, number>) : null;
}

/**
 * Host-only write. `data` = null deletes the topic's worksheet; otherwise the
 * worksheet's rows are replaced (empty data = clear, merged data = CSV import).
 */
export async function replaceRemoteData(
  _room: string,
  topicId: string,
  data: TopicData | null,
): Promise<boolean> {
  const password = await ensureHostPassword();
  if (!password) return false;
  const res =
    data === null
      ? await call({ action: "deleteTopic", password, topicId })
      : await call({ action: "replaceData", password, topicId, data });
  if (!res.ok && res.reason === "bad_password") setHostPassword("");
  return res.ok;
}

export type SubmitResult =
  | { kind: "ok"; words: string[] }
  | { kind: "local" } // no sheet connected: publish directly like before
  | { kind: "blocked"; word: string }
  | { kind: "rejected"; message: string };

const sleep = (ms: number) => new Promise((r) => window.setTimeout(r, ms));

export async function submitToCloud(
  room: string,
  topicId: string,
  words: string[],
  recipientId?: string,
): Promise<SubmitResult> {
  // Google can briefly refuse requests when many people submit at once, so
  // retry a few times with a growing, slightly random pause before giving up.
  let res: Reply = { ok: false, reason: "network" };
  for (let attempt = 0; attempt < 4; attempt++) {
    res = await call({ action: "submit", room, topicId, words, ts: Date.now(), recipientId }, 30000);
    if (res.ok || (res.reason !== "network" && res.reason !== "error")) break;
    await sleep(700 * (attempt + 1) + Math.random() * 600);
  }
  if (res.ok) return { kind: "ok", words: res.words as string[] };
  switch (res.reason) {
    case "no_store":
      return { kind: "local" };
    case "blocked":
      return { kind: "blocked", word: String(res.word ?? "") };
    case "closed":
      return { kind: "rejected", message: "投稿已截止，感謝你的參與 🙏" };
    case "topic_disabled":
      return { kind: "rejected", message: "這個主題目前沒有開放投稿" };
    case "room_mismatch":
      return { kind: "rejected", message: "這個連結已過期，請重新掃描最新的 QR Code" };
    case "no_config":
      return { kind: "rejected", message: "主辦方尚未完成設定，請稍後再試" };
    case "empty":
      return { kind: "rejected", message: "請至少輸入一個詞彙" };
    case "recipient_not_allowed":
    case "recipient_unknown":
      return { kind: "rejected", message: "找不到你選的收件人，請重新選擇或清除收件人再送出" };
    case "network":
    case "error":
      return { kind: "rejected", message: "目前投稿的人很多，請稍等幾秒後再按一次送出" };
    default:
      return { kind: "rejected", message: "送出失敗，請再試一次" };
  }
}

/* ------------------------------ recipients ------------------------------ */

export type RosterPerson = { id: string; name: string; unit: string; group: string; hint: string };

/** Looks people up by name (a few matches at a time; emails never come back). */
export async function searchRoster(q: string): Promise<{ people: RosterPerson[]; more: boolean } | null> {
  const res = await call({ action: "searchRoster", q }, 15000);
  if (!res.ok) return null;
  return { people: (res.people as RosterPerson[]) ?? [], more: Boolean(res.more) };
}

export type InboxMessage = { w: string; t: number; topic: string };
export type InboxResult =
  | { kind: "ok"; name: string; messages: InboxMessage[] }
  | { kind: "mismatch"; left: number }
  | { kind: "locked" }
  | { kind: "closed" }
  | { kind: "no_email" }
  | { kind: "error"; message: string };

export async function inboxLogin(id: string, email: string): Promise<InboxResult> {
  const res = await call({ action: "inbox", id, email }, 20000);
  if (res.ok) {
    return { kind: "ok", name: String(res.name ?? ""), messages: (res.messages as InboxMessage[]) ?? [] };
  }
  switch (res.reason) {
    case "mismatch":
      return { kind: "mismatch", left: Number(res.left) || 0 };
    case "locked":
      return { kind: "locked" };
    case "inbox_closed":
      return { kind: "closed" };
    case "no_email":
      return { kind: "no_email" };
    case "network":
    case "error":
      return { kind: "error", message: "目前連不上，請稍後再試" };
    default:
      return { kind: "error", message: "查詢失敗，請重新選擇自己再試一次" };
  }
}

/** Host-only: the topic's data including each message's recipient. */
export async function fetchExportData(topicId: string): Promise<TopicData | null> {
  const password = await ensureHostPassword();
  if (!password) return null;
  const res = await call({ action: "getExportData", password, topicId });
  if (!res.ok && res.reason === "bad_password") setHostPassword("");
  return res.ok ? (res.data as TopicData) : null;
}


/* ------------------------- overview (several sheets) ------------------------- */

/** Everything the overview page needs about one sheet. Passwords are per sheet, kept for this tab only. */
export function getPasswordFor(url: string): string {
  try {
    return window.sessionStorage.getItem(pwKey(url)) ?? "";
  } catch {
    return "";
  }
}

export function setPasswordFor(url: string, pw: string) {
  try {
    if (pw) window.sessionStorage.setItem(pwKey(url), pw);
    else window.sessionStorage.removeItem(pwKey(url));
  } catch {
    /* ignore */
  }
}

export async function unlockUrl(url: string, password: string): Promise<UnlockResult> {
  const res = await call({ action: "verify", password }, 25000, url);
  if (res.ok) {
    setPasswordFor(url, password);
    return "ok";
  }
  if (res.reason === "password_not_set") return "password_not_set";
  if (res.reason === "network" || res.reason === "error") return "network";
  return "bad_password";
}

export type OverviewInfo = {
  config: RoomConfig | null;
  /** topic id → number of messages (board) or distinct words */
  counts: Record<string, number>;
};

/** Reads a sheet's settings and per-topic counts without changing this tab's own connection. */
export async function fetchOverview(url: string): Promise<OverviewInfo | null> {
  const cfg = await call({ action: "getConfig" }, 25000, url);
  if (!cfg.ok) return null;
  const config = (cfg.config as RoomConfig | null) ?? null;
  let counts: Record<string, number> = {};
  if (config) {
    const sum = await call({ action: "getSummary", topicIds: config.topics.map((t) => t.id) }, 25000, url);
    if (sum.ok) counts = sum.counts as Record<string, number>;
  }
  return { config, counts };
}

/** Changes the open/closed switches of one sheet (latest settings are read first, then written back). */
export async function setSwitches(
  url: string,
  patch: Partial<Pick<RoomConfig, "submissionsClosed" | "inboxClosed" | "closeAt">>,
): Promise<"ok" | "locked" | "error"> {
  const password = getPasswordFor(url);
  if (!password) return "locked";
  const latest = await call({ action: "getConfig" }, 25000, url);
  const config = latest.ok ? (latest.config as RoomConfig | null) : null;
  if (!config) return "error";
  const res = await call({ action: "setConfig", password, config: { ...config, ...patch } }, 25000, url);
  if (res.ok) return "ok";
  if (res.reason === "bad_password") {
    setPasswordFor(url, "");
    return "locked";
  }
  return "error";
}
