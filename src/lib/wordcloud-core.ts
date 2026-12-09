// Shared, browser-safe helpers for the live word cloud app.

import { tenantId, tenantIdOf } from "./cloud";

export type TopicId = string;
export const MIN_TOPICS = 1;
export const MAX_TOPICS = 12;

/** The style a topic's big screen starts in. The screen can still switch between all three. */
export type TopicMode = "cloud" | "shape" | "board";

export type TopicConfig = {
  id: TopicId;
  name: string;
  /** SUGGESTED length shown to the audience — not enforced (only ABSOLUTE_MAX_WORD_LENGTH is). */
  maxLength?: number;
  /** Default display style. Missing = derived from the old character limit (older saved configs). */
  mode?: TopicMode;
  /** Only enabled topics get a screen link / QR code. Missing = enabled (older saved configs). */
  enabled?: boolean;
  /** Message-board topics only: the sender may address a message to someone on the roster. */
  allowRecipient?: boolean;
  /** Optional note shown on the big screen, to the right of the title. */
  description?: string;
};

export function isTopicEnabled(topic: TopicConfig | undefined): boolean {
  return Boolean(topic) && topic!.enabled !== false;
}

/** Hard ceiling regardless of what a topic is configured to allow (abuse guard). */
export const ABSOLUTE_MAX_WORD_LENGTH = 200;
/** Default per-topic limit for new topics — short, word-cloud-friendly. */
export const DEFAULT_TOPIC_MAX_LENGTH = 5;

/** Suggested length defaults per style. */
export const BOARD_SUGGESTED_LENGTH = 150;

export function topicDefaultMode(topic: TopicConfig | undefined): TopicMode {
  if (topic?.mode === "cloud" || topic?.mode === "shape" || topic?.mode === "board") return topic.mode;
  // Older configs had no mode: a limit above 5 characters meant "message board".
  const n = topic?.maxLength;
  return typeof n === "number" && n > DEFAULT_TOPIC_MAX_LENGTH ? "board" : "cloud";
}

/**
 * Styles the big screen may switch between. A board topic stays a board;
 * cloud / shape topics can swap between those two. Only the host can move a
 * topic across the line, by changing its default style.
 */
export function allowedModes(topic: TopicConfig | undefined): TopicMode[] {
  return topicDefaultMode(topic) === "board" ? ["board"] : ["cloud", "shape"];
}

/** Suggested (soft) length for the audience; purely advisory. */
export function topicSuggestedLength(topic: TopicConfig | undefined): number {
  const n = topic?.maxLength;
  if (typeof n === "number" && Number.isFinite(n) && n >= 1) {
    return Math.min(Math.floor(n), ABSOLUTE_MAX_WORD_LENGTH);
  }
  return topicDefaultMode(topic) === "board" ? BOARD_SUGGESTED_LENGTH : DEFAULT_TOPIC_MAX_LENGTH;
}

/** Smallest unused topic number, so newly added topics keep tidy, short ids like "4", "5"… */
export function nextTopicId(existing: TopicConfig[]): string {
  let max = 0;
  for (const t of existing) {
    const n = Number(t.id);
    if (Number.isFinite(n) && n > max) max = n;
  }
  return String(max + 1);
}

export type RoomConfig = {
  room: string;
  topics: TopicConfig[];
  filterEnabled: boolean;
  /** Extra blocked words added by the host (shared through cloud sync). */
  extraBlocklist?: string[];
  /** Host pressed 「結束投稿」: nobody can submit any more (screens keep working). */
  submissionsClosed?: boolean;
  /** Submissions close automatically at this time (ms since epoch). 0 / missing = never. */
  closeAt?: number;
  /** Host closed the 「鼓勵我的那道光」 lookup page: nobody can read their messages any more. */
  inboxClosed?: boolean;
};

/** True once the host closed submissions or the scheduled closing time has passed. */
export function isSubmissionClosed(config: Pick<RoomConfig, "submissionsClosed" | "closeAt"> | null | undefined, now = Date.now()): boolean {
  if (!config) return false;
  if (config.submissionsClosed === true) return true;
  return typeof config.closeAt === "number" && config.closeAt > 0 && now >= config.closeAt;
}

export const DEFAULT_ROOM = "main";

export const DEFAULT_CONFIG: RoomConfig = {
  room: DEFAULT_ROOM,
  topics: [
    { id: "1", name: "主題 1", maxLength: DEFAULT_TOPIC_MAX_LENGTH, mode: "cloud", enabled: false },
  ],
  filterEnabled: true,
};

const CONFIG_KEY = "wc:config";

/**
 * Where this tab keeps its config copy. A connected sheet has its own slot (so tabs on
 * different sheets never see or save each other's topics); the plain key is only for
 * single-machine mode.
 */
