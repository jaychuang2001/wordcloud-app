import { ClientOnly, createFileRoute } from "@tanstack/react-router";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { useEffect, useMemo, useRef, useState } from "react";

import { PersonDetails, RecipientPicker } from "@/components/RecipientPicker";
import { getAblyClient, resetAblyClient } from "@/lib/ably-client";
import {
  fetchRemoteConfig,
  getScriptUrl,
  submitToCloud,
  tenantId,
  type RosterPerson,
} from "@/lib/cloud";
import {
  channelName,
  DEFAULT_ROOM,
  isBlocked,
  isSubmissionClosed,
  isTopicEnabled,
  loadBlocklist,
  normalizeWord,
  type RoomConfig,
  topicDefaultMode,
  topicsFromSearch,
  topicSuggestedLength,
  ABSOLUTE_MAX_WORD_LENGTH,
} from "@/lib/wordcloud-core";

const COOLDOWN_SECONDS = 10;

export const Route = createFileRoute("/join")({
  head: () => ({
    meta: [
      { title: "送出你的想法｜點亮「心」光" },
      {
        name: "description",
        content: "手機掃碼後選擇主題，輸入詞彙或留言送出，立即出現在現場大螢幕上。",
      },
      { property: "og:title", content: "送出你的想法｜點亮「心」光" },
      { property: "og:description", content: "選擇主題、輸入想法，即時投影到現場大螢幕。" },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: JoinRoute,
});

function JoinRoute() {
  return (
    <ClientOnly fallback={<div className="min-h-screen bg-background" />}>
      <ErrorBoundary>
        <JoinPage />
      </ErrorBoundary>
    </ClientOnly>
  );
}

function JoinPage() {
  const [search, setSearch] = useState<URLSearchParams>(() => new URLSearchParams());
  const [active, setActive] = useState<string>("");
  const [words, setWords] = useState(["", "", ""]);
  const [message, setMessage] = useState("");
  const [sent, setSent] = useState(false);
  const [recipient, setRecipient] = useState<RosterPerson | null>(null);
  // Locks the form from the first tap until the send finishes (no double sends).
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  // Boards that allow addressing a note: pick who it is for first, then write.
  const [step, setStep] = useState<"pick" | "write">("pick");
  const [cooldowns, setCooldowns] = useState<Record<string, number>>({});
  const blocklist = useRef<string[]>([]);
  // Sheet-connected links (?s=…): topics, names and limits come live from the sheet.
  const [cloudMode, setCloudMode] = useState(false);
  const [cloudConfig, setCloudConfig] = useState<RoomConfig | null | undefined>(undefined);
  const [cloudFailed, setCloudFailed] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setSearch(params);
    blocklist.current = loadBlocklist();
    const connected = Boolean(getScriptUrl()) && !params.has("ids");
    setCloudMode(connected);
    if (!connected) {
      const initialTopics = topicsFromSearch(params);
      const t = params.get("topic");
      setActive(t && initialTopics.some((topic) => topic.id === t) ? t : (initialTopics[0]?.id ?? ""));
      return;
    }
    let cancelled = false;
    const load = async () => {
      const res = await fetchRemoteConfig();
      if (cancelled) return;
      if (res.state === "on") {
        setCloudFailed(false);
        setCloudConfig(res.config);
      } else {
        setCloudFailed(true);
        setCloudConfig((prev) => prev ?? null);
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 10000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setCooldowns((prev) => {
        const keys = Object.keys(prev);
        if (keys.every((k) => !prev[k])) return prev;
        const next: Record<string, number> = {};
        for (const k of keys) next[k] = Math.max(0, (prev[k] ?? 0) - 1);
        return next;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const onlyTopic = search.get("topic");
  const room = cloudMode ? (cloudConfig?.room ?? "") : search.get("room") || DEFAULT_ROOM;
  const topics = useMemo(() => {
    if (!cloudMode) return topicsFromSearch(search);
    if (!cloudConfig) return [];
    // A per-topic QR carries ?topic=… and only ever shows that topic.
    return cloudConfig.topics.filter(
      (t) => isTopicEnabled(t) && (!onlyTopic || t.id === onlyTopic),
    );
  }, [cloudMode, cloudConfig, search, onlyTopic]);

  // Keep the selected topic valid as the list refreshes.
  useEffect(() => {
    if (!cloudMode || topics.length === 0) return;
    if (!topics.some((t) => t.id === active)) setActive(topics[0]!.id);
  }, [cloudMode, topics, active]);
  const activeTopic = topics.find((t) => t.id === active) ?? topics[0];
  const suggested = topicSuggestedLength(activeTopic);
  // Cloud links ask the sheet; single-machine links carry their own closing time (?until=…).
  const isClosedNow = () =>
    cloudMode ? isSubmissionClosed(cloudConfig) : isSubmissionClosed({ closeAt: Number(search.get("until")) || 0 });
  const isBoard = topicDefaultMode(activeTopic) === "board";
  const cooling = (cooldowns[active] ?? 0) > 0;
  const canAddress = cloudMode && isBoard && activeTopic?.allowRecipient === true;
  const needPick = canAddress && step === "pick";

  async function submit() {
    if (cooling || submittingRef.current) return;
    if (isClosedNow()) {
      setMessage("投稿已截止，感謝你的參與 🙏");
      return;
    }
    const cleaned = words.slice(0, isBoard ? 1 : 3).map((w) => normalizeWord(w)).filter(Boolean);
    if (cleaned.length === 0) {
      setMessage("請至少輸入一個詞彙");
      return;
    }
    const bad = cleaned.find((w) => isBlocked(w, blocklist.current));
    if (bad) {
      setMessage(`「${bad}」包含不適當用語，請換一個詞`);
      return;
    }
    submittingRef.current = true;
    setSubmitting(true);
    setMessage(""); // the button itself shows 「送出中…」
    try {
      // With cloud storage the server validates and stores the submission first
      // (so every big screen sees the same data); then we publish it live.
      const stored = await submitToCloud(
        room,
        active,
        cleaned,
        canAddress ? recipient?.id : undefined,
      );
      if (stored.kind === "blocked") {
        setMessage(`「${stored.word}」包含不適當用語，請換一個詞`);
        return;
      }
      if (stored.kind === "rejected") {
        setMessage(stored.message);
        return;
      }
      const toPublish = stored.kind === "ok" ? stored.words : cleaned;
      // Connect to the live channel only for this one send, then hang up again,
      // so hundreds of open pages don't each hold a connection.
      try {
        const client = await getAblyClient();
        const channel = client.channels.get(channelName(room, active, cloudMode ? tenantId() : ""));
        await Promise.race([
          channel.publish("word", { words: toPublish, ts: Date.now() }),
          new Promise((_, reject) => window.setTimeout(() => reject(new Error("publish_timeout")), 20000)),
        ]);
        resetAblyClient();
      } catch (err) {
        resetAblyClient();
        // Already saved to the sheet: the big screen picks it up on its next refresh,
        // and retrying would store the same message twice.
        if (stored.kind !== "ok") throw err;
      }
      setWords(["", "", ""]);
      setRecipient(null);
      setStep("pick");
      setMessage("送出成功！大螢幕上見 🎉");
      setSent(true);
      window.setTimeout(() => setSent(false), 1200);
      setCooldowns((prev) => ({ ...prev, [active]: COOLDOWN_SECONDS }));
    } catch {
      resetAblyClient();
      setMessage("送出失敗，請再試一次");
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  if (cloudMode && (cloudConfig === undefined || topics.length === 0)) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-background px-5 py-8 text-center text-sm text-muted-foreground">
        {cloudConfig === undefined
          ? "讀取主題中…"
          : cloudConfig === null
            ? cloudFailed
              ? "暫時連不上，請確認網路（此頁會自動重試）。"
              : "主辦方尚未完成設定，請稍後（此頁會自動更新）。"
            : "目前沒有開放投稿的主題（此頁會自動更新）。"}
      </main>
    );
  }

  if (isClosedNow()) {
    return (
      <main className="flex min-h-screen flex-col items-center justify-center bg-background px-5 py-8 text-center">
        <h1 className="text-2xl font-black text-foreground">投稿已截止</h1>
        <p className="mt-2 text-sm text-muted-foreground">感謝你的參與 🙏</p>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-background px-5 py-8">
      <div className="mx-auto w-full max-w-md">
        <div className="flex items-center justify-end text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <span className="inline-block h-2 w-2 rounded-full bg-primary" />
            可以投稿
          </span>
        </div>

        <h1 className="mt-4 text-2xl font-black text-foreground">送出你的想法</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {isBoard ? "寫下你想說的話。" : "輸入 1～3 個詞彙。"}
        </p>

        {topics.length > 1 ? (
        <div className="mt-5 flex flex-wrap gap-2 rounded-2xl border border-border bg-card p-1.5">
          {topics.map((t) => (
            <button
              key={t.id}
              onClick={() => {
                setActive(t.id);
                setRecipient(null);
                setStep("pick");
                setMessage("");
              }}
              className={
                "min-w-[88px] flex-1 truncate rounded-xl px-2 py-2.5 text-sm font-semibold transition " +
                (active === t.id
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:bg-secondary")
              }
            >
              {t.name}
            </button>
          ))}
        </div>
        ) : null}

        <section className="mt-5 rounded-2xl border border-border bg-card p-5">
          {topics.length > 1 ? null : (
            <p className="text-sm font-semibold text-foreground">{activeTopic?.name ?? ""}</p>
          )}
          {needPick ? (
            <div className="mt-4">
              <p className="text-base font-bold text-foreground">你想把這則留言送給誰？</p>
              <RecipientPicker
                value={recipient}
                onChange={setRecipient}
                label="輸入對方的姓名，從清單選擇（同名的人用分團和組別分辨）"
                selectedLabel="留言給"
              />
              <button
                type="button"
                disabled={!recipient}
                onClick={() => {
                  setStep("write");
                  setMessage("");
                }}
                className="mt-4 w-full rounded-xl bg-primary px-5 py-3.5 text-base font-bold text-primary-foreground disabled:opacity-40"
              >
                確認，下一步
              </button>
              <div className="my-3 flex items-center gap-3 text-xs text-muted-foreground">
                <span className="h-px flex-1 bg-border" />或<span className="h-px flex-1 bg-border" />
              </div>
              <button
                type="button"
                onClick={() => {
                  setRecipient(null);
                  setStep("write");
                  setMessage("");
                }}
                className="w-full rounded-xl border-2 border-primary bg-transparent px-5 py-3.5 text-base font-bold text-primary transition hover:bg-primary/15 active:scale-[0.99]"
              >
                我想鼓勵所有人
              </button>
            </div>
          ) : (
          <>
          {canAddress ? (
            <div className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-primary/40 bg-primary/10 px-4 py-3">
              <div className="min-w-0">
                <p className="mb-1 text-xs text-muted-foreground">留言給</p>
                {recipient ? (
                  <PersonDetails person={recipient} />
                ) : (
                  <p className="text-sm font-semibold text-foreground">所有人</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => setStep("pick")}
                disabled={submitting}
                className="shrink-0 rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground hover:bg-secondary"
              >
                重選
              </button>
            </div>
          ) : null}
          <div className="mt-4 space-y-3">
            {words.slice(0, isBoard ? 1 : 3).map((w, i) => (
              <div key={i}>
                <textarea
                  value={w}
                  maxLength={ABSOLUTE_MAX_WORD_LENGTH}
                  rows={isBoard ? 5 : 2}
                  onChange={(e) => {
                    const next = words.slice();
                    next[i] = e.target.value;
                    setWords(next);
                    setMessage("");
                  }}
                  placeholder={
                    isBoard ? "輸入留言內容" : `詞彙 ${i + 1}${i === 0 ? "（必填）" : "（選填）"}`
                  }
                  className="w-full resize-none rounded-xl border border-input bg-background px-4 py-3 text-base text-foreground outline-none focus:border-primary"
                />
                <p
                  className={
                    "mt-1 text-right text-xs " +
                    (w.length > suggested ? "text-orange-500" : "text-muted-foreground")
                  }
                >
                  {w.length} / 建議 {suggested} 字
                </p>
              </div>
            ))}
          </div>

          <button
            onClick={() => void submit()}
            disabled={cooling || submitting}
            className={
              "mt-5 w-full rounded-xl px-5 py-3.5 text-base font-bold transition " +
              (cooling || submitting
                ? "bg-secondary text-muted-foreground"
                : "bg-primary text-primary-foreground hover:opacity-90 " +
                  (sent ? "scale-[1.02]" : ""))
            }
          >
            {submitting ? "送出中…" : cooling ? `冷卻中 ${cooldowns[active] ?? 0} 秒` : "送出"}
          </button>
          </>
          )}

          {message ? (
            <p
              className={
                "mt-3 text-center text-sm " + (sent ? "text-primary" : "text-muted-foreground")
              }
            >
              {message}
            </p>
          ) : null}
        </section>

        <p className="mt-5 text-center text-xs text-muted-foreground">
          送出後請等候 {COOLDOWN_SECONDS} 秒才能再次送出。
        </p>
      </div>
    </main>
  );
}
