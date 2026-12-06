import { ClientOnly, createFileRoute } from "@tanstack/react-router";
import { useState } from "react";

import { RecipientPicker } from "@/components/RecipientPicker";
import { getScriptUrl, inboxLogin, type InboxMessage, type RosterPerson } from "@/lib/cloud";
import { PDF_STYLE, PDF_TEXT, fill } from "@/lib/pdf-layout";

export const Route = createFileRoute("/inbox")({
  head: () => ({
    meta: [
      { title: "鼓勵我的那道光｜點亮「心」光" },
      { name: "description", content: "選擇自己的名字並輸入 email，查看別人留給你的話。" },
      { property: "og:title", content: "鼓勵我的那道光｜點亮「心」光" },
      { property: "og:type", content: "website" },
    ],
  }),
  component: InboxRoute,
});

function InboxRoute() {
  return (
    <ClientOnly fallback={<div className="min-h-screen bg-background" />}>
      <InboxPage />
    </ClientOnly>
  );
}

const NOTE_TINTS = ["#fff3a8", "#ffd6e0", "#cdeefd", "#d8f5c9", "#ffe3bd"];

function formatTime(ms: number) {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// "Save as PDF" goes through the browser's print dialog: it uses the device's own
// Chinese fonts and keeps the text selectable. Everything except the sheet is hidden.
const PRINT_CSS = `
@media screen { .print-only { display: none; } }
@media print {
  @page { size: A4; margin: 0; }
  html { background: #fff !important; }
  body { background: transparent !important; margin: 0; }
  .screen-only { display: none !important; }
  .print-only {
    display: block;
    color: ${PDF_STYLE.textColor};
    font-family: system-ui, "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif;
    -webkit-print-color-adjust: exact; print-color-adjust: exact;
  }
  .print-only * { color: ${PDF_STYLE.textColor}; }
  .pdf-bg { position: fixed; top: 0; left: 0; width: 100%; height: 100%; z-index: -1; object-fit: cover; }
  .pdf-sheet { width: 100%; border-collapse: collapse; }
  .pdf-sheet thead { display: table-header-group; }
  .pdf-sheet tfoot { display: table-footer-group; }
  .pdf-sheet td { padding: 0 14mm; }
  .pdf-sheet thead td { padding-top: 12mm; }
  .pdf-sheet tfoot td { padding-bottom: 11mm; }
  .print-only .pdf-head, .print-only .pdf-head * { color: ${PDF_STYLE.headerTextColor}; }
  .print-only .pdf-title, .print-only .pdf-title * { color: ${PDF_STYLE.titleTextColor}; }
  .pdf-head { display: flex; justify-content: space-between; align-items: center; gap: 8mm; min-height: 20mm; font-size: 10pt; font-weight: 600; }
  .pdf-head > img { height: 20mm; width: auto; flex: none; }
  .pdf-head-left { display: flex; align-items: center; gap: 3.5mm; min-width: 0; }
  .pdf-head-left img { height: 14mm; }
  .pdf-foot { text-align: center; font-size: 10pt; letter-spacing: 0.04em; padding-top: 4mm; }
  .pdf-chunk { break-after: page; page-break-after: always; }
  .pdf-chunk:last-child { break-after: auto; page-break-after: auto; }
  .pdf-title { display: flex; justify-content: space-between; align-items: baseline; gap: 6mm; margin: 6mm 0 4mm; font-size: 15pt; font-weight: 700; }
  .pdf-title span:last-child { font-size: 11pt; font-weight: 500; flex: none; }
  .pdf-notes { display: grid; grid-template-columns: 1fr; gap: 3.2mm; font-size: ${PDF_STYLE.noteFontPt}pt; }
  .pdf-note { break-inside: avoid; page-break-inside: avoid; border-radius: 2.5mm; padding: 3.2mm 4mm; background: ${PDF_STYLE.noteBackground}; }
  .pdf-note p { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.55; }
}
`;

function InboxPage() {
  const [person, setPerson] = useState<RosterPerson | null>(null);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ name: string; messages: InboxMessage[] } | null>(null);

  function savePdf() {
    if (!result) return;
    const previous = document.title;
    document.title = fill(PDF_TEXT.fileName, { name: result.name });
    const restore = () => {
      document.title = previous;
      window.removeEventListener("afterprint", restore);
    };
    window.addEventListener("afterprint", restore);
    window.print();
  }

  if (!getScriptUrl()) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-background px-5 text-center text-sm text-muted-foreground">
        這個連結不完整，請重新掃描大螢幕上的「查詢我的留言」QR Code。
      </main>
    );
  }

  async function lookup() {
    if (!person || busy) return;
    if (!email.trim()) {
      setError("請輸入 email");
      return;
    }
    setBusy(true);
    setError("");
    const res = await inboxLogin(person.id, email.trim());
    setBusy(false);
    switch (res.kind) {
      case "ok":
        setResult({ name: res.name, messages: res.messages });
        return;
      case "mismatch":
        setError(`email 與名單不符${res.left > 0 ? `（還可以再試 ${res.left} 次）` : "，已暫時鎖定，請 10 分鐘後再試"}`);
        return;
      case "locked":
        setError("嘗試次數過多，請 10 分鐘後再試。");
        return;
      case "no_email":
        setError("名單上沒有你的 email，請洽工作人員。");
        return;
      default:
        setError(res.message);
    }
  }

  if (result) {
    const count = result.messages.length;
    const vars = { name: result.name, count };
    const chunks: InboxMessage[][] = [];
    for (let i = 0; i < result.messages.length; i += PDF_STYLE.notesPerPage) {
      chunks.push(result.messages.slice(i, i + PDF_STYLE.notesPerPage));
    }
    return (
      <>
      <style>{PRINT_CSS}</style>
      <main className="screen-only min-h-screen bg-background px-5 py-8">
        <div className="mx-auto w-full max-w-md">
          <h1 className="text-2xl font-black text-foreground">{result.name}，這是屬於你的那道光</h1>
          <p className="mt-1 text-sm text-muted-foreground">共 {result.messages.length} 則</p>
          {count > 0 ? (
            <div className="mt-4">
              <button
                type="button"
                onClick={savePdf}
                className="w-full rounded-xl border-2 border-primary px-5 py-3 text-base font-bold text-primary transition hover:bg-primary/15"
              >
                下載我的光（PDF）
              </button>
              <p className="mt-1.5 text-center text-xs text-muted-foreground">
                會開啟列印畫面，請選擇「另存為 PDF」（手機請選「儲存到檔案」）。
              </p>
            </div>
          ) : null}
          {result.messages.length === 0 ? (
            <p className="mt-8 rounded-2xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
              目前還沒有人留言給你，晚點再回來看看。
            </p>
          ) : (
            <div className="mt-5 space-y-3">
              {result.messages.map((m, i) => (
                <article
                  key={`${m.t}-${i}`}
                  className="rounded-xl p-4 text-[#2b2b2b] shadow"
                  style={{ background: NOTE_TINTS[i % NOTE_TINTS.length] }}
                >
                  <p className="whitespace-pre-wrap break-words text-base leading-relaxed">{m.w}</p>
                  <p className="mt-2 text-right text-xs text-black/50">
                    {m.topic}・{formatTime(m.t)}
                  </p>
                </article>
              ))}
            </div>
          )}
          <button
            type="button"
            onClick={() => {
              setResult(null);
              setPerson(null);
              setEmail("");
            }}
            className="mt-6 w-full rounded-xl border border-border px-5 py-3 text-sm text-muted-foreground hover:bg-secondary"
          >
            重新查詢
          </button>
        </div>
      </main>

      <div className="print-only">
        <img
          src={PDF_STYLE.backgroundImage}
          alt=""
          className="pdf-bg"
          onError={(e) => {
            e.currentTarget.style.display = "none";
          }}
        />
        <table className="pdf-sheet">
          <thead>
            <tr>
              <td>
                <div className="pdf-head">
                  <span className="pdf-head-left">
                    <img
                      src={PDF_STYLE.logoImage}
                      alt=""
                      onError={(e) => {
                        e.currentTarget.style.display = "none";
                      }}
                    />
                    <span>{fill(PDF_TEXT.headerLeft, vars)}</span>
                  </span>
                  <img
                    src={PDF_STYLE.headerImage}
                    alt=""
                    onError={(e) => {
                      e.currentTarget.style.display = "none";
                    }}
                  />
                </div>
              </td>
            </tr>
          </thead>
          <tfoot>
            <tr>
              <td>
                <div className="pdf-foot">{fill(PDF_TEXT.footerCenter, vars)}</div>
              </td>
            </tr>
          </tfoot>
          <tbody>
            <tr>
              <td>
                {chunks.map((chunk, ci) => (
                  <div key={ci} className="pdf-chunk">
                    <div className="pdf-title">
                      <span>{fill(PDF_TEXT.title, vars)}</span>
                      <span>{fill(PDF_TEXT.count, vars)}</span>
                    </div>
                    <div className="pdf-notes">
                      {chunk.map((m, i) => (
                        <div key={`pdf-${m.t}-${i}`} className="pdf-note">
                          <p>{m.w}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      </>
    );
  }

  return (
    <main className="min-h-screen bg-background px-5 py-8">
      <div className="mx-auto w-full max-w-md">
        <h1 className="text-2xl font-black text-foreground">鼓勵我的那道光</h1>
        <p className="mt-1 text-sm text-muted-foreground">選擇自己的名字，輸入報名時的 email，就能看到別人留給你的話。</p>

        <section className="mt-5 rounded-2xl border border-border bg-card p-5">
          <RecipientPicker
            value={person}
            onChange={(p) => {
              setPerson(p);
              setError("");
            }}
            label="輸入你的姓名（同名的人用分團和組別分辨）"
            selectedLabel="我是"
            placeholder="輸入你的姓名"
          />
          {person ? (
            <div className="mt-4">
              <label className="text-xs text-muted-foreground">報名時的 email</label>
              <input
                type="email"
                inputMode="email"
                autoComplete="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  setError("");
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void lookup();
                }}
                placeholder="name@example.com"
                className="mt-1 w-full rounded-xl border border-input bg-background px-4 py-3 text-base text-foreground outline-none focus:border-primary"
              />
              <button
                type="button"
                onClick={() => void lookup()}
                disabled={busy}
                className="mt-4 w-full rounded-xl bg-primary px-5 py-3.5 text-base font-bold text-primary-foreground disabled:opacity-50"
              >
                {busy ? "查詢中…" : "查看我的留言"}
              </button>
            </div>
          ) : null}
          {error ? <p className="mt-3 text-center text-sm text-orange-500">{error}</p> : null}
        </section>
      </div>
    </main>
  );
}
