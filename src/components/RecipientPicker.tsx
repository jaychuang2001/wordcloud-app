import { useEffect, useRef, useState } from "react";

import { searchRoster, type RosterPerson } from "@/lib/cloud";

export function personLabel(p: RosterPerson) {
  return [p.unit, p.group].filter(Boolean).join("・");
}

/** Optional "who is this message for" picker, backed by the sheet's roster. */
export function RecipientPicker({
  value,
  onChange,
  label = "留言給誰（選填，對方可以用 email 查詢；大螢幕不會顯示）",
  selectedLabel = "留言給",
}: {
  value: RosterPerson | null;
  onChange: (p: RosterPerson | null) => void;
  label?: string;
  selectedLabel?: string;
}) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<RosterPerson[]>([]);
  const [more, setMore] = useState(false);
  const [state, setState] = useState<"idle" | "loading" | "empty" | "error">("idle");
  const composing = useRef(false);
  const seq = useRef(0);

  useEffect(() => {
    const term = q.trim();
    if (!term) {
      setResults([]);
      setState("idle");
      return;
    }
    if (composing.current) return;
    const mine = ++seq.current;
    setState("loading");
    const timer = window.setTimeout(async () => {
      const res = await searchRoster(term);
      if (mine !== seq.current) return;
      if (!res) {
        setResults([]);
        setState("error");
        return;
      }
      setResults(res.people);
      setMore(res.more);
      setState(res.people.length === 0 ? "empty" : "idle");
    }, 350);
    return () => window.clearTimeout(timer);
  }, [q]);

  if (value) {
    return (
      <div className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-primary/40 bg-primary/10 px-4 py-3">
        <div className="min-w-0 text-sm text-foreground">
          <p className="text-xs text-muted-foreground">{selectedLabel}</p>
          <p className="truncate font-semibold">
            {value.name}
            {personLabel(value) ? `（${personLabel(value)}）` : ""}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            onChange(null);
            setQ("");
          }}
          className="shrink-0 rounded-lg border border-border px-3 py-1.5 text-xs text-muted-foreground hover:bg-secondary"
        >
          清除
        </button>
      </div>
    );
  }

  return (
    <div className="mt-4">
      <label className="text-xs text-muted-foreground">{label}</label>
      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={(e) => {
          composing.current = false;
          setQ(e.currentTarget.value);
        }}
        placeholder="輸入對方的姓名搜尋"
        className="mt-1 w-full rounded-xl border border-input bg-background px-4 py-3 text-base text-foreground outline-none focus:border-primary"
      />
      {state === "loading" ? <p className="mt-2 text-xs text-muted-foreground">搜尋中…</p> : null}
      {state === "empty" ? (
        <p className="mt-2 text-xs text-muted-foreground">名單上找不到這個名字，請確認姓名。</p>
      ) : null}
      {state === "error" ? (
        <p className="mt-2 text-xs text-orange-500">目前搜尋不到，請稍後再試。</p>
      ) : null}
      {results.length > 0 ? (
        <ul className="mt-2 overflow-hidden rounded-xl border border-border">
          {results.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                onClick={() => {
                  onChange(p);
                  setResults([]);
                }}
                className="flex w-full items-center justify-between gap-3 border-b border-border/60 bg-background px-4 py-3 text-left text-sm last:border-b-0 hover:bg-secondary"
              >
                <span className="font-semibold text-foreground">{p.name}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {[personLabel(p), p.hint].filter(Boolean).join("　")}
                </span>
              </button>
            </li>
          ))}
          {more ? (
            <li className="bg-background px-4 py-2 text-xs text-muted-foreground">
              還有更多符合的人，請多輸入幾個字縮小範圍。
            </li>
          ) : null}
        </ul>
      ) : null}
    </div>
  );
}
