import { createFileRoute } from "@tanstack/react-router";
import { ClientOnly } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState, type InputHTMLAttributes } from "react";

import { ErrorBoundary } from "@/components/ErrorBoundary";
import { QrPanel } from "@/components/QrPanel";
import { preferLocalKey, useWordCloudConfig } from "@/hooks/use-wordcloud-config";
import appsScriptCode from "../../apps-script/Code.gs?raw";
import {
  fetchConfigFromUrl,
  fetchExportData,
  fetchRemoteData,
  fetchRemoteSummary,
  getScriptUrl,
  listConnections,
  parseScriptUrl,
  removeConnection,
  renameConnection,
  saveConnection,
  type SavedConnection,
  replaceRemoteData,
  scriptParam,
  setScriptUrl,
  tenantId,
  testConnection,
} from "@/lib/cloud";
import { LOCAL_KEY_STORAGE, resetAblyClient, useAbly } from "@/lib/ably-client";
import {
  BOARD_SUGGESTED_LENGTH,
  DEFAULT_CONFIG,
  DEFAULT_TOPIC_MAX_LENGTH,
  isSubmissionClosed,
  isTopicEnabled,
  controlChannelName,
  joinUrl,
  joinUrlCloud,
  loadTopicData,
  mergeTopicData,
  MAX_TOPICS,
  MIN_TOPICS,
  nextTopicId,
  removeTopicData,
  saveExtraBlocklist,
  topicDefaultMode,
  topicHasData,
  topicSuggestedLength,
  type TopicConfig,
  type TopicData,
  type TopicMode,
} from "@/lib/wordcloud-core";
import { downloadXlsx, formatTime } from "@/lib/xlsx-io";
import { configStorageKey } from "@/lib/wordcloud-core";

const MODE_LABELS: Record<TopicMode, string> = {
  cloud: "文字雲",
  shape: "形狀（愛心／星星／雲朵／天燈）",
  board: "留言板",
};

type LocalTopicData = { id: string; name: string; keys: string[]; data: TopicData };

/** Finds submissions stored only in this browser (from single-machine use), per topic. */
function scanLocalData(topics: TopicConfig[]): LocalTopicData[] {
  const out: LocalTopicData[] = [];
  try {
    const keys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith("wc:data:")) keys.push(k);
    }
    for (const t of topics) {
      const mine = keys.filter((k) => k.endsWith(`:${t.id}`));
      let data: TopicData = { counts: {}, records: [] };
      for (const k of mine) {
        try {
          const d = JSON.parse(window.localStorage.getItem(k) ?? "null") as TopicData | null;
          if (d && d.counts) data = mergeTopicData(data, { counts: d.counts, records: d.records ?? [] });
        } catch {
          /* skip unreadable */
        }
      }
      if (Object.keys(data.counts).length > 0 || data.records.length > 0) {
        out.push({ id: t.id, name: t.name, keys: mine, data });
      }
    }
  } catch {
    /* ignore */
  }
  return out;
}

