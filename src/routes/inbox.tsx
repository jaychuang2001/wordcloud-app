import { ClientOnly, createFileRoute } from "@tanstack/react-router";
import { useState } from "react";

import { RecipientPicker } from "@/components/RecipientPicker";
import { getScriptUrl, inboxLogin, type InboxMessage, type RosterPerson } from "@/lib/cloud";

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

function InboxPage() {
  const [person, setPerson] = useState<RosterPerson | null>(null);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ name: string; messages: InboxMessage[] } | null>(null);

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
    return (
      <main className="min-h-screen bg-background px-5 py-8">
        <div className="mx-auto w-full max-w-md">
          <h1 className="text-2xl font-black text-foreground">{result.name}，這些是留給你的話</h1>
          <p className="mt-1 text-sm text-muted-foreground">共 {result.messages.length} 則</p>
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