export function configStorageKey(url?: string): string {
  const t = url === undefined ? tenantId() : tenantIdOf(url);
  return t ? `${CONFIG_KEY}:${t}` : CONFIG_KEY;
}

export function loadConfig(): RoomConfig {
  if (typeof window === "undefined") return DEFAULT_CONFIG;
  try {
    const raw = window.localStorage.getItem(configStorageKey());
    if (!raw) return DEFAULT_CONFIG;
    const parsed = JSON.parse(raw) as Partial<RoomConfig>;
    return {
      room: parsed.room || DEFAULT_ROOM,
      topics:
        Array.isArray(parsed.topics) &&
        parsed.topics.length >= MIN_TOPICS &&
        parsed.topics.length <= MAX_TOPICS
          ? (parsed.topics as TopicConfig[])
          : DEFAULT_CONFIG.topics,
      filterEnabled: parsed.filterEnabled !== false,
      extraBlocklist: Array.isArray(parsed.extraBlocklist)
        ? parsed.extraBlocklist.filter((w): w is string => typeof w === "string")
        : [],
      submissionsClosed: parsed.submissionsClosed === true,
      inboxClosed: parsed.inboxClosed === true,
      closeAt: typeof parsed.closeAt === "number" && parsed.closeAt > 0 ? parsed.closeAt : 0,
    };
  } catch {
    return DEFAULT_CONFIG;
  }
}

export function saveConfig(config: RoomConfig) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(configStorageKey(), JSON.stringify(config));
}

/* ------------------------------------------------------------------ */
/* Sensitive words                                                     */
/* ------------------------------------------------------------------ */

// No built-in words: only the host's own list (set on the host page) is used.
export const BUILT_IN_BLOCKLIST: string[] = [];

const EXTRA_KEY = "wc:blocklist";

export function loadBlocklist(): string[] {
  if (typeof window === "undefined") return BUILT_IN_BLOCKLIST;
  try {
    const raw = window.localStorage.getItem(EXTRA_KEY);
    const extra: string[] = raw ? JSON.parse(raw) : [];
    return [...BUILT_IN_BLOCKLIST, ...extra];
  } catch {
    return BUILT_IN_BLOCKLIST;
  }
}

/** Built-in list plus the host's extra words from a room config. */
export function blocklistFor(config: Pick<RoomConfig, "extraBlocklist">): string[] {
  return [...BUILT_IN_BLOCKLIST, ...(config.extraBlocklist ?? [])];
}

export function saveExtraBlocklist(words: string[]) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(EXTRA_KEY, JSON.stringify(words));
}

export function isBlocked(word: string, list = loadBlocklist()): boolean {
  const lower = word.toLowerCase();
  return list.some((bad) => bad && lower.includes(bad.toLowerCase()));
}

/**
 * Trims and tidies a submission. Single line breaks are kept (multi-line
 * messages), runs of spaces collapse, and only the hidden safety cap applies.
 */
export function normalizeWord(raw: string, maxLength: number = ABSOLUTE_MAX_WORD_LENGTH): string {
  const limit = Math.min(Math.max(1, Math.floor(maxLength)), ABSOLUTE_MAX_WORD_LENGTH);
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim()
    .slice(0, limit)
    .trim();
}

/* ------------------------------------------------------------------ */
/* Storage of topic data                                               */
/* ------------------------------------------------------------------ */

export type TopicData = {
  counts: Record<string, number>;
  records: { w: string; t: number; r?: string }[];
};

export const EMPTY_DATA: TopicData = { counts: {}, records: [] };

export function dataKey(room: string, topicId: TopicId) {
  return `wc:data:${room}:${topicId}`;
}

export function loadTopicData(room: string, topicId: TopicId): TopicData {
  if (typeof window === "undefined") return { counts: {}, records: [] };
  try {
    const raw = window.localStorage.getItem(dataKey(room, topicId));
    if (!raw) return { counts: {}, records: [] };
    const parsed = JSON.parse(raw) as TopicData;
    return {
      counts: parsed.counts ?? {},
      records: Array.isArray(parsed.records) ? parsed.records : [],
    };
  } catch {
    return { counts: {}, records: [] };
  }
}

export function saveTopicData(room: string, topicId: TopicId, data: TopicData) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(dataKey(room, topicId), JSON.stringify(data));
  } catch {
    // storage full — drop the oldest half of the log and retry once
    const trimmed: TopicData = {
      counts: data.counts,
      records: data.records.slice(-Math.floor(data.records.length / 2)),
    };
    try {
      window.localStorage.setItem(dataKey(room, topicId), JSON.stringify(trimmed));
    } catch {
      /* give up silently; the in-memory cloud keeps working */
    }
  }
}

