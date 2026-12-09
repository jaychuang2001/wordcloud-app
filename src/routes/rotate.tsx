import { ClientOnly, createFileRoute } from "@tanstack/react-router";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useWordCloudConfig } from "@/hooks/use-wordcloud-config";
import { fetchRemoteSummary, getScriptUrl, scriptParam } from "@/lib/cloud";
import {
  isTopicEnabled,
  topicDefaultMode,
  topicHasData,
  type TopicMode,
} from "@/lib/wordcloud-core";

export const Route = createFileRoute("/rotate")({
  head: () => ({
    meta: [
      { title: "輪播大螢幕｜點亮「心」光" },
      { name: "description", content: "選擇要輪播的主題，依序投放到同一個大螢幕。" },
      { property: "og:title", content: "輪播大螢幕｜點亮「心」光" },
      { property: "og:type", content: "website" },
    ],
  }),
  component: RotateRoute,
});

const MODE_LABELS: Record<TopicMode, string> = { cloud: "文字雲", shape: "形狀", board: "留言板" };
const DEFAULT_SECONDS = 20;

function RotateRoute() {
  return (
    <ClientOnly fallback={<div className="min-h-screen bg-background" />}>
      <ErrorBoundary>
        <RotatePage />
      </ErrorBoundary>
    </ClientOnly>
  );
}

function readParams() {
  const q = new URLSearchParams(window.location.search);
  const topics = q.get("topics");
  const sec = Number(q.get("sec"));
  return {
    selected: topics ? topics.split(",").filter(Boolean) : null,
    sec: Number.isFinite(sec) && sec >= 5 ? Math.min(300, Math.floor(sec)) : DEFAULT_SECONDS,
    skipEmpty: q.get("skip") !== "0",
    go: q.get("go") === "1",
  };
}

