import { ClientOnly, createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";

import { ErrorBoundary } from "@/components/ErrorBoundary";
import { getAblyClient, resetAblyClient } from "@/lib/ably-client";
import {
  fetchOverview,
  getPasswordFor,
  listConnections,
  scriptParam,
  setSwitches,
  tenantIdOf,
  unlockUrl,
  type OverviewInfo,
  type SavedConnection,
} from "@/lib/cloud";
import {
  controlChannelName,
  isSubmissionClosed,
  isTopicEnabled,
  topicDefaultMode,
  type RoomConfig,
  type TopicMode,
} from "@/lib/wordcloud-core";

export const Route = createFileRoute("/overview")({
  head: () => ({
    meta: [
      { title: "總覽｜點亮「心」光" },
      { name: "description", content: "同時查看所有已儲存的試算表連線，並一鍵結束或重新開放投稿。" },
      { property: "og:title", content: "總覽｜點亮「心」光" },
      { property: "og:type", content: "website" },
    ],
  }),
  component: OverviewRoute,
});

function OverviewRoute() {
  return (
    <ClientOnly fallback={<div className="min-h-screen bg-background" />}>
      <ErrorBoundary>
        <OverviewPage />
      </ErrorBoundary>
    </ClientOnly>
  );
}

const MODE_LABELS: Record<TopicMode, string> = { cloud: "文字雲", shape: "形狀", board: "留言板" };

function formatTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function statusOf(config: RoomConfig | null): { text: string; closed: boolean } {
  if (!config) return { text: "尚未設定", closed: false };
  if (config.submissionsClosed) return { text: "已結束投稿", closed: true };
  if (isSubmissionClosed(config)) return { text: "已到截止時間，投稿已關閉", closed: true };
  if (config.closeAt) return { text: `開放投稿中（${formatTime(config.closeAt)} 自動關閉）`, closed: false };
  return { text: "開放投稿中", closed: false };
}

/** Tell open big screens of that sheet to re-read the settings right away (best effort). */
async function notifyScreens(url: string) {
  try {
    const client = await getAblyClient();
    await client.channels.get(controlChannelName(tenantIdOf(url))).publish("config", { ts: Date.now() });
  } catch {
    resetAblyClient();
  }
}

function OverviewPage() {
  const [conns, setConns] = useState<SavedConnection[]>([]);
  // undefined = still loading, null = the sheet did not answer
  const [info, setInfo] = useState<Record<string, OverviewInfo | null | undefined>>({});
  const [unlocked, setUnlocked] = useState<Record<string, boolean>>({});
  const [pwInput, setPwInput] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [globalNote, setGlobalNote] = useState("");
  const connsRef = useRef<SavedConnection[]>([]);

  const load = useCallback(async () => {
    const list = connsRef.current;
    await Promise.all(
      list.map(async (c) => {
        const res = await fetchOverview(c.url);
        setInfo((prev) => ({ ...prev, [c.url]: res }));
      }),
    );
  }, []);

  useEffect(() => {
    const list = listConnections();
    connsRef.current = list;
    setConns(list);
    setUnlocked(Object.fromEntries(list.map((c) => [c.url, Boolean(getPasswordFor(c.url))])));
    void load();
    const timer = window.setInterval(() => void load(), 30000);
    return () => window.clearInterval(timer);
  }, [load]);

  function note(url: string, text: string) {
    setNotes((prev) => ({ ...prev, [url]: text }));
  }

  async function unlock(c: SavedConnection) {
    const pw = (pwInput[c.url] ?? "").trim();
    if (!pw) {
      note(c.url, "請輸入主辦密碼");
      return;
    }
    note(c.url, "驗證中…");
    const res = await unlockUrl(c.url, pw);
    if (res === "ok") {
      setUnlocked((prev) => ({ ...prev, [c.url]: true }));
      setPwInput((prev) => ({ ...prev, [c.url]: "" }));
      note(c.url, "");
    } else if (res === "bad_password") note(c.url, "密碼錯誤");
    else if (res === "password_not_set") note(c.url, "這份試算表還沒設定主辦密碼");
    else note(c.url, "連不上試算表，請稍後再試");
  }

  async function apply(
    c: SavedConnection,
    patch: Parameters<typeof setSwitches>[1],
  ): Promise<"ok" | "locked" | "error"> {
    const res = await setSwitches(c.url, patch);
    if (res === "ok") {
      void notifyScreens(c.url);
      const fresh = await fetchOverview(c.url);
      setInfo((prev) => ({ ...prev, [c.url]: fresh }));
      note(c.url, "");
    } else if (res === "locked") {
      setUnlocked((prev) => ({ ...prev, [c.url]: false }));
      note(c.url, "請先輸入主辦密碼解鎖");
    } else {
      note(c.url, "更新失敗，請稍後再試");
    }
    return res;
  }

  async function closeOne(c: SavedConnection) {
    if (!window.confirm(`確定要結束「${c.name}」的投稿嗎？`)) return;
    setBusy(true);
    await apply(c, { submissionsClosed: true });
    setBusy(false);
  }

  async function reopenOne(c: SavedConnection) {
    setBusy(true);
    await apply(c, { submissionsClosed: false, closeAt: 0 });
    setBusy(false);
  }

  async function toggleInbox(c: SavedConnection, closed: boolean) {
    if (closed && !window.confirm(`確定要關閉「${c.name}」的查詢頁嗎？關閉後沒有人能再查看自己的留言。`)) return;
    setBusy(true);
    await apply(c, { inboxClosed: closed });
    setBusy(false);
  }

  async function all(closed: boolean) {
    const targets = conns.filter((c) => unlocked[c.url] && info[c.url]?.config);
    const skipped = conns.length - targets.length;
    if (targets.length === 0) {
      setGlobalNote("沒有可操作的連線：請先在各連線輸入主辦密碼解鎖。");
      return;
    }
    const msg = closed
      ? `確定要結束以下 ${targets.length} 份的投稿嗎？\n${targets.map((c) => `・${c.name}`).join("\n")}`
      : `確定要重新開放以下 ${targets.length} 份的投稿嗎？\n${targets.map((c) => `・${c.name}`).join("\n")}`;
    if (!window.confirm(msg)) return;
    setBusy(true);
    setGlobalNote("處理中…");
    let ok = 0;
    for (const c of targets) {
      const res = await apply(c, closed ? { submissionsClosed: true } : { submissionsClosed: false, closeAt: 0 });
      if (res === "ok") ok++;
    }
    setBusy(false);
    setGlobalNote(
      `已${closed ? "結束" : "重新開放"} ${ok} 份投稿` +
        (ok < targets.length ? `，${targets.length - ok} 份失敗` : "") +
        (skipped > 0 ? `；${skipped} 份尚未解鎖或沒有設定，已略過` : "") +
        "。",
    );
  }

  return (
    <main className="min-h-screen bg-background px-5 py-10">
      <div className="mx-auto max-w-4xl">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-3xl font-black text-foreground">總覽</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              同時查看所有已儲存的試算表連線，並可一鍵結束或重新開放投稿。每 30 秒自動更新。
            </p>
          </div>
          <Link
            to="/host"
            className="rounded-xl border border-border px-4 py-2 text-sm font-medium text-foreground hover:bg-secondary"
          >
            回主辦方控制台
          </Link>
        </header>

        {conns.length === 0 ? (
          <p className="mt-8 rounded-2xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
            還沒有已儲存的連線。請先到主辦方控制台連線你的試算表，連線過的會自動出現在這裡。
          </p>
        ) : (
          <>
            <div className="mt-6 flex flex-wrap items-center gap-2">
              <button
                onClick={() => void load()}
                className="rounded-xl border border-border px-4 py-2 text-sm font-medium text-foreground hover:bg-secondary"
              >
                重新整理
              </button>
              <button
                onClick={() => void all(true)}
                disabled={busy}
                className="rounded-xl bg-destructive px-4 py-2 text-sm font-bold text-white hover:opacity-90 disabled:opacity-50"
              >
                全部結束投稿
              </button>
              <button
                onClick={() => void all(false)}
                disabled={busy}
                className="rounded-xl bg-primary px-4 py-2 text-sm font-bold text-primary-foreground hover:opacity-90 disabled:opacity-50"
              >
                全部重新開放投稿
              </button>
            </div>
            {globalNote ? <p className="mt-2 text-sm text-muted-foreground">{globalNote}</p> : null}
          </>
        )}

        <div className="mt-6 space-y-5">
          {conns.map((c) => {
            const data = info[c.url];
            const config = data?.config ?? null;
            const st = statusOf(config);
            const param = encodeURIComponent(scriptParam(c.url));
            const hasInbox = Boolean(config?.topics.some((t) => isTopicEnabled(t) && t.allowRecipient));
            return (
              <section key={c.url} className="rounded-2xl border border-border bg-card p-6">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-lg font-bold text-foreground">{c.name}</h2>
                    <p className="text-xs text-muted-foreground">…{c.url.replace(/\/exec$/, "").slice(-6)}</p>
                  </div>
                  {data === undefined ? (
                    <span className="text-sm text-muted-foreground">讀取中…</span>
                  ) : data === null ? (
                    <span className="text-sm font-bold text-orange-500">連不上這份試算表</span>
                  ) : (
                    <span className={"text-sm font-bold " + (st.closed ? "text-destructive" : "text-primary")}>
                      {st.text}
                    </span>
                  )}
                </div>

                {config ? (
                  <ul className="mt-4 divide-y divide-border text-sm">
                    {config.topics.map((t) => {
                      const mode = topicDefaultMode(t);
                      return (
                        <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                          <span className="font-medium text-foreground">
                            {t.name}
                            <span className="ml-2 text-xs text-muted-foreground">{MODE_LABELS[mode]}</span>
                            {isTopicEnabled(t) ? null : (
                              <span className="ml-2 text-xs text-muted-foreground">（未啟用）</span>
                            )}
                          </span>
                          <span className="text-muted-foreground">
                            {mode === "board"
                              ? `${data?.counts[t.id] ?? 0} 則留言`
                              : `${data?.counts[t.id] ?? 0} 個詞彙`}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                ) : null}

                {config ? (
                  <div className="mt-4">
                    {unlocked[c.url] ? (
                      <div className="flex flex-wrap items-center gap-2">
                        {st.closed ? (
                          <button
                            onClick={() => void reopenOne(c)}
                            disabled={busy}
                            className="rounded-lg bg-primary px-4 py-2 text-sm font-bold text-primary-foreground disabled:opacity-50"
                          >
                            重新開放投稿
                          </button>
                        ) : (
                          <button
                            onClick={() => void closeOne(c)}
                            disabled={busy}
                            className="rounded-lg bg-destructive px-4 py-2 text-sm font-bold text-white disabled:opacity-50"
                          >
                            結束投稿
                          </button>
                        )}
                        {hasInbox ? (
                          <button
                            onClick={() => void toggleInbox(c, config.inboxClosed !== true)}
                            disabled={busy}
                            className="rounded-lg border border-border px-4 py-2 text-sm font-medium text-foreground hover:bg-secondary disabled:opacity-50"
                          >
                            {config.inboxClosed ? "重新開放查詢" : "關閉查詢"}
                          </button>
                        ) : null}
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="password"
                          value={pwInput[c.url] ?? ""}
                          onChange={(e) => setPwInput((prev) => ({ ...prev, [c.url]: e.target.value }))}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") void unlock(c);
                          }}
                          placeholder="主辦密碼（解鎖後才能操作）"
                          className="w-64 rounded-xl border border-input bg-background px-4 py-2 text-sm text-foreground outline-none focus:border-primary"
                        />
                        <button
                          onClick={() => void unlock(c)}
                          className="rounded-lg border border-border px-4 py-2 text-sm font-medium text-foreground hover:bg-secondary"
                        >
                          解鎖
                        </button>
                      </div>
                    )}
                    {notes[c.url] ? <p className="mt-2 text-xs text-orange-500">{notes[c.url]}</p> : null}
                  </div>
                ) : null}

                <div className="mt-4 flex flex-wrap gap-2 border-t border-border pt-4">
                  <a
                    href={`/host?s=${param}`}
                    target="_blank"
                    rel="noreferrer"
                    className="rounded-lg border border-border px-4 py-2 text-sm font-medium text-foreground hover:bg-secondary"
                  >
                    開啟這份的控制台
                  </a>
                  <a
                    href={`/screens?s=${param}`}
                    target="_blank"
                    rel="noreferrer"
                    className="rounded-lg border border-border px-4 py-2 text-sm font-medium text-foreground hover:bg-secondary"
                  >
                    開啟投放大螢幕頁
                  </a>
                </div>
              </section>
            );
          })}
        </div>
      </div>
    </main>
  );
}