/** Combines two topics' data: word counts add up, records are merged in time order. */
export function mergeTopicData(a: TopicData, b: TopicData): TopicData {
  const counts: Record<string, number> = { ...a.counts };
  for (const [w, n] of Object.entries(b.counts)) counts[w] = (counts[w] ?? 0) + n;
  const records = [...a.records, ...b.records].sort((x, y) => x.t - y.t);
  return { counts, records };
}

/** Where a topic's saved shape mask lives (per connected sheet). */
export function maskStorageKey(topicId: TopicId, url?: string): string {
  const t = url === undefined ? tenantId() : tenantIdOf(url);
  return t ? `wc:mask:${t}:${topicId}` : `wc:mask:${topicId}`;
}

export function removeTopicData(room: string, topicId: TopicId) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(dataKey(room, topicId));
  } catch {
    /* ignore */
  }
}

export function topicHasData(room: string, topicId: TopicId): boolean {
  const d = loadTopicData(room, topicId);
  return Object.keys(d.counts).length > 0 || d.records.length > 0;
}

/** Safe file name built from a topic name (keeps Chinese, strips characters filesystems reject). */
export function csvFilename(topicName: string): string {
  const cleaned = topicName.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "").trim().slice(0, 60);
  return `${cleaned || "topic"}.csv`;
}

export function mergeWords(data: TopicData, words: string[], ts: number): TopicData {
  const counts = { ...data.counts };
  const records = data.records.slice();
  for (const w of words) {
    counts[w] = (counts[w] ?? 0) + 1;
    records.push({ w, t: ts });
  }
  return { counts, records };
}

/* ------------------------------------------------------------------ */
/* CSV                                                                 */
/* ------------------------------------------------------------------ */

function csvEscape(value: string | number) {
  const s = String(value);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(data: TopicData, topicName: string): string {
  const lines = ["type,topic,word,count,time"];
  const sorted = Object.entries(data.counts).sort((a, b) => b[1] - a[1]);
  for (const [word, count] of sorted) {
    lines.push(["count", topicName, word.replace(/\n/g, "\\n"), count, ""].map(csvEscape).join(","));
  }
  for (const r of data.records) {
    lines.push(
      ["record", topicName, r.w.replace(/\n/g, "\\n"), "", new Date(r.t).toISOString()].map(csvEscape).join(","),
    );
  }
  return "\uFEFF" + lines.join("\n");
}

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else quoted = false;
      } else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

/** Merge an exported CSV back into existing data. Returns the merged copy. */
export function mergeCsv(existing: TopicData, csv: string): TopicData {
  const counts = { ...existing.counts };
  const records = existing.records.slice();
  const text = csv.replace(/^\uFEFF/, "");
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return existing;

  const header = parseCsvLine(lines[0]!).map((h) => h.trim().toLowerCase());
  const hasTypeCol = header[0] === "type";
  const idx = (name: string) => header.indexOf(name);

  for (let i = 1; i < lines.length; i++) {
    const cells = parseCsvLine(lines[i]!);
    if (hasTypeCol) {
      const type = cells[0]?.trim();
      const word = normalizeWord((cells[idx("word")] ?? "").replace(/\\n/g, "\n"));
      if (!word) continue;
      if (type === "count") {
        const n = Number(cells[idx("count")] ?? 0);
        if (Number.isFinite(n) && n > 0) counts[word] = (counts[word] ?? 0) + n;
      } else if (type === "record") {
        const t = Date.parse(cells[idx("time")] ?? "");
        records.push({ w: word, t: Number.isFinite(t) ? t : Date.now() });
      }
    } else {
      // Tolerate a plain "word,count" file.
      const word = normalizeWord((cells[0] ?? "").replace(/\\n/g, "\n"));
      const n = Number(cells[1] ?? 1);
      if (word) counts[word] = (counts[word] ?? 0) + (Number.isFinite(n) && n > 0 ? n : 1);
    }
  }
  return { counts, records };
}

