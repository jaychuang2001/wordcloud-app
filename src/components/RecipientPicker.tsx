import { useEffect, useRef, useState } from "react";

import { searchRoster, type RosterPerson } from "@/lib/cloud";

export function personLabel(p: RosterPerson) {
  return [p.unit, p.group].filter(Boolean).join("・");
}

/** 姓名 / 組別・分團 / Email (only shown for look-alikes), one labelled line each. */
export function PersonDetails({ person }: { person: Pick<RosterPerson, "name" | "group" | "unit" | "hint"> }) {
  return (
    <div className="min-w-0 space-y-0.5 text-left text-sm leading-snug">
      <p className="truncate">
        <span className="text-muted-foreground">姓名：</span>
        <span className="font-semibold text-foreground">{person.name}</span>
      </p>
      <p className="truncate text-foreground">
        <span className="text-muted-foreground">組別：</span>
        {person.group || "—"}
        <span className="ml-3 text-muted-foreground">分團：</span>
        {person.unit || "—"}
      </p>
      {person.hint ? (
        <p className="truncate text-foreground">
          <span className="text-muted-foreground">Email：</span>
          {person.hint}
        </p>
      ) : null}
    </div>
  );
}

/** Optional "who is this message for" picker, backed by the sheet's roster. */
export function RecipientPicker({
  value,
  onChange,
  label = "留言給誰（選填，對方可以用 email 查詢；大螢幕不會顯示）",
  selectedLabel = "留言給",
  placeholder = "輸入對方的姓名搜尋",
}: {
  value: RosterPerson | null;
  onChange: (p: RosterPerson | null) => void;
  label?: string;
  selectedLabel?: string;
  placeholder?: string;
}) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<RosterPerson[]>([]);
  const [more, setMore] = useState(false);
  const [state, setState] = useState<"idle" | "loading" | "empty" | "error">("idle");
  // State (not a ref): finishing a 注音/拼音 composition must re-run the search.
  const [composing, setComposing] = useState(false);
  const seq = useRef(0);

  useEffect(() => {
    const term = q.trim();
    if (!term) {
      setResults([]);
      setState("idle");
      return;
    }
    if (composing) return;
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
  }, [q, composing]);

  if (value) {
    return (
      <div className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-primary/40 bg-primary/10 px-4 py-3">
        <div className="min-w-0">
          <p className="mb-1 text-xs text-muted-foreground">{selectedLabel}</p>
          <PersonDetails person={value} />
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
        onCompositionStart={() => setComposing(true)}
        onCompositionEnd={(e) => {
          setQ(e.currentTarget.value);
          setComposing(false);
        }}
        placeholder={placeholder}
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
                className="block w-full border-b border-border/60 bg-background px-4 py-3 text-left last:border-b-0 hover:bg-secondary"
              >
                <PersonDetails person={p} />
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