export const Route = createFileRoute("/host")({
  head: () => ({
    meta: [
      { title: "主辦方控制台｜點亮「心」光" },
      {
        name: "description",
        content: "設定主題（數量可自行增減）與敏感詞，產生觀眾掃碼 QR Code，並開啟對應的大螢幕。",
      },
      { property: "og:title", content: "主辦方控制台｜點亮「心」光" },
      { property: "og:description", content: "建立主題、產生 QR Code、開啟大螢幕。" },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: HostRoute,
});

function HostRoute() {
  return (
    <ClientOnly fallback={<div className="min-h-screen bg-background" />}>
      <ErrorBoundary>
        <HostPage />
      </ErrorBoundary>
    </ClientOnly>
  );
}

function HostPage() {
  const { status, error, client } = useAbly();
  const clientRef = useRef(client);
  clientRef.current = client;
  const { config, update, ready, cloud, link, sync, unlocked, unlock, lock } = useWordCloudConfig({
    // Tell open big screens to re-read the shared config right away.
    onSaved: () => {
      void clientRef.current?.channels.get(controlChannelName(tenantId())).publish("config", { ts: Date.now() });
    },
  });
  const [origin, setOrigin] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [extraWords, setExtraWords] = useState("");
  const [savedNote, setSavedNote] = useState("");
  const [keyPassword, setKeyPassword] = useState("");
  const [keyPasswordError, setKeyPasswordError] = useState("");
  const [scriptUrl, setScriptUrlState] = useState("");
  const [connections, setConnections] = useState<SavedConnection[]>([]);
  const [scriptInput, setScriptInput] = useState("");
  const [connNote, setConnNote] = useState("");
  const [connBusy, setConnBusy] = useState(false);
  const [localItems, setLocalItems] = useState<LocalTopicData[]>([]);
  const [uploadNote, setUploadNote] = useState("");
  const [codeCopied, setCodeCopied] = useState(false);
  // Which way of working the host picked: one computer ("local") or several ("sync").
  const [choice, setChoice] = useState<"local" | "sync" | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});

  useEffect(() => {
    setOrigin(window.location.origin);
    const saved = getScriptUrl();
    setScriptUrlState(saved);
    setScriptInput(saved);
    // Make sure the sheet this tab is on is in the saved list (so it can be named and switched back to).
    setConnections(saved ? saveConnection(saved) : listConnections());
    // The mode is chosen anew each visit; only a reload we triggered ourselves (connect / disconnect) carries it over.
    try {
      const carried = window.sessionStorage.getItem("wc:nextChoice");
      window.sessionStorage.removeItem("wc:nextChoice");
      if (carried === "sync" || carried === "local") setChoice(carried);
      else if (new URLSearchParams(window.location.search).has("s")) setChoice("sync"); // opened from the overview page
    } catch {
      /* ignore */
    }
    setApiKey(window.localStorage.getItem(LOCAL_KEY_STORAGE) ?? "");
  }, []);

  // Extra blocked words come from the (shared) config.
  useEffect(() => {
    if (!ready) return;
    const local = window.localStorage.getItem("wc:blocklist");
    const fromConfig = config.extraBlocklist ?? [];
    const list = fromConfig.length > 0 ? fromConfig : local ? (JSON.parse(local) as string[]) : [];
    setExtraWords(list.join("、"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    const refresh = async () => {
      if (cloud === "on") {
        const remote = await fetchRemoteSummary(
          config.room,
          config.topics.map((t) => t.id),
        );
        if (!cancelled && remote) setCounts(remote);
        return;
      }
      const next: Record<string, number> = {};
      for (const t of config.topics) {
        next[t.id] = Object.keys(loadTopicData(config.room, t.id).counts).length;
      }
      if (!cancelled) setCounts(next);
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), cloud === "on" ? 10000 : 3000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [config.room, config.topics, ready, cloud]);

  useEffect(() => {
    if (!ready || !scriptUrl) {
      setLocalItems([]);
      return;
    }
    setLocalItems(scanLocalData(config.topics));
  }, [ready, scriptUrl, config.topics]);

  // Single-machine mode has no sheet to check a password against, so the Ably key box is open there.
  const keyAccess = unlocked || link === "local";
  const sp = scriptUrl ? scriptParam(scriptUrl) : "";
  const generalUrl = useMemo(
    () =>
      !origin
        ? ""
        : sp
          ? joinUrlCloud(origin, sp)
          : joinUrl(origin, config.room, config.topics, undefined, config.closeAt),
    [origin, sp, config.room, config.topics],
  );
  const screensUrl = origin && sp ? `${origin}/screens?s=${encodeURIComponent(sp)}` : "";
  const enabledCount = config.topics.filter((t) => isTopicEnabled(t)).length;
  const [closeInput, setCloseInput] = useState("");
  useEffect(() => {
    setCloseInput(config.closeAt ? toLocalInput(config.closeAt) : "");
  }, [config.closeAt]);
  const inboxEnabled = config.topics.some((t) => isTopicEnabled(t) && t.allowRecipient === true);
  const inboxUrl = origin && sp ? `${origin}/inbox?s=${encodeURIComponent(sp)}` : "";

  const statusText =
    status === "connected"
      ? "已連線"
      : status === "connecting"
        ? "連線中…"
        : status === "disconnected"
          ? "已中斷，重新連線中…"
          : `連線失敗：${error}`;

  async function tryUnlock() {
    const result = await unlock(keyPassword);
    if (result === "ok") {
      setKeyPassword("");
      setKeyPasswordError("");
    } else if (result === "no_store") {
      setKeyPasswordError("請先在上方連線 Google 試算表，才能驗證主辦密碼");
    } else if (result === "password_not_set") {
      setKeyPasswordError("試算表的 Apps Script 還沒設定 HOST_PASSWORD（指令碼屬性）");
    } else if (result === "network") {
      setKeyPasswordError("連不上試算表，請稍後再試");
    } else {
      setKeyPasswordError("密碼錯誤");
    }
  }

  function chooseMode(next: "local" | "sync") {
    if (next === choice) return;
    if (next === "local" && scriptUrl) {
      if (
        !window.confirm(
          "要改用單機模式嗎？\n這台電腦會中斷與 Google 試算表的連線，之後的設定與投稿只存在這台電腦。試算表裡原有的資料不會被刪除。",
        )
      )
        return;
      try {
        window.sessionStorage.setItem("wc:nextChoice", "local");
      } catch {
        /* ignore */
      }
      setScriptUrl("");
      window.location.reload();
      return;
    }
    setChoice(next);
  }

  async function connectSheet() {
    const parsed = parseScriptUrl(scriptInput);
    if (!parsed) {
      setConnNote("網址格式不對，請貼上 Apps Script 部署後的「網頁應用程式網址」（結尾是 /exec）");
      return;
    }
    setConnBusy(true);
    setConnNote("連線測試中…");
    const ok = await testConnection(parsed);
    setConnBusy(false);
    if (!ok) {
      setConnNote("連線失敗：請確認已部署成「網頁應用程式」且「誰可以存取」選「所有人」");
      return;
    }
    // If the sheet already holds settings and this computer has its own, ask which to keep.
    const remote = await fetchConfigFromUrl(parsed);
    const localIsDefault = JSON.stringify(config) === JSON.stringify(DEFAULT_CONFIG);
    // Already on another sheet: the settings on screen belong to that sheet, not to "this computer".
    if (!scriptUrl && remote.ok && remote.config && !localIsDefault) {
      const useSheet = window.confirm(
        "這份試算表裡已經有活動設定，這台電腦也有自己的設定。\n\n按「確定」＝使用試算表裡的設定（這台目前的設定會被取代）。\n按「取消」＝保留這台電腦的設定（解鎖後會覆蓋試算表裡的設定）。",
      );
      try {
        if (useSheet) window.localStorage.removeItem(preferLocalKey(parsed));
        else window.localStorage.setItem(preferLocalKey(parsed), "1");
      } catch {
        /* ignore */
      }
    } else {
      try {
        window.localStorage.removeItem(preferLocalKey(parsed));
      } catch {
        /* ignore */
      }
    }
    // First connection of a single-machine setup: this computer's settings become the new sheet's starting copy.
    try {
      if (!scriptUrl) {
        const mine = window.localStorage.getItem(configStorageKey());
        if (mine) window.localStorage.setItem(configStorageKey(parsed), mine);
      }
    } catch {
      /* ignore */
    }
    saveConnection(parsed);
    switchTo(parsed, Boolean(scriptUrl));
  }

  /** Points this tab at another saved sheet and reloads, starting clean (no other sheet's settings carried over). */
  function switchTo(url: string, clean: boolean) {
    try {
      if (clean) window.localStorage.removeItem(preferLocalKey(url));
      window.sessionStorage.setItem("wc:nextChoice", "sync");
    } catch {
      /* ignore */
    }
    setScriptUrl(url);
    window.location.reload();
  }

  async function uploadLocalData() {
    if (localItems.length === 0) return;
    const names = localItems.map((i) => `「${i.name}」`).join("、");
    if (
      !window.confirm(
        `要把這台電腦上的投稿資料（${names}）合併上傳到你的試算表嗎？\n上傳成功後，這台電腦上的本機資料會被清除，避免重複上傳。`,
      )
    )
      return;
    setUploadNote("上傳中…");
    for (const item of localItems) {
      const remoteData = await fetchRemoteData(config.room, item.id);
      const merged = mergeTopicData(remoteData ?? { counts: {}, records: [] }, item.data);
      const ok = await replaceRemoteData(config.room, item.id, merged);
      if (!ok) {
        setUploadNote(`「${item.name}」上傳失敗：請確認已用主辦密碼解鎖、設定已同步到試算表，再試一次。`);
        return;
      }
      for (const k of item.keys) {
        try {
          window.localStorage.removeItem(k);
        } catch {
          /* ignore */
        }
      }
    }
    setLocalItems(scanLocalData(config.topics));
    setUploadNote("已上傳完成，本機資料已清除。");
  }

  async function copyScriptCode() {
    try {
      await navigator.clipboard.writeText(appsScriptCode);
      setCodeCopied(true);
      window.setTimeout(() => setCodeCopied(false), 3000);
    } catch {
      window.alert("無法自動複製，請改開專案裡的 apps-script/Code.gs 手動複製。");
    }
  }

  function disconnectSheet() {
    if (!window.confirm("要中斷與 Google 試算表的連線嗎？\n試算表裡的資料與設定不會被刪除，之後可以從「已儲存的連線」切回；這台電腦會回到全新的單機設定。")) return;
    try {
      window.sessionStorage.setItem("wc:nextChoice", "local");
    } catch {
      /* ignore */
    }
    // Back to single-machine mode starts clean: the sheet's topics must not travel along and
    // later be written into the next sheet. (Reconnecting the same sheet restores its own copy.)
    try {
      window.localStorage.removeItem(configStorageKey(""));
    } catch {
      /* ignore */
    }
    setScriptUrl("");
    window.location.reload();
  }

  function saveApiKey() {
    window.localStorage.setItem(LOCAL_KEY_STORAGE, apiKey.trim());
    resetAblyClient();
    setSavedNote("已儲存，重新整理後生效");
    window.setTimeout(() => setSavedNote(""), 3000);
  }

  function saveBlocklist() {
    const words = extraWords
      .split(/[,，、\s]+/)
      .map((w) => w.trim())
      .filter(Boolean);
    saveExtraBlocklist(words);
    update({ ...config, extraBlocklist: words, filterEnabled: true });
    setSavedNote("敏感詞已更新");
    window.setTimeout(() => setSavedNote(""), 3000);
  }

  function addTopic() {
    if (config.topics.length >= MAX_TOPICS) return;
    const id = nextTopicId(config.topics);
    const newTopic: TopicConfig = {
      id,
      name: `主題 ${config.topics.length + 1}`,
      maxLength: DEFAULT_TOPIC_MAX_LENGTH,
      mode: "cloud",
      enabled: false,
    };
    update({ ...config, topics: [...config.topics, newTopic] });
  }

  // Message details (who each board note is addressed to) — host's eyes only.
  const [detailFor, setDetailFor] = useState<string | null>(null);
  const [detailRows, setDetailRows] = useState<TopicData["records"] | null>(null);
  const [detailBusy, setDetailBusy] = useState(false);
  const [detailError, setDetailError] = useState("");

  async function loadDetail(id: string) {
    setDetailFor(id);
    setDetailBusy(true);
    setDetailError("");
    const data = await fetchExportData(id);
    setDetailBusy(false);
    if (!data) {
      setDetailRows(null);
      setDetailError("讀取失敗：請確認主辦密碼正確且網路正常。");
      return;
    }
    setDetailRows(data.records.slice().sort((a, b) => b.t - a.t));
  }

  // One dialog instead of two browser prompts: delete, optionally keeping an Excel copy.
  const [deleteDialog, setDeleteDialog] = useState<{
    id: string;
    name: string;
    existing: TopicData | null;
  } | null>(null);
  const [deleting, setDeleting] = useState(false);

  async function removeTopic(id: string) {
    if (config.topics.length <= MIN_TOPICS) return;
    if (cloud === "on" && !unlocked) {
      window.alert("請先在上方輸入主辦密碼解鎖，才能刪除主題。");
      return;
    }
    const topic = config.topics.find((t) => t.id === id);
    const name = topic?.name ?? id;
    const existing =
      cloud === "on" ? await fetchRemoteData(config.room, id) : loadTopicData(config.room, id);
    const hasData = existing
      ? Object.keys(existing.counts).length > 0 || existing.records.length > 0
      : topicHasData(config.room, id);
    setDeleteDialog({ id, name, existing: hasData ? existing : null });
  }

  async function confirmDelete(exportFirst: boolean) {
    if (!deleteDialog || deleting) return;
    const { id, name, existing } = deleteDialog;
    setDeleting(true);
    try {
      if (exportFirst && existing) await downloadXlsx(name, existing);
      if (cloud === "on") {
        const ok = await replaceRemoteData(config.room, id, null);
        if (!ok) {
          window.alert("雲端資料刪除失敗，主題未刪除，請稍後再試。");
          return;
        }
      }
      removeTopicData(config.room, id);
      // Numbers on screen and on the worksheet tabs follow the order; topics that still carry the
      // automatic name 「主題 N」 are renamed to their new number. (Internal ids stay unchanged.)
      const topics = config.topics
        .filter((t) => t.id !== id)
        .map((t, i) => (/^主題 \d+$/.test(t.name) ? { ...t, name: `主題 ${i + 1}` } : t));
      update({ ...config, topics });
      setDeleteDialog(null);
    } finally {
      setDeleting(false);
    }
  }

  return (
    <main className="min-h-screen bg-background px-5 py-10">
      <div className="mx-auto max-w-5xl">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-3xl font-black text-foreground">主辦方控制台</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              設定主題（可自行新增或刪除），產生掃碼網址；每個主題可單獨投影，也可以輪播。
              {scriptUrl ? `　目前連線：${connections.find((c) => c.url === scriptUrl)?.name ?? "你的試算表"}` : ""}
            </p>
          </div>
          <div className="flex items-center gap-2 rounded-full border border-border bg-card px-4 py-2 text-sm">
            <span
              className={
                "inline-block h-2.5 w-2.5 rounded-full " +
                (status === "connected"
                  ? "bg-primary"
                  : status === "error"
                    ? "bg-destructive"
                    : "bg-muted-foreground animate-pulse")
              }
            />
            {statusText}
          </div>
        </header>

        <section className="mt-6">
          <h2 className="text-base font-bold text-foreground">你要怎麼使用？</h2>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => chooseMode("local")}
              className={
                "rounded-2xl border p-5 text-left transition " +
                (choice === "local"
                  ? "border-primary bg-primary/10"
                  : "border-border bg-card hover:bg-secondary")
              }
            >
              <p className="text-lg font-bold text-foreground">
                {choice === "local" ? "● " : "○ "}單機模式
              </p>
              <p className="mt-1 text-sm text-muted-foreground">
                只用這一台電腦，最簡單，不需要 Google 帳號。大螢幕在這台電腦另開視窗（可拖到外接螢幕）。
              </p>
            </button>
            <button
              type="button"
              onClick={() => chooseMode("sync")}
              className={
                "rounded-2xl border p-5 text-left transition " +
                (choice === "sync"
                  ? "border-primary bg-primary/10"
                  : "border-border bg-card hover:bg-secondary")
              }
            >
              <p className="text-lg font-bold text-foreground">
                {choice === "sync" ? "● " : "○ "}多機同步模式
              </p>
              <p className="mt-1 text-sm text-muted-foreground">
                用你自己的 Google 試算表。A 管理、B 大螢幕、C 投稿可以分在不同電腦。需一次性設定（約 5 分鐘）。
              </p>
            </button>
          </div>
        </section>

        {choice === null ? (
          <p className="mt-6 rounded-2xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
            請先選擇上面的使用方式，才會顯示設定與主題管理。
          </p>
        ) : (
          <>
        {choice === "sync" ? (
          <>
        <div
          className={
            "mt-5 rounded-xl border px-4 py-3 text-sm " +
            (link === "unreachable"
              ? "border-destructive bg-destructive/10 text-destructive"
              : link === "synced"
                ? "border-primary/40 bg-primary/10 text-foreground"
                : "border-border bg-card text-muted-foreground")
          }
        >
          {link === "local"
            ? "目前模式：單機。設定與資料只存在這台電腦的瀏覽器，其他電腦看不到。要多台電腦共用，請在下方連線你的 Google 試算表。"
            : link === "checking"
              ? "目前模式：多機同步。正在檢查試算表連線…"
              : link === "synced"
                ? "目前模式：多機同步。已連線到你的試算表，設定與投稿會在所有電腦間共用。"
                : "⚠ 連不上你的試算表（網路問題，或 Apps Script 暫時沒有回應）。為避免設定不同步，編輯已暫停，每 10 秒自動重試。"}
        </div>

        <section className="mt-6 rounded-2xl border border-border bg-card p-5">
          <h2 className="text-base font-bold text-foreground">Google 試算表連線</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            設定、主題與投稿都存在你自己的試算表，多台電腦因此能共用。
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <input
              value={scriptInput}
              onChange={(e) => {
                setScriptInput(e.target.value);
                setConnNote("");
              }}
              placeholder="https://script.google.com/macros/s/…/exec"
              className="min-w-0 flex-1 rounded-xl border border-input bg-background px-4 py-2.5 text-sm text-foreground outline-none focus:border-primary"
            />
            <button
              onClick={() => void connectSheet()}
              disabled={connBusy}
              className="rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground disabled:opacity-50"
            >
              連線並測試
            </button>
            {scriptUrl ? (
              <button
                onClick={disconnectSheet}
                className="rounded-xl border border-border px-4 py-2.5 text-sm text-muted-foreground hover:bg-secondary"
              >
                中斷連線
              </button>
            ) : null}
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            {connNote ||
              (scriptUrl
                ? `✅ 這個分頁目前連線：${connections.find((c) => c.url === scriptUrl)?.name ?? "你的試算表"}`
                : "尚未連線：目前設定與資料只存在這台電腦的瀏覽器。")}
          </p>
          {connections.length > 0 ? (
            <div className="mt-4 border-t border-border pt-4">
              <h3 className="text-sm font-bold text-foreground">已儲存的連線</h3>
              <p className="mt-1 text-xs text-muted-foreground">
                可替每份試算表取名字，按「切換」讓這個分頁改管那一份。要同時管兩份，請另開一個分頁各自切換。
              </p>
              <a
                href="/overview"
                target="_blank"
                rel="noreferrer"
                className="mt-2 inline-block rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-foreground hover:bg-secondary"
              >
                開啟總覽頁（同時查看所有連線）
              </a>
              <ul className="mt-3 space-y-2">
                {connections.map((c) => (
                  <li key={c.url} className="flex flex-wrap items-center gap-2">
                    <DraftInput
                      value={c.name}
                      transform={(v) => v.slice(0, 24)}
                      onCommit={(name) => setConnections(renameConnection(c.url, name))}
                      className="w-40 rounded-lg border border-input bg-background px-3 py-1.5 text-sm text-foreground outline-none focus:border-primary"
                    />
                    <span className="text-xs text-muted-foreground">…{c.url.replace(/\/exec$/, "").slice(-6)}</span>
                    {c.url === scriptUrl ? (
                      <span className="rounded-full bg-primary/15 px-3 py-1 text-xs font-bold text-primary">目前</span>
                    ) : (
                      <button
                        onClick={() => switchTo(c.url, true)}
                        className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground"
                      >
                        切換
                      </button>
                    )}
                    {c.url !== scriptUrl ? (
                      <button
                        onClick={() => {
                          if (window.confirm(`要從清單移除「${c.name}」嗎？（試算表本身不會被刪除）`))
                            setConnections(removeConnection(c.url));
                        }}
                        className="rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground hover:bg-secondary"
                      >
                        移除
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </section>

        {scriptUrl && localItems.length > 0 ? (
          <section className="mt-6 rounded-2xl border border-border bg-card p-5">
            <h2 className="text-base font-bold text-foreground">這台電腦有單機時期的投稿資料</h2>
            <p className="mt-1 text-xs text-muted-foreground">
              {localItems.map((i) => `${i.name}（${Object.keys(i.data.counts).length} 個詞彙）`).join("、")}
              。可一鍵合併上傳到試算表（需先用主辦密碼解鎖並完成同步）。
            </p>
            <button
              onClick={() => void uploadLocalData()}
              className="mt-3 rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground"
            >
              上傳本機資料到試算表
            </button>
            {uploadNote ? <p className="mt-2 text-xs text-muted-foreground">{uploadNote}</p> : null}
          </section>
        ) : null}

        <details open={!scriptUrl} className="mt-6 rounded-2xl border border-border bg-card p-5">
          <summary className="cursor-pointer text-base font-bold text-foreground">
            第一次使用？Google 試算表設定教學
          </summary>
          <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm text-muted-foreground">
            <li>建立一份新的 Google 試算表（或打開你的範本副本）。</li>
            <li>
              選單「擴充功能 → Apps Script」，把編輯器裡原本的內容全部刪掉，貼上下面複製的程式並儲存：
              <div className="mt-2">
                <button
                  type="button"
                  onClick={() => void copyScriptCode()}
                  className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground"
                >
                  {codeCopied ? "已複製 ✓" : "一鍵複製 Apps Script 程式"}
                </button>
              </div>
            </li>
            <li>回到試算表重新整理，選單會多出「點亮「心」光」，按「設定主辦密碼」輸入你的密碼（第一次需授權）。</li>
            <li>回到 Apps Script：右上「部署 → 新增部署作業」，類型選「網頁應用程式」，執行身分「我」、誰可以存取「所有人」，按部署並授權。</li>
            <li>複製「網頁應用程式網址」（結尾是 /exec），貼到上方「Google 試算表連線」，按「連線並測試」。</li>
            <li>在下方輸入主辦密碼解鎖，設定就會寫進試算表。</li>
          </ol>
          <p className="mt-3 text-xs text-muted-foreground">
            B、C 電腦與觀眾都不需要登入 Google；只有你設定時需要登入一次。之後若修改了 Apps Script 程式，要「管理部署作業 → 編輯 → 新版本」才會生效。
          </p>
        </details>

        <section className="mt-6 rounded-2xl border border-border bg-card p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-bold text-foreground">主辦密碼與同步狀態</h2>
            <span className="text-xs text-muted-foreground">
              {cloud === "checking"
                ? "檢查雲端中…"
                : cloud === "off"
                  ? "雲端同步：未啟用"
                  : sync === "saving"
                    ? "雲端同步：儲存中…"
                    : sync === "error"
                      ? "雲端同步：儲存失敗，請稍後再試"
                      : sync === "locked"
                        ? "雲端同步：已開啟，但尚未解鎖，修改不會同步"
                        : "雲端同步：已開啟，所有電腦共用同一份設定與資料"}
            </span>
          </div>
          {unlocked ? (
            <div className="mt-3 flex items-center gap-3 text-sm text-foreground">
              <span>🔓 已解鎖</span>
              <button type="button" onClick={lock} className="text-xs text-muted-foreground underline">
                重新鎖定
              </button>
            </div>
          ) : (
            <>
              <p className="mt-2 text-xs text-muted-foreground">
                輸入主辦密碼（設在試算表 Apps Script 的 HOST_PASSWORD）後，才能把設定同步到試算表、刪除主題，以及查看與修改 Ably API Key。
              </p>
              <div className="mt-3 flex gap-2">
                <input
                  type="password"
                  value={keyPassword}
                  onChange={(e) => {
                    setKeyPassword(e.target.value);
                    setKeyPasswordError("");
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void tryUnlock();
                  }}
                  placeholder="主辦密碼"
                  className="flex-1 rounded-xl border border-input bg-background px-4 py-2.5 text-sm text-foreground outline-none focus:border-primary"
                />
                <button
                  onClick={() => void tryUnlock()}
                  className="rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground"
                >
                  解鎖
                </button>
              </div>
              {keyPasswordError ? <p className="mt-2 text-xs text-destructive">{keyPasswordError}</p> : null}
            </>
          )}
        </section>

          </>
        ) : (
          <p className="mt-4 text-xs text-muted-foreground">
            目前是單機模式：設定與資料只存在這台電腦的瀏覽器，其他電腦看不到。
          </p>
        )}

        <fieldset
          disabled={link === "unreachable" || link === "checking"}
          className="mt-8 grid min-w-0 gap-6 border-0 p-0 disabled:opacity-60"
        >
          <div className="rounded-2xl border border-border bg-card p-6">
            <h2 className="text-lg font-bold text-foreground">主題</h2>


            <div className="mt-5 space-y-3">
              {config.topics.map((topic, i) => {
                const currentMax = topicSuggestedLength(topic);
                const currentMode = topicDefaultMode(topic);
                const changeMode = (mode: TopicMode) => {
                  if (mode === currentMode) return;
                  if (
                    !window.confirm(
                      `要把「${topic.name}」的預設樣式改成「${MODE_LABELS[mode]}」嗎？\n大螢幕只能在同一類樣式間切換（文字雲／形狀、或留言板），要換類別只能在這裡改。開啟中的大螢幕重新整理後會改用新的預設。`,
                    )
                  )
                    return;
                  const topics = config.topics.slice();
                  // Move the suggested length along only if it was still the old style's default.
                  const wasDefault =
                    currentMax === (currentMode === "board" ? BOARD_SUGGESTED_LENGTH : DEFAULT_TOPIC_MAX_LENGTH);
                  topics[i] = {
                    ...topic,
                    mode,
                    allowRecipient: mode === "board" ? topic.allowRecipient : false,
                    maxLength: wasDefault
                      ? mode === "board"
                        ? BOARD_SUGGESTED_LENGTH
                        : DEFAULT_TOPIC_MAX_LENGTH
                      : currentMax,
                  };
                  update({ ...config, topics });
                };
                return (
                  <div key={topic.id} className="rounded-xl border border-border/60 p-3">
                    <div className="flex items-end gap-2">
                      <label className="block flex-1 text-sm font-medium text-muted-foreground">
                        主題 {i + 1} 名稱
                        <DraftInput
                          value={topic.name}
                          transform={(v) => v.slice(0, 40)}
                          onCommit={(name) => {
                            const topics = config.topics.slice();
                            topics[i] = { ...topic, name };
                            update({ ...config, topics });
                          }}
                          className="mt-1.5 w-full rounded-xl border border-input bg-background px-4 py-2.5 text-base text-foreground outline-none focus:border-primary"
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          const topics = config.topics.slice();
                          topics[i] = { ...topic, enabled: !isTopicEnabled(topic) };
                          update({ ...config, topics });
                        }}
                        className={
                          "mb-0.5 shrink-0 rounded-xl border px-3 py-2.5 text-sm font-semibold " +
                          (isTopicEnabled(topic)
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border text-muted-foreground hover:bg-secondary")
                        }
                      >
                        {isTopicEnabled(topic) ? "已啟用" : "啟用"}
                      </button>
                      <button
                        type="button"
                        onClick={() => void removeTopic(topic.id)}
                        disabled={config.topics.length <= MIN_TOPICS}
                        title={config.topics.length <= MIN_TOPICS ? "至少要保留一個主題" : "刪除此主題"}
                        className="mb-0.5 shrink-0 rounded-xl border border-border px-3 py-2.5 text-sm text-muted-foreground hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        刪除
                      </button>
                    </div>

                    <label className="mt-2.5 block text-sm font-medium text-muted-foreground">
                      說明文字（選填，顯示在大螢幕主題的右側）
                      <DraftInput
                        value={topic.description ?? ""}
                        transform={(v) => v.slice(0, 80)}
                        placeholder="例如：請寫下一句對自己說的話"
                        onCommit={(description) => {
                          const topics = config.topics.slice();
                          topics[i] = { ...topic, description };
                          update({ ...config, topics });
                        }}
                        className="mt-1.5 w-full rounded-xl border border-input bg-background px-4 py-2.5 text-base text-foreground outline-none focus:border-primary"
                      />
                    </label>

                    <div className="mt-2.5 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                      <span>建議字數</span>
                      <input
                        type="number"
                        min={1}
                        max={200}
                        value={currentMax}
                        onChange={(e) => {
                          const n = Math.max(1, Math.min(200, Math.floor(Number(e.target.value) || 1)));
                          const topics = config.topics.slice();
                          topics[i] = { ...topic, maxLength: n };
                          update({ ...config, topics });
                        }}
                        className="w-20 rounded-lg border border-input bg-background px-2.5 py-1.5 text-foreground outline-none focus:border-primary"
                      />
                      <span>字（最多可輸入 200 字）</span>
                    </div>

                    <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                      <span>大螢幕預設樣式</span>
                      {(["cloud", "shape", "board"] as TopicMode[]).map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => changeMode(m)}
                          className={
                            "rounded-full border px-3 py-1 text-xs font-medium " +
                            (currentMode === m
                              ? "border-primary bg-primary/10 text-primary"
                              : "border-border text-muted-foreground hover:bg-secondary")
                          }
                        >
                          {MODE_LABELS[m]}
                        </button>
                      ))}
                      {isTopicEnabled(topic) ? null : (
                        <span className="text-xs">尚未啟用，不會產生大螢幕連結與 QR Code</span>
                      )}
                    </div>

                    {currentMode === "board" && sp ? (
                      <label className="mt-2 flex items-start gap-2 text-sm text-muted-foreground">
                        <input
                          type="checkbox"
                          checked={topic.allowRecipient === true}
                          onChange={(e) => {
                            const topics = config.topics.slice();
                            // Write the style out explicitly so the sheet never has to guess it.
                            topics[i] = { ...topic, mode: currentMode, allowRecipient: e.target.checked };
                            update({ ...config, topics });
                          }}
                          className="mt-1 h-4 w-4 accent-[var(--color-primary)]"
                        />
                        <span>
                          允許指定收件人（投稿者可選名單上的人，大螢幕不顯示；對方掃大螢幕上的 QR，用 email 查詢）。
                          需要試算表裡有「名單」工作表，且 Apps Script 已更新為最新版並發布新版本（否則勾選會被試算表還原）。
                        </span>
                      </label>
                    ) : null}

                    {currentMode === "board" && sp && topic.allowRecipient === true ? (
                      <div className="mt-2">
                        <button
                          type="button"
                          onClick={() => (detailFor === topic.id ? setDetailFor(null) : void loadDetail(topic.id))}
                          className="rounded-full border border-border px-3 py-1 text-xs font-medium text-muted-foreground hover:bg-secondary"
                        >
                          {detailFor === topic.id ? "收起留言明細" : "查看留言明細（含留言給誰）"}
                        </button>
                        {detailFor === topic.id ? (
                          <div className="mt-2 rounded-xl border border-border/60 bg-background p-3">
                            <div className="flex items-center justify-between text-xs text-muted-foreground">
                              <span>{detailBusy ? "讀取中…" : detailRows ? `共 ${detailRows.length} 則（最新在上）` : ""}</span>
                              <button type="button" onClick={() => void loadDetail(topic.id)} className="underline">
                                重新整理
                              </button>
                            </div>
                            {detailError ? <p className="mt-2 text-xs text-orange-500">{detailError}</p> : null}
                            {detailRows && detailRows.length > 0 ? (
                              <div className="mt-2 max-h-72 overflow-auto">
                                <table className="w-full text-left text-xs">
                                  <thead className="sticky top-0 bg-background text-muted-foreground">
                                    <tr>
                                      <th className="py-1.5 pr-3 font-medium">時間</th>
                                      <th className="py-1.5 pr-3 font-medium">留言</th>
                                      <th className="py-1.5 font-medium">留言給</th>
                                    </tr>
                                  </thead>
                                  <tbody className="align-top text-foreground">
                                    {detailRows.map((r, idx) => (
                                      <tr key={`${r.t}-${idx}`} className="border-t border-border/50">
                                        <td className="whitespace-nowrap py-1.5 pr-3 text-muted-foreground">{formatTime(r.t)}</td>
                                        <td className="whitespace-pre-wrap break-words py-1.5 pr-3">{r.w}</td>
                                        <td className="py-1.5">{r.r || "所有人"}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                );
              })}
              <button
                type="button"
                onClick={addTopic}
                disabled={config.topics.length >= MAX_TOPICS}
                className="w-full rounded-xl border border-dashed border-border px-4 py-2.5 text-sm font-medium text-muted-foreground hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-40"
              >
                {config.topics.length >= MAX_TOPICS ? `最多 ${MAX_TOPICS} 個主題` : "+ 新增主題"}
              </button>
            </div>


            <label className="mt-6 block text-sm font-medium text-muted-foreground">
              敏感詞（以頓號或逗號分隔，留空就不過濾）
              <textarea
                value={extraWords}
                onChange={(e) => setExtraWords(e.target.value)}
                rows={2}
                className="mt-1.5 w-full rounded-xl border border-input bg-background px-4 py-2.5 text-base text-foreground outline-none focus:border-primary"
              />
            </label>
            <button
              onClick={saveBlocklist}
              className="mt-2 rounded-lg border border-border px-4 py-2 text-sm font-medium text-foreground hover:bg-secondary"
            >
              儲存敏感詞
            </button>

            <details className="mt-8 border-t border-border pt-6">
              <summary className="cursor-pointer text-sm font-bold text-foreground">進階設定：Ably API Key（一般不需要）</summary>
              {keyAccess ? (
                <>
                  <p className="mt-1 text-xs text-muted-foreground">
                    伺服器已設定金鑰時請留空。填入後只有這台電腦改用這把金鑰（測試用）。
                  </p>
                  <div className="mt-3 flex gap-2">
                    <input
                      value={apiKey}
                      onChange={(e) => setApiKey(e.target.value)}
                      placeholder="xxxxx.yyyyy:zzzzzzzz"
                      className="flex-1 rounded-xl border border-input bg-background px-4 py-2.5 text-sm text-foreground outline-none focus:border-primary"
                    />
                    <button
                      onClick={saveApiKey}
                      className="rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground"
                    >
                      儲存
                    </button>
                  </div>
                </>
              ) : (
                <p className="mt-1 text-xs text-muted-foreground">
                  🔒 已鎖定，請先在頁面上方輸入主辦密碼解鎖。
                </p>
              )}
              {savedNote ? <p className="mt-2 text-xs text-primary">{savedNote}</p> : null}
            </details>
          </div>

        </fieldset>

        {choice ? (
          <section className="mt-8 rounded-2xl border border-border bg-card p-6">
            <h2 className="text-lg font-bold text-foreground">投稿開關</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {sp
                ? "關閉後，所有主題都不能再投稿（已開著頁面的人也送不出去），大螢幕上的投稿 QR Code 會隱藏。已收到的留言不受影響，隨時可重新開放。"
                : "關閉後，大螢幕不再接收新投稿，投稿 QR Code 會隱藏。已收到的留言不受影響，隨時可重新開放。單機模式無法擋住已經開著頁面的人，他們仍會看到「送出成功」，但內容不會出現在大螢幕。"}
            </p>
            <p
              className={
                "mt-3 text-sm font-bold " + (isSubmissionClosed(config) ? "text-destructive" : "text-primary")
              }
            >
              {config.submissionsClosed
                ? "目前：已結束投稿"
                : isSubmissionClosed(config)
                  ? "目前：已到截止時間，投稿已自動關閉"
                  : config.closeAt
                    ? `目前：開放投稿中，將於 ${formatCloseTime(config.closeAt)} 自動關閉`
                    : "目前：開放投稿中"}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              {isSubmissionClosed(config) ? (
                <button
                  onClick={() => update({ ...config, submissionsClosed: false, closeAt: 0 })}
                  className="rounded-lg bg-primary px-4 py-2 text-sm font-bold text-primary-foreground hover:opacity-90"
                >
                  重新開放投稿
                </button>
              ) : (
                <button
                  onClick={() => {
                    if (window.confirm("確定要結束投稿嗎？所有主題的 QR Code 將不能再投稿。")) {
                      update({ ...config, submissionsClosed: true });
                    }
                  }}
                  className="rounded-lg bg-destructive px-4 py-2 text-sm font-bold text-white hover:opacity-90"
                >
                  結束投稿（關閉全部）
                </button>
              )}
            </div>
            <div className="mt-5 border-t border-border pt-4">
              <label className="block text-sm font-medium text-muted-foreground">
                自動截止時間
                <input
                  type="datetime-local"
                  value={closeInput}
                  onChange={(e) => setCloseInput(e.target.value)}
                  className="mt-1.5 block w-full max-w-xs rounded-xl border border-input bg-background px-4 py-2.5 text-base text-foreground outline-none focus:border-primary"
                />
              </label>
              <div className="mt-2 flex flex-wrap gap-2">
                <button
                  onClick={() => {
                    const ms = new Date(closeInput).getTime();
                    if (!closeInput || !Number.isFinite(ms)) {
                      window.alert("請先選擇截止的日期與時間。");
                      return;
                    }
                    update({ ...config, closeAt: ms, submissionsClosed: false });
                  }}
                  className="rounded-lg border border-border px-4 py-2 text-sm font-medium text-foreground hover:bg-secondary"
                >
                  設定截止時間
                </button>
                {config.closeAt ? (
                  <button
                    onClick={() => {
                      setCloseInput("");
                      update({ ...config, closeAt: 0 });
                    }}
                    className="rounded-lg border border-border px-4 py-2 text-sm font-medium text-muted-foreground hover:bg-secondary"
                  >
                    取消自動截止
                  </button>
                ) : null}
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                {sp
                  ? "時間以這台電腦的時區為準；到時間後，試算表後端會自動拒絕投稿，不需要任何人在場操作。"
                  : "時間以這台電腦的時區為準；請保持大螢幕那台電腦開著，到時間後它會停止接收投稿。"}
              </p>
            </div>
            {sp && inboxEnabled ? (
              <div className="mt-5 border-t border-border pt-4">
                <p className="text-sm font-bold text-foreground">鼓勵我的那道光（查詢頁）</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {config.inboxClosed
                    ? "目前：已關閉，沒有人能再查詢留言。"
                    : "目前：開放查詢中。活動結束後可以關閉，之後沒有人能再用 email 查詢留言。"}
                </p>
                <button
                  onClick={() => {
                    if (config.inboxClosed) update({ ...config, inboxClosed: false });
                    else if (window.confirm("確定要關閉查詢嗎？關閉後沒有人能再查看自己的留言。")) {
                      update({ ...config, inboxClosed: true });
                    }
                  }}
                  className="mt-2 rounded-lg border border-border px-4 py-2 text-sm font-medium text-foreground hover:bg-secondary"
                >
                  {config.inboxClosed ? "重新開放查詢" : "關閉查詢"}
                </button>
              </div>
            ) : null}
          </section>
        ) : null}

        <section className="mt-8 rounded-2xl border border-border bg-card p-6">
          <h2 className="text-lg font-bold text-foreground">{sp ? "投稿與大螢幕入口" : "投稿入口"}</h2>
          {sp ? (
            <>
              <p className="mt-1 text-sm text-muted-foreground">
                A 電腦用本頁管理主題；把下面的網址貼到其他電腦即可使用（網址已帶上試算表連線，不需再設定）。
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                ⚠ 這些網址與 QR 會連到<strong>你的</strong>試算表，只用在你自己的活動。要把這個網站介紹給其他主辦者，請只給他首頁或 /host 網址，讓他連線自己的試算表。
              </p>
            </>
          ) : (
            <p className="mt-1 text-sm text-muted-foreground">
              單機模式：大螢幕請從下方各主題卡片的「開啟大螢幕」在這台電腦開啟。下面的電腦投稿網址可給需要用電腦輸入的人（需與這台電腦同時開著大螢幕）。
            </p>
          )}
          <div className="mt-4 space-y-4">
            {sp ? (
            <LinkRow
              title="投放大螢幕頁（給大螢幕電腦）"
              hint="給大螢幕那台電腦，選要投放哪個主題。"
              url={screensUrl}
            />
            ) : null}
            <LinkRow
              title="電腦投稿頁（給不方便用手機的人）"
              hint={
                enabledCount === 0
                  ? "請先啟用至少一個主題。"
                  : `可切換所有已啟用的主題（目前 ${enabledCount} 個）。`
              }
              url={enabledCount === 0 ? "" : generalUrl}
            />
            {inboxEnabled && inboxUrl ? (
              <LinkRow
                title="鼓勵我的那道光頁（給被留言的人）"
                hint="對方選自己的名字、輸入名單上的 email 才看得到留言。留言板大螢幕上也有這個 QR。活動後可在「投稿開關」關閉查詢。"
                url={inboxUrl}
              />
            ) : null}
          </div>
        </section>

        {!sp && enabledCount >= 2 ? (
          <section className="mt-8 rounded-2xl border border-border bg-card p-6">
            <h2 className="text-lg font-bold text-foreground">輪播大螢幕</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              在同一個大螢幕上依序輪流投放多個主題，可以選擇要輪播哪些、每個主題停留幾秒。請在要投影的這台電腦開啟。
            </p>
            <a
              href={`${origin}/rotate`}
              target="_blank"
              rel="noreferrer"
              className="mt-4 block rounded-xl border border-primary/40 bg-primary/10 px-4 py-3 text-center text-sm font-semibold text-foreground hover:bg-primary/20"
            >
              開啟輪播大螢幕
            </a>
          </section>
        ) : null}

        <section className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {config.topics.filter((t) => isTopicEnabled(t)).map((topic) => {
            const id = topic.id;
            const url = !origin
              ? ""
              : sp
                ? joinUrlCloud(origin, sp, id)
                : joinUrl(origin, config.room, config.topics, id, config.closeAt);
            const screenHref = `${origin}/screen/${id}${sp ? `?s=${encodeURIComponent(sp)}` : ""}`;
            return (
              <div key={id} className="rounded-2xl border border-border bg-card p-5">
                <p className="text-xs tracking-widest text-muted-foreground">
                  主題 {config.topics.findIndex((x) => x.id === id) + 1}
                </p>
                <h3 className="mt-1 text-xl font-bold text-foreground">{topic.name}</h3>
                <p className="mt-1 text-sm text-muted-foreground">
                  {topicDefaultMode(topic) === "board"
                    ? `已累積 ${counts[id] ?? 0} 則留言`
                    : `已累積 ${counts[id] ?? 0} 個不重複詞彙`}
                </p>
                <div className="mt-4 flex justify-center">
                  {url ? <QrPanel url={url} size={150} label="此主題專屬 QR" /> : null}
                </div>
                <a
                  href={screenHref}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-4 block rounded-xl bg-primary px-4 py-2.5 text-center text-sm font-semibold text-primary-foreground"
                >
                  開啟大螢幕
                </a>
              </div>
            );
          })}
        </section>
          </>
        )}
      </div>
      {deleteDialog ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 px-5">
          <div className="w-full max-w-sm rounded-2xl border border-border bg-card p-6 shadow-xl">
            <h3 className="text-lg font-bold text-foreground">刪除「{deleteDialog.name}」？</h3>
            <p className="mt-2 text-sm text-muted-foreground">
              {deleteDialog.existing
                ? "這個主題已有投稿資料。刪除後大螢幕網址會失效，所有投稿資料也會一併刪除，無法復原。"
                : "刪除後大螢幕網址會失效，無法復原。"}
            </p>
            <div className="mt-5 flex flex-col gap-2">
              {deleteDialog.existing ? (
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => void confirmDelete(true)}
                  className="rounded-xl bg-primary px-4 py-2.5 text-sm font-bold text-primary-foreground disabled:opacity-50"
                >
                  先匯出 Excel 再刪除
                </button>
              ) : null}
              <button
                type="button"
                disabled={deleting}
                onClick={() => void confirmDelete(false)}
                className="rounded-xl border border-destructive/60 px-4 py-2.5 text-sm font-bold text-destructive disabled:opacity-50"
              >
                {deleteDialog.existing ? "不匯出，直接刪除" : "刪除"}
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteDialog(null)}
                className="rounded-xl border border-border px-4 py-2.5 text-sm text-muted-foreground hover:bg-secondary"
              >
                取消
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </main>
  );
}

/** Text input that keeps its own draft so注音/拼音 composition on phones isn't
 * interrupted by the parent re-rendering; commits when composition ends. */
function DraftInput({
  value,
  onCommit,
  transform = (v: string) => v,
  ...rest
}: {
  value: string;
  onCommit: (v: string) => void;
  transform?: (v: string) => string;
} & Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">) {
  const [draft, setDraft] = useState(value);
  const composing = useRef(false);
  useEffect(() => {
    if (!composing.current) setDraft(value);
  }, [value]);
  const commit = (raw: string) => {
    const v = transform(raw);
    setDraft(v);
    onCommit(v);
  };
  return (
    <input
      {...rest}
      value={draft}
      onChange={(e) => {
        if (composing.current) setDraft(e.target.value);
        else commit(e.target.value);
      }}
      onCompositionStart={() => {
        composing.current = true;
      }}
      onCompositionEnd={(e) => {
        composing.current = false;
        commit(e.currentTarget.value);
      }}
    />
  );
}

function LinkRow({ title, hint, url }: { title: string; hint: string; url: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div>
      <p className="text-sm font-semibold text-foreground">{title}</p>
      <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>
      {url ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <input
            readOnly
            value={url}
            onFocus={(e) => e.currentTarget.select()}
            className="min-w-0 flex-1 rounded-xl border border-input bg-background px-4 py-2.5 text-sm text-foreground"
          />
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard?.writeText(url);
              setCopied(true);
              window.setTimeout(() => setCopied(false), 2500);
            }}
            className="rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground"
          >
            {copied ? "已複製 ✓" : "複製"}
          </button>
          <a
            href={url}
            target="_blank"
            rel="noreferrer"
            className="rounded-xl border border-border px-5 py-2.5 text-sm font-semibold text-foreground hover:bg-secondary"
          >
            開啟
          </a>
        </div>
      ) : null}
    </div>
  );
}

function toLocalInput(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatCloseTime(ms: number): string {
  return toLocalInput(ms).replace("T", " ");
}