export function downloadCsv(filename: string, content: string) {
  const blob = new Blob([content], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/* ------------------------------------------------------------------ */
/* Colour themes                                                       */
/* ------------------------------------------------------------------ */

export type Palette = {
  id: string;
  name: string;
  background: string;
  colors: string[];
  stroke: string;
};

export const PALETTES: Palette[] = [
  {
    id: "grey-wall",
    name: "灰牆超高對比",
    background: "#000000",
    colors: ["#FFFFFF", "#FFE600", "#00F0FF", "#22C55E", "#F59E0B", "#EC4899"],
    stroke: "#000000",
  },
  {
    id: "aurora",
    name: "極光霓虹",
    background: "#070b1a",
    colors: ["#7dd3fc", "#a78bfa", "#f472b6", "#34d399", "#60a5fa", "#e0e7ff"],
    stroke: "#02040d",
  },
  {
    id: "dark",
    name: "深色暗黑",
    background: "#1a1a1b",
    colors: ["#ffffff", "#d4d4d8", "#67e8f9", "#86efac", "#fcd34d", "#f9a8d4"],
    stroke: "#09090b",
  },
  {
    id: "bright",
    name: "明亮高對比",
    background: "#f4f4f5",
    colors: ["#09090b", "#0047AB", "#006B3C", "#9F1239", "#7C2D12", "#581C87"],
    stroke: "#ffffff",
  },
  {
    id: "sunset",
    name: "落日",
    background: "#1a0b10",
    colors: ["#fb7185", "#fbbf24", "#f97316", "#fcd34d", "#f472b6", "#fee2e2"],
    stroke: "#120408",
  },
  {
    id: "forest",
    name: "森林",
    background: "#06140f",
    colors: ["#34d399", "#a3e635", "#22d3ee", "#86efac", "#fde68a", "#ecfdf5"],
    stroke: "#020b08",
  },
  {
    id: "mono",
    name: "純白",
    background: "#0a0a0a",
    colors: ["#ffffff", "#d4d4d8", "#a1a1aa", "#e4e4e7", "#f4f4f5"],
    stroke: "#000000",
  },
  {
    id: "candy",
    name: "霓虹",
    background: "#0b0718",
    colors: ["#ff5fd2", "#5eead4", "#c084fc", "#facc15", "#38bdf8"],
    stroke: "#030108",
  },
];

export function paletteById(id: string): Palette {
  const selected = PALETTES.find((p) => p.id === id);
  if (selected) return selected;
  return {
    id: "grey-wall",
    name: "灰牆超高對比",
    background: "#000000",
    colors: ["#FFFFFF", "#FFE600", "#00F0FF", "#22C55E", "#F59E0B", "#EC4899"],
    stroke: "#000000",
  };
}

/* ------------------------------------------------------------------ */
/* Misc                                                                */
/* ------------------------------------------------------------------ */

/**
 * Audience link. With a topicId the link carries ONLY that topic, so each
 * topic's QR code is its own — scanning it never lets the phone switch to
 * another topic (another topic needs its own QR code).
 */
export function joinUrl(
  origin: string,
  room: string,
  topics: TopicConfig[],
  topicId?: TopicId,
  closeAt?: number,
) {
  const list = topicId
    ? topics.filter((t) => t.id === topicId)
    : topics.filter((t) => isTopicEnabled(t));
  const params = new URLSearchParams({ room, ids: list.map((t) => t.id).join(",") });
  list.forEach((t) => {
    params.set(`n${t.id}`, t.name);
    params.set(`m${t.id}`, String(topicSuggestedLength(t)));
    params.set(`t${t.id}`, topicDefaultMode(t));
  });
  if (topicId) params.set("topic", topicId);
  // Single-machine links carry their own closing time (there is no server to ask).
  if (closeAt && closeAt > 0) params.set("until", String(closeAt));
  return `${origin}/join?${params.toString()}`;
}

/** Reads the topic list out of the audience URL, falling back to defaults. */
export function topicsFromSearch(search: URLSearchParams): TopicConfig[] {
  const idsParam = search.get("ids");
  const ids = idsParam
    ? idsParam
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : DEFAULT_CONFIG.topics.map((t) => t.id);
  return ids.map((id, i) => {
    const m = Number(search.get(`m${id}`));
    const mode = search.get(`t${id}`);
    return {
      id,
      name: search.get(`n${id}`) || DEFAULT_CONFIG.topics[i]?.name || `主題 ${id}`,
      maxLength: Number.isFinite(m) && m >= 1 ? m : DEFAULT_TOPIC_MAX_LENGTH,
      mode: mode === "board" || mode === "shape" || mode === "cloud" ? (mode as TopicMode) : "cloud",
    };
  });
}

/** Live channel for one topic. `tenant` (the connected sheet's id) keeps different organisers apart. */
export function channelName(room: string, topicId: TopicId, tenant = "") {
  return `wc:${tenant ? tenant + ":" : ""}${room}:topic${topicId}`;
}

/** Channel the host uses to tell open big screens that the shared config changed. */
export function controlChannelName(tenant = "") {
  return `wc:${tenant ? tenant + ":" : ""}control`;
}

/** Audience link when a Google Sheet is connected: topics/names/limits come from the sheet itself. */
export function joinUrlCloud(origin: string, scriptParam: string, topicId?: TopicId) {
  const params = new URLSearchParams({ s: scriptParam });
  if (topicId) params.set("topic", topicId);
  return `${origin}/join?${params.toString()}`;
}
