import { ClientOnly, createFileRoute } from "@tanstack/react-router";
import {
  Download,
  Eye,
  EyeOff,
  Heart,
  ImagePlus,
  Maximize,
  Minimize,
  RotateCcw,
  StickyNote,
  Trash2,
  Type,
  Upload,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ErrorBoundary } from "@/components/ErrorBoundary";
import { QrPanel } from "@/components/QrPanel";
import { Button } from "@/components/ui/button";
import { useWordCloudConfig } from "@/hooks/use-wordcloud-config";
import { useAbly } from "@/lib/ably-client";
import {
  fetchExportData,
  fetchRemoteData,
  getScriptUrl,
  replaceRemoteData,
  scriptParam,
  tenantId,
} from "@/lib/cloud";
import {
  blocklistFor,
  channelName,
  controlChannelName,
  EMPTY_DATA,
  isBlocked,
  isSubmissionClosed,
  isTopicEnabled,
  loadConfig,
  joinUrl,
  joinUrlCloud,
  loadTopicData,
  mergeWords,
  normalizeWord,
  allowedModes,
  topicDefaultMode,
  type TopicMode,
  paletteById,
  PALETTES,
  saveTopicData,
  type TopicData,
} from "@/lib/wordcloud-core";
import { downloadXlsx, mergeFile } from "@/lib/xlsx-io";
import { renderWordCloud, renderMaskPreview, type MaskSource } from "@/lib/wordcloud-render";
import { renderHeartCloud } from "@/lib/heartcloud-render";
import { MessageBoard } from "@/components/MessageBoard";