function RotatePage() {
  const { config, ready, cloud } = useWordCloudConfig({ pollMs: 60000 });
  const initial = useMemo(() => readParams(), []);

  const [selected, setSelected] = useState<string[] | null>(initial.selected);
  const [sec, setSec] = useState(initial.sec);
  const [secDraft, setSecDraft] = useState<string | null>(null);
  const [skipEmpty, setSkipEmpty] = useState(initial.skipEmpty);
  const [started, setStarted] = useState(initial.go);
  const [paused, setPaused] = useState(false);
  const [sheet, setSheet] = useState("");

  // Two stacked frames: the next topic loads invisibly, then fades in.
  const [slots, setSlots] = useState<(string | null)[]>([null, null]);
  const [active, setActive] = useState<0 | 1>(0);
  const pendingSlot = useRef<0 | 1 | null>(null);
  const pendingTimer = useRef<number | null>(null);

  const [barVisible, setBarVisible] = useState(true);
  const barTimer = useRef<number | null>(null);
  const lastActivity = useRef(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsRef = useRef(false);
  const pausedBeforeSettings = useRef(false);
  const [fullscreen, setFullscreen] = useState(false);

  useEffect(() => {
    const u = getScriptUrl();
    setSheet(u ? scriptParam(u) : "");
  }, []);

  const enabled = useMemo(() => config.topics.filter((t) => isTopicEnabled(t)), [config.topics]);
  const playlist = useMemo(
    () => (selected ? enabled.filter((t) => selected.includes(t.id)) : enabled),
    [enabled, selected],
  );
  const currentId = slots[active];

  const hasData = useCallback(
    async (ids: string[]): Promise<Record<string, boolean>> => {
      const out: Record<string, boolean> = {};
      if (cloud === "on") {
        const counts = await fetchRemoteSummary(config.room, ids);
        for (const id of ids) out[id] = counts ? (counts[id] ?? 0) > 0 : true;
      } else {
        for (const id of ids) out[id] = topicHasData(config.room, id);
      }
      return out;
    },
    [cloud, config.room],
  );

  const showTopic = useCallback(
    (id: string) => {
      const target: 0 | 1 = active === 0 ? 1 : 0;
      pendingSlot.current = target;
      setSlots((prev) => {
        const next = prev.slice();
        next[target] = id;
        return next;
      });
      if (pendingTimer.current) window.clearTimeout(pendingTimer.current);
      // If the frame never reports loading, switch anyway.
      pendingTimer.current = window.setTimeout(() => {
        if (pendingSlot.current === target) {
          pendingSlot.current = null;
          setActive(target);
        }
      }, 8000);
    },
    [active],
  );

  const advance = useCallback(
    async (force: boolean) => {
      if (playlist.length === 0) return;
      const ids = playlist.map((t) => t.id);
      const at = currentId ? ids.indexOf(currentId) : -1;
      const order = [...ids.slice(at + 1), ...ids.slice(0, Math.max(0, at + 1))];
      const candidates = order.filter((id) => id !== currentId);
      if (candidates.length === 0) {
        if (!currentId) showTopic(ids[0]!);
        return;
      }
      let next = candidates[0]!;
      if (skipEmpty && !force) {
        const data = await hasData(candidates);
        const found = candidates.find((id) => data[id]);
        if (!found) return; // nothing else has any entries yet — stay put
        next = found;
      }
      showTopic(next);
    },
    [playlist, currentId, skipEmpty, hasData, showTopic],
  );

  const advanceRef = useRef(advance);
  advanceRef.current = advance;

  // First topic.
  useEffect(() => {
    if (!started || !ready || currentId || playlist.length === 0) return;
    void (async () => {
      const ids = playlist.map((t) => t.id);
      let first = ids[0]!;
      if (skipEmpty) {
        const data = await hasData(ids);
        first = ids.find((id) => data[id]) ?? first;
      }
      pendingSlot.current = 0;
      setSlots([first, null]);
      setActive(0);
    })();
  }, [started, ready, currentId, playlist, skipEmpty, hasData]);

  // If the topic on screen leaves the playlist (disabled / unticked), move on.
  useEffect(() => {
    if (!started || !currentId || paused) return;
    if (playlist.length > 0 && !playlist.some((t) => t.id === currentId)) void advanceRef.current(true);
  }, [started, currentId, playlist, paused]);

  useEffect(() => {
    if (!started || paused || playlist.length < 2) return;
    const timer = window.setInterval(() => {
      // Someone is using the controls: don't switch topics under their hands.
      if (Date.now() - lastActivity.current < 8000) return;
      void advanceRef.current(false);
    }, sec * 1000);
    return () => window.clearInterval(timer);
  }, [started, paused, playlist.length, sec]);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return;
      if (e.data?.type === "wc-activity") poke();
      // A freshly loaded topic frame asks which state the panel should be in.
      if (e.data?.type === "wc-ready" && settingsRef.current) postPanel(true);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onChange = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  function poke() {
    lastActivity.current = Date.now();
    setBarVisible(true);
    if (barTimer.current) window.clearTimeout(barTimer.current);
    barTimer.current = window.setTimeout(() => setBarVisible(false), 3000);
  }

  function toggleSelected(id: string) {
    const base = selected ?? enabled.map((t) => t.id);
    setSelected(base.includes(id) ? base.filter((x) => x !== id) : [...base, id]);
  }

  function start() {
    const params = new URLSearchParams();
    if (sheet) params.set("s", sheet);
    if (selected) params.set("topics", selected.join(","));
    params.set("sec", String(sec));
    if (!skipEmpty) params.set("skip", "0");
    params.set("go", "1");
    window.history.replaceState(null, "", `/rotate?${params.toString()}`);
    setSlots([null, null]);
    setActive(0);
    setPaused(false);
    setStarted(true);
    poke();
  }

  function backToSetup() {
    const params = new URLSearchParams();
    if (sheet) params.set("s", sheet);
    window.history.replaceState(null, "", `/rotate${params.size ? `?${params.toString()}` : ""}`);
    if (document.fullscreenElement) void document.exitFullscreen();
    setStarted(false);
    setSlots([null, null]);
  }

  function postPanel(open: boolean) {
    document.querySelectorAll("iframe").forEach((f) => {
      f.contentWindow?.postMessage({ type: "wc-panel", open }, window.location.origin);
    });
  }

  function toggleSettings() {
    const open = !settingsRef.current;
    settingsRef.current = open;
    setSettingsOpen(open);
    if (open) {
      pausedBeforeSettings.current = paused;
      setPaused(true);
    } else {
      setPaused(pausedBeforeSettings.current);
    }
    postPanel(open);
    poke();
  }

  function toggleFullscreen() {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen().catch(() => undefined);
  }

  const frameSrc = (id: string) =>
    `/screen/${id}?embed=1${sheet ? `&s=${encodeURIComponent(sheet)}` : ""}`;

  if (!ready) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-background text-sm text-muted-foreground">
        讀取主題中…
      </main>
    );
  }

  if (!started) {
    const checked = (id: string) => (selected ? selected.includes(id) : true);
    return (
      <main className="min-h-screen bg-background px-5 py-10">
        <div className="mx-auto max-w-2xl">
          <h1 className="text-3xl font-black text-foreground">輪播大螢幕</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            選擇要輪播的主題，系統會依序投放，每個主題停留一段時間。
          </p>

          {enabled.length === 0 ? (
            <p className="mt-8 rounded-2xl border border-dashed border-border p-6 text-sm text-muted-foreground">
              目前沒有已啟用的主題。請主辦方先在主辦方頁啟用主題。
            </p>
          ) : (
            <>
              <section className="mt-6 rounded-2xl border border-border bg-card p-5">
                <h2 className="text-base font-bold text-foreground">要輪播哪些主題</h2>
                <div className="mt-3 space-y-2">
                  {enabled.map((t) => (
                    <label
                      key={t.id}
                      className="flex cursor-pointer items-center gap-3 rounded-xl border border-border/60 px-4 py-3 text-foreground hover:bg-secondary"
                    >
                      <input
                        type="checkbox"
                        checked={checked(t.id)}
                        onChange={() => toggleSelected(t.id)}
                        className="h-4 w-4 accent-[var(--color-primary)]"
                      />
                      <span className="flex-1 font-semibold">{t.name}</span>
                      <span className="text-xs text-muted-foreground">{MODE_LABELS[topicDefaultMode(t)]}</span>
                    </label>
                  ))}
                </div>
                <div className="mt-3 flex gap-3 text-xs">
                  <button
                    type="button"
                    onClick={() => setSelected(enabled.map((t) => t.id))}
                    className="text-muted-foreground underline"
                  >
                    全選
                  </button>
                  <button type="button" onClick={() => setSelected([])} className="text-muted-foreground underline">
                    全部取消
                  </button>
                </div>
              </section>

              <section className="mt-4 rounded-2xl border border-border bg-card p-5">
                <label className="flex flex-wrap items-center gap-2 text-sm text-foreground">
                  每個主題停留
                  <input
                    type="text"
                    inputMode="numeric"
                    value={secDraft ?? String(sec)}
                    onChange={(e) => {
                      // Let the person type freely (e.g. "1" on the way to "15"); the 5–300 limit is applied when they finish.
                      const text = e.target.value.replace(/\D/g, "").slice(0, 3);
                      setSecDraft(text);
                      const n = Number(text);
                      if (text && n >= 5 && n <= 300) setSec(n);
                    }}
                    onBlur={() => {
                      const n = Number(secDraft ?? sec);
                      setSec(Math.max(5, Math.min(300, Math.floor(n) || DEFAULT_SECONDS)));
                      setSecDraft(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") e.currentTarget.blur();
                    }}
                    className="w-20 rounded-lg border border-input bg-background px-2.5 py-1.5 outline-none focus:border-primary"
                  />
                  秒（5～300）
                </label>
                <label className="mt-4 flex items-center gap-3 text-sm text-foreground">
                  <input
                    type="checkbox"
                    checked={skipEmpty}
                    onChange={(e) => setSkipEmpty(e.target.checked)}
                    className="h-4 w-4 accent-[var(--color-primary)]"
                  />
                  略過還沒有投稿的主題
                </label>
              </section>

              <button
                type="button"
                onClick={start}
                disabled={playlist.length === 0}
                className="mt-6 w-full rounded-xl bg-primary px-5 py-3.5 text-base font-bold text-primary-foreground disabled:opacity-40"
              >
                {playlist.length === 0 ? "請至少選擇一個主題" : `開始輪播（${playlist.length} 個主題）`}
              </button>
              <p className="mt-2 text-center text-xs text-muted-foreground">
                開始後會把設定記在網址裡，下次直接開這個網址就會自動輪播。
              </p>
            </>
          )}
        </div>
      </main>
    );
  }

  const idx = currentId ? playlist.findIndex((t) => t.id === currentId) : -1;
  const currentName = config.topics.find((t) => t.id === currentId)?.name ?? "";
  const btn =
    "rounded-lg border border-white/20 bg-white/10 px-3 py-1.5 text-sm font-medium text-white hover:bg-white/20";

  return (
    <main className="relative h-screen w-screen overflow-hidden bg-black">
      {[0, 1].map((i) =>
        slots[i] ? (
          <iframe
            key={i}
            title={`topic-${slots[i]}`}
            src={frameSrc(slots[i]!)}
            onLoad={() => {
              if (pendingSlot.current === i) {
                pendingSlot.current = null;
                if (pendingTimer.current) window.clearTimeout(pendingTimer.current);
                // Give the canvas a moment to draw before fading in.
                window.setTimeout(() => setActive(i as 0 | 1), 900);
              }
            }}
            className={
              "absolute inset-0 h-full w-full border-0 transition-opacity duration-700 " +
              (active === i ? "z-10 opacity-100" : "z-0 opacity-0")
            }
          />
        ) : null,
      )}

      {playlist.length === 0 ? (
        <div className="absolute inset-0 z-20 flex items-center justify-center text-center text-muted-foreground">
          目前沒有可輪播的主題（已啟用且被選中的主題為 0 個）。
        </div>
      ) : null}

      <div
        className={
          "absolute bottom-5 left-1/2 z-40 flex -translate-x-1/2 flex-wrap items-center justify-center gap-2 rounded-2xl border border-white/15 bg-black/70 px-3 py-2 backdrop-blur transition-opacity duration-300 " +
          (barVisible || paused || settingsOpen ? "opacity-100" : "pointer-events-none opacity-0")
        }
        onMouseMove={poke}
      >
        <span className="px-2 text-sm text-white/80">
          {currentName}
          {idx >= 0 ? `（${idx + 1} / ${playlist.length}）` : ""}
        </span>
        <button
          className={btn + (settingsOpen ? " !bg-white !text-black" : "")}
          onClick={toggleSettings}
        >
          {settingsOpen ? "完成設定" : "畫面設定"}
        </button>
        <button className={btn} onClick={() => setPaused((v) => !v)} disabled={settingsOpen}>
          {paused ? "繼續輪播" : "暫停輪播"}
        </button>
        <button className={btn} onClick={() => void advance(true)}>
          下一個
        </button>
        <button className={btn} onClick={backToSetup}>
          選擇主題
        </button>
        <button className={btn} onClick={toggleFullscreen}>
          {fullscreen ? "離開全螢幕" : "進入全螢幕"}
        </button>
      </div>
    </main>
  );
}