export const Route = createFileRoute("/screen/$topicId")({
  head: () => ({
    meta: [
      { title: "大螢幕｜點亮「心」光" },
      {
        name: "description",
        content: "單一主題的全螢幕即時畫面：文字雲、形狀、留言板，現場掃碼 QR Code 即可投稿。",
      },
      { property: "og:title", content: "大螢幕｜點亮「心」光" },
      { property: "og:description", content: "現場投影的即時互動畫面。" },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: ScreenRoute,
  errorComponent: () => <Centered text="畫面載入失敗，請重新整理。" />,
  notFoundComponent: () => <Centered text="找不到這個主題，請確認網址中的主題編號是否正確。" />,
});

function Centered({ text }: { text: string }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-8 text-center text-muted-foreground">
      {text}
    </div>
  );
}

function ScreenRoute() {
  return (
    <ClientOnly fallback={<div className="min-h-screen bg-background" />}>
      <ErrorBoundary>
        <ScreenPage />
      </ErrorBoundary>
    </ClientOnly>
  );
}

/** Saved shape mask, kept per connected sheet so two sheets' topics with the same number don't share one. */
function maskKey(topicId: string): string {
  const t = tenantId();
  return t ? `wc:mask:${t}:${topicId}` : `wc:mask:${topicId}`;
}

function ScreenPage() {
  const { topicId: raw } = Route.useParams();
  const topicId = raw;
  // Changes arrive instantly via an Ably signal from the host; this slow poll is only a safety net.
  const {
    config,
    ready,
    cloud,
    link,
    refresh: refreshConfig,
  } = useWordCloudConfig({ pollMs: 60000 });
  const { client, status, error } = useAbly();

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fadeRef = useRef<HTMLCanvasElement | null>(null);
  const drawSigRef = useRef("");
  const drawIdRef = useRef(0);
  const fadeTimerRef = useRef<number>(0);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const titleRef = useRef<HTMLDivElement | null>(null);
  const qrRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const maskRef = useRef<HTMLInputElement | null>(null);
  const dataRef = useRef<TopicData>(EMPTY_DATA);
  const pendingRef = useRef<{ words: string[]; ts: number }[]>([]);
  const idleTimerRef = useRef<number | null>(null);

  const [data, setData] = useState<TopicData>(EMPTY_DATA);
  // Colour, tilt and mask are remembered in this browser so they survive the
  // page being reloaded (e.g. when the rotation page switches between topics).
  const [mask, setMask] = useState<MaskSource>(() => {
    try {
      const d = window.localStorage.getItem(maskKey(topicId));
      return d ? { dataUrl: d } : null;
    } catch {
      return null;
    }
  });
  const [paletteId, setPaletteId] = useState(() => {
    try {
      return window.localStorage.getItem("wc:palette") || "grey-wall";
    } catch {
      return "grey-wall";
    }
  });
  const [rotate, setRotate] = useState(() => {
    try {
      return window.localStorage.getItem("wc:rotate") !== "0";
    } catch {
      return true;
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem("wc:palette", paletteId);
      window.localStorage.setItem("wc:rotate", rotate ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, [paletteId, rotate]);
  useEffect(() => {
    try {
      if (mask) window.localStorage.setItem(maskKey(topicId), mask.dataUrl);
      else window.localStorage.removeItem(maskKey(topicId));
    } catch {
      /* mask too large to remember — still works for this session */
    }
  }, [mask, topicId]);
  // Style currently shown. Starts from the host's default for this topic, and
  // once switched here it is remembered per room/topic in this browser.
  const [viewMode, setViewMode] = useState<TopicMode | null>(null);
  const [showMaskPreview, setShowMaskPreview] = useState(false);
  // Opened inside the rotation page: tell it when someone is using the controls.
  const [embedded] = useState(() => new URLSearchParams(window.location.search).get("embed") === "1");
  // In the rotation page the settings panel is opened by its 「畫面設定」 button.
  const [panel, setPanel] = useState(() => new URLSearchParams(window.location.search).get("embed") !== "1");
  useEffect(() => {
    if (!embedded) return;
    const onMessage = (e: MessageEvent) => {
      if (e.origin === window.location.origin && e.data?.type === "wc-panel") setPanel(Boolean(e.data.open));
    };
    window.addEventListener("message", onMessage);
    window.parent.postMessage({ type: "wc-ready" }, window.location.origin);
    return () => window.removeEventListener("message", onMessage);
  }, [embedded]);
  useEffect(() => {
    if (!embedded) return;
    let last = 0;
    const ping = () => {
      const now = Date.now();
      if (now - last < 500) return;
      last = now;
      window.parent.postMessage({ type: "wc-activity" }, window.location.origin);
    };
    window.addEventListener("pointermove", ping);
    window.addEventListener("pointerdown", ping);
    return () => {
      window.removeEventListener("pointermove", ping);
      window.removeEventListener("pointerdown", ping);
    };
  }, [embedded]);
  const [controlsVisibleRaw, setControlsVisible] = useState(true);
  const controlsVisible = embedded ? true : controlsVisibleRaw;
  const [fullscreen, setFullscreen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  // Closing submissions: cloud screens read it from the shared config; single-machine
  // screens read the host's saved settings from this browser. `nowTick` re-checks the clock.
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [localCfg, setLocalCfg] = useState(() => loadConfig());
  useEffect(() => {
    const t = window.setInterval(() => {
      setNowTick(Date.now());
      if (cloud === "off") setLocalCfg(loadConfig());
    }, 5000);
    return () => window.clearInterval(t);
  }, [cloud]);
  const closeCfg = cloud === "off" ? localCfg : config;
  const submissionsClosed = isSubmissionClosed(closeCfg, nowTick);
  const closedRef = useRef(false);
  closedRef.current = submissionsClosed;
  const [origin, setOrigin] = useState("");
  const [sheetParam, setSheetParam] = useState("");

  const palette = paletteById(paletteId);
  const topic = config.topics.find((t) => t.id === topicId);
  const topicName = topic?.name ?? `主題 ${topicId}`;
  const viewKey = `wc:view:${tenantId()}:${config.room}:${topicId}`;
  // The host decides the family of styles; the screen may only switch within it.
  const allowed = allowedModes(topic);
  const mode: TopicMode = viewMode && allowed.includes(viewMode) ? viewMode : topicDefaultMode(topic);
  const isBoardTopic = mode === "board";
  const cloudMode: "text" | "heart" | "board" =
    mode === "board" ? "board" : mode === "shape" ? "heart" : "text";
  const topicActive = isTopicEnabled(topic);

  useEffect(() => {
    setOrigin(window.location.origin);
    const u = getScriptUrl();
    setSheetParam(u ? scriptParam(u) : "");
  }, []);

  const joinLink = useMemo(
    () =>
      !origin
        ? ""
        : sheetParam
          ? joinUrlCloud(origin, sheetParam, topicId)
          : joinUrl(origin, config.room, config.topics, topicId, closeCfg.closeAt),
    [origin, sheetParam, config.room, config.topics, topicId, closeCfg.closeAt],
  );

  // Message boards that let people address a note get a second QR code, for
  // recipients to look their messages up. Only possible with a connected sheet.
  const inboxLink =
    origin && sheetParam && topic?.allowRecipient && cloudMode === "board" && config.inboxClosed !== true
      ? `${origin}/inbox?s=${encodeURIComponent(sheetParam)}`
      : "";

  async function exportExcel() {
    let toExport = data;
    if (cloud === "on" && topic?.allowRecipient) {
      // The sheet knows who each note was for; the host's password unlocks that column.
      const full = await fetchExportData(topicId);
      if (full) toExport = full;
    }
    await downloadXlsx(topicName, toExport);
  }

  const showControls = useCallback(() => {
    if (document.fullscreenElement) return;
    setControlsVisible(true);
    if (idleTimerRef.current !== null) window.clearTimeout(idleTimerRef.current);
    idleTimerRef.current = window.setTimeout(() => setControlsVisible(false), 7000);
  }, []);

  useEffect(() => {
    showControls();
    const onFullscreenChange = () => {
      const active = Boolean(document.fullscreenElement);
      setFullscreen(active);
      if (active) {
        setPanel(false);
        setControlsVisible(false);
      } else showControls();
    };
    window.addEventListener("pointermove", showControls);
    window.addEventListener("keydown", showControls);
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => {
      if (idleTimerRef.current !== null) window.clearTimeout(idleTimerRef.current);
      window.removeEventListener("pointermove", showControls);
      window.removeEventListener("keydown", showControls);
      document.removeEventListener("fullscreenchange", onFullscreenChange);
    };
  }, [showControls]);

  // Restore the style this screen was last switched to (if any).
  useEffect(() => {
    if (!ready) return;
    try {
      const saved = window.localStorage.getItem(viewKey);
      setViewMode(saved === "cloud" || saved === "shape" || saved === "board" ? saved : null);
    } catch {
      setViewMode(null);
    }
  }, [ready, viewKey]);

  function switchMode() {
    const order = allowed;
    if (order.length < 2) return;
    const labels: Record<TopicMode, string> = { cloud: "文字雲", shape: "形狀", board: "留言板" };
    const next = order[(order.indexOf(mode) + 1) % order.length]!;
    if (!window.confirm(`要切換成「${labels[next]}」樣式嗎？`)) return;
    setViewMode(next);
    try {
      window.localStorage.setItem(viewKey, next);
    } catch {
      /* ignore */
    }
  }

  // Load data whenever the room/topic changes. With cloud storage the shared
  // copy is the source of truth and is re-read every few seconds (so several
  // screens agree); otherwise the browser's own copy is used.
  useEffect(() => {
    if (!ready || cloud === "checking") return;
    if (cloud === "off") {
      const loaded = loadTopicData(config.room, topicId);
      dataRef.current = loaded;
      setData(loaded);
      return;
    }
    let cancelled = false;
    const pull = async () => {
      const remote = await fetchRemoteData(config.room, topicId);
      if (cancelled || !remote) return;
      dataRef.current = remote;
      setData(remote);
    };
    void pull();
    // New submissions arrive live through Ably; this slower re-read just re-syncs the full list.
    const timer = window.setInterval(() => void pull(), 30000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [config.room, topicId, ready, cloud]);

  // Host announces config changes on a control channel so screens update at once.
  useEffect(() => {
    if (!client) return;
    const ctl = client.channels.get(controlChannelName(tenantId()));
    const onCtl = () => refreshConfig();
    void ctl.subscribe("config", onCtl);
    return () => {
      ctl.unsubscribe("config", onCtl);
    };
  }, [client, refreshConfig]);

  // Subscribe to the topic channel; buffer bursts and flush every 400ms.
  useEffect(() => {
    if (!client || !ready || !topicActive) return;
    const channel = client.channels.get(channelName(config.room, topicId, tenantId()));
    const onMessage = (msg: { data?: unknown }) => {
      const payload = msg.data as { words?: unknown; ts?: unknown } | undefined;
      const words = Array.isArray(payload?.words)
        ? (payload!.words as unknown[])
            .map((w) => normalizeWord(String(w)))
            .filter((w) => w.length > 0)
            .filter((w) => !config.filterEnabled || !isBlocked(w, blocklistFor(config)))
        : [];
      if (words.length === 0) return;
      if (closedRef.current) return; // submissions closed: single-machine screens just ignore late arrivals
      pendingRef.current.push({ words, ts: Number(payload?.ts) || Date.now() });
    };
    void channel.subscribe("word", onMessage);

    const timer = window.setInterval(() => {
      const batch = pendingRef.current;
      if (batch.length === 0) return;
      pendingRef.current = [];
      let next = dataRef.current;
      for (const item of batch) next = mergeWords(next, item.words, item.ts);
      dataRef.current = next;
      // With cloud storage the server already saved this submission.
      if (cloud !== "on") saveTopicData(config.room, topicId, next);
      setData(next);
    }, 400);

    return () => {
      window.clearInterval(timer);
      channel.unsubscribe("word", onMessage);
    };
  }, [client, config.room, config.filterEnabled, config.extraBlocklist, topicId, ready, topicActive, cloud]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    if (cloudMode === "board") {
      // Message board is a plain DOM overlay, not a canvas drawing — just
      // make sure nothing stale is left painted underneath it.
      drawSigRef.current = "";
      drawIdRef.current++;
      const ctx = canvas.getContext("2d");
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
      const fade = fadeRef.current;
      if (fade) fade.style.opacity = "0";
      return;
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(320, Math.floor(wrap.clientWidth * dpr));
    const height = Math.max(240, Math.floor(wrap.clientHeight * dpr));
    const counts = dataRef.current.counts;

    // Nothing visible changed (e.g. the periodic re-sync returned the same
    // data): leave the picture alone instead of redrawing it.
    const sig = JSON.stringify([
      counts,
      palette,
      mask ? `${mask.dataUrl.length}:${mask.dataUrl.slice(0, 48)}` : "",
      rotate,
      cloudMode,
      showMaskPreview,
      width,
      height,
    ]);
    if (sig === drawSigRef.current) return;
    drawSigRef.current = sig;
    const myDraw = ++drawIdRef.current;

    // Keep words/shapes from landing under the title or the QR code: measure
    // their real on-screen boxes and convert to canvas-pixel exclusion zones.
    const wrapRect = wrap.getBoundingClientRect();
    const cssPad = 16;
    const excludeRects = [titleRef.current, qrRef.current]
      .filter((el): el is HTMLDivElement => el !== null)
      .map((el) => {
        const r = el.getBoundingClientRect();
        return {
          x: (r.left - wrapRect.left - cssPad) * dpr,
          y: (r.top - wrapRect.top - cssPad) * dpr,
          width: (r.width + cssPad * 2) * dpr,
          height: (r.height + cssPad * 2) * dpr,
        };
      });

    // Paint the new picture on an off-screen canvas, then fade it in over the
    // old one — the visible canvas is never cleared, so nothing flashes.
    const off = document.createElement("canvas");
    off.width = width;
    off.height = height;
    const job = showMaskPreview
      ? renderMaskPreview({ canvas: off, mask, excludeRects })
      : cloudMode === "heart"
        ? renderHeartCloud({ canvas: off, counts, palette, mask, excludeRects })
        : renderWordCloud({ canvas: off, counts, palette, mask, rotate, excludeRects });
    void job.then(() => {
      if (myDraw !== drawIdRef.current) return;
      const fade = fadeRef.current;
      if (!fade) return;
      fade.style.transition = "none";
      fade.style.opacity = "0";
      fade.width = width;
      fade.height = height;
      fade.getContext("2d")?.drawImage(off, 0, 0);
      void fade.offsetWidth; // apply the opacity reset before animating
      fade.style.transition = "opacity 700ms ease-in-out";
      fade.style.opacity = "1";
      window.clearTimeout(fadeTimerRef.current);
      fadeTimerRef.current = window.setTimeout(() => {
        if (myDraw !== drawIdRef.current) return;
        const front = canvasRef.current;
        if (!front) return;
        front.width = width;
        front.height = height;
        front.getContext("2d")?.drawImage(off, 0, 0);
        fade.style.transition = "none";
        fade.style.opacity = "0";
      }, 720);
    });
  }, [palette, mask, rotate, cloudMode, topicName, joinLink, showMaskPreview]);

  useEffect(() => {
    draw();
  }, [draw, data]);

  useEffect(() => {
    const onResize = () => draw();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [draw]);

  async function applyData(next: TopicData): Promise<boolean> {
    if (cloud === "on") {
      const ok = await replaceRemoteData(config.room, topicId, next);
      if (!ok) {
        window.alert("這個動作需要正確的主辦密碼，或雲端暫時無法使用，資料沒有變更。");
        return false;
      }
    } else {
      saveTopicData(config.room, topicId, next);
    }
    dataRef.current = next;
    setData(next);
    return true;
  }

  function onMaskFile(file: File) {
    const reader = new FileReader();
    reader.onload = () => setMask({ dataUrl: String(reader.result) });
    reader.readAsDataURL(file);
  }

  function onCsvFile(file: File) {
    void mergeFile(dataRef.current, file)
      .then((merged) => applyData(merged))
      .catch(() => window.alert("無法讀取這個檔案，請選擇由本程式匯出的 .xlsx 檔。"));
  }

  function clearAll() {
    if (!window.confirm(`確定清空「${topicName}」的所有資料？此動作無法復原。`)) return;
    void applyData({ counts: {}, records: [] });
  }

  function toggleFullscreen() {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen();
  }

  const totalWords = Object.keys(data.counts).length;
  const totalEntries = data.records.length;
  const statusText =
    status === "connected"
      ? "已連線"
      : status === "connecting"
        ? "連線中…"
        : status === "disconnected"
          ? "重新連線中…"
          : `連線失敗：${error}`;

  if (link === "unreachable" && cloud !== "on")
    return <Centered text="連不上試算表，每 10 秒自動重試中…請確認這台電腦的網路。" />;
  if (ready && !topic) return <Centered text="找不到這個主題，可能已被刪除。請回主辦方控制台確認。" />;
  if (ready && !topicActive)
    return <Centered text={`「${topicName}」尚未啟用。請到主辦方控制台按下該主題的「啟用」，再重新整理此頁。`} />;

  return (
    <main className="relative h-screen w-screen overflow-hidden" style={{ background: palette.background }}>
      <div ref={wrapRef} className="absolute inset-0">
        <canvas ref={canvasRef} className={cloudMode === "board" ? "hidden" : "h-full w-full"} />
        <canvas
          ref={fadeRef}
          className={cloudMode === "board" ? "hidden" : "pointer-events-none absolute inset-0 h-full w-full"}
          style={{ opacity: 0 }}
        />
        {cloudMode === "board" ? <MessageBoard records={data.records} bottomInset={inboxLink ? 190 : 0} /> : null}
      </div>

      <div
        ref={titleRef}
        className="pointer-events-none absolute left-8 top-6 max-w-[calc(100vw-260px)] text-projection-foreground"
      >
        <div className="flex items-center gap-5">
          <h1 className="shrink-0 text-4xl font-black drop-shadow-lg">{topicName}</h1>
          {topic?.description?.trim() ? (
            <p className="max-w-[40vw] border-l-2 border-projection-muted/50 pl-5 text-xl font-medium leading-snug text-projection-foreground/90 drop-shadow">
              {topic.description.trim()}
            </p>
          ) : null}
        </div>
        <p className="mt-2 text-sm text-projection-muted">
          {isBoardTopic ? `${totalEntries} 則留言` : `${totalWords} 個詞彙 · ${totalEntries} 則投稿`} · {statusText}
        </p>
      </div>

      {joinLink && !submissionsClosed ? (
        <div ref={qrRef} className="absolute right-8 top-6 text-center text-projection-foreground">
          <QrPanel url={joinLink} size={140} />
          <p className="mt-2 text-xs text-projection-muted">掃碼加入此主題</p>
        </div>
      ) : null}

      {inboxLink ? (
        // Far from the join QR (top-right) so the two are easy to tell apart and scan.
        <div className="absolute bottom-6 right-8 z-10 text-center text-projection-foreground">
          <QrPanel url={inboxLink} size={140} />
          <p className="mt-2 text-xs text-projection-muted">掃碼查看鼓勵我的那道光</p>
        </div>
      ) : null}

      {!fullscreen && !embedded ? (
        <Button
          type="button"
          variant="secondary"
          size="icon"
          title={panel ? "隱藏控制列" : "顯示控制列"}
          aria-label={panel ? "隱藏控制列" : "顯示控制列"}
          onClick={() => {
            setPanel((v) => !v);
            showControls();
          }}
          className={`absolute bottom-6 left-6 z-30 border border-projection-border bg-projection-panel text-projection-foreground shadow-2xl backdrop-blur-xl transition-opacity duration-300 hover:bg-projection-panel-hover ${controlsVisible ? "opacity-100" : "pointer-events-none opacity-0"}`}
        >
          {panel ? <EyeOff /> : <Minimize />}
        </Button>
      ) : null}

      {panel && !fullscreen ? (
        <div className={`absolute ${embedded ? "bottom-24" : "bottom-6"} left-1/2 z-20 flex max-w-[calc(100vw-9rem)] -translate-x-1/2 flex-wrap items-center justify-center gap-2 rounded-2xl border border-projection-border bg-projection-panel p-2 text-projection-foreground shadow-2xl backdrop-blur-xl transition-all duration-300 ${controlsVisible ? "translate-y-0 opacity-100" : "pointer-events-none translate-y-3 opacity-0"}`}>
          {!isBoardTopic ? (
          <>
          <span className="px-2 text-xs font-bold uppercase text-projection-muted">投影配色</span>
          <div className="flex items-center gap-1 border-r border-projection-border pr-2">
            {PALETTES.slice(0, 4).map((item) => (
              <Button
                key={item.id}
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setPaletteId(item.id)}
                aria-pressed={paletteId === item.id}
                className={paletteId === item.id ? "border border-projection-border bg-projection-active text-projection-foreground" : "text-projection-muted hover:bg-projection-panel-hover hover:text-projection-foreground"}
              >
                <span className={`size-3 rounded-full border border-projection-border palette-swatch-${item.id}`} />
                {item.name}
              </Button>
            ))}
          </div>
          </>
          ) : null}
          {mode === "cloud" ? (
            <ScreenButton label={rotate ? "關閉文字傾斜" : "開啟文字傾斜"} onClick={() => setRotate((v) => !v)} icon={<RotateCcw />} />
          ) : null}
          {allowed.length > 1 ? (
          <ScreenButton
            label={`切換樣式（目前：${mode === "cloud" ? "文字雲" : mode === "shape" ? "形狀" : "留言板"}）`}
            onClick={switchMode}
            icon={mode === "cloud" ? <Type /> : mode === "shape" ? <Heart /> : <StickyNote />}
          />
          ) : null}
          {!isBoardTopic ? (
            <>
              <ScreenButton label="上傳形狀遮罩" onClick={() => maskRef.current?.click()} icon={<ImagePlus />} />
              <ScreenButton
                label={showMaskPreview ? "關閉遮罩預覽" : "預覽遮罩範圍"}
                onClick={() => setShowMaskPreview((v) => !v)}
                icon={showMaskPreview ? <EyeOff /> : <Eye />}
              />
              {mask ? <ScreenButton label="移除遮罩" onClick={() => setMask(null)} icon={<Trash2 />} /> : null}
            </>
          ) : null}
          <ScreenButton label="匯出 Excel" onClick={() => void exportExcel()} icon={<Download />} />
          {embedded ? null : <ScreenButton label="進入全螢幕" onClick={toggleFullscreen} icon={<Maximize />} />}
          <div className="relative">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setMoreOpen((v) => !v)}
              aria-expanded={moreOpen}
              className="text-projection-muted hover:bg-projection-panel-hover hover:text-projection-foreground"
            >
              更多 ▾
            </Button>
            {moreOpen ? (
              <div className="absolute bottom-full right-0 mb-2 flex w-44 flex-col gap-1 rounded-xl border border-projection-border bg-projection-panel p-2 shadow-2xl backdrop-blur-xl">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setMoreOpen(false);
                    fileRef.current?.click();
                  }}
                  className="justify-start text-projection-foreground hover:bg-projection-panel-hover"
                >
                  <Upload /> 匯入歷史 Excel
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setMoreOpen(false);
                    clearAll();
                  }}
                  className="justify-start text-red-400 hover:bg-red-500/20 hover:text-red-300"
                >
                  <Trash2 /> 清空資料
                </Button>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      <input
        ref={maskRef}
        type="file"
        accept="image/png,image/svg+xml,image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onMaskFile(f);
          e.target.value = "";
        }}
      />
      <input
        ref={fileRef}
        type="file"
        accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onCsvFile(f);
          e.target.value = "";
        }}
      />
    </main>
  );
}

function ScreenButton({
  label,
  icon,
  onClick,
  danger,
}: {
  label: string;
  icon: React.ReactNode;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <Button
      type="button"
      variant={danger ? "destructive" : "ghost"}
      size="icon"
      title={label}
      aria-label={label}
      onClick={onClick}
      className={danger ? undefined : "text-projection-muted hover:bg-projection-panel-hover hover:text-projection-foreground"}
    >
      {icon}
    </Button>
  );
}
