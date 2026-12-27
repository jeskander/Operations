"use client";

/*
 * The shared agent (canonical copy in Theatres): a bubble bottom right in every app. It opens a
 * floating card, pins as a column on wide screens, and is a full-screen sheet on phones.
 * The chips above the input show exactly what it reads; it follows the record on screen, and
 * nothing changes until the surgeon taps Apply. Cmd/Ctrl+J opens and closes it; Esc closes.
 * Server: shared/agent-server.ts, behind each app's /api/agent.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Composer from "./Composer";
import OutputBox from "./OutputBox";
import { useDictation } from "./useDictation";
import { fromLabel, useFileReading } from "./useFileReading";
import { changedShare, diffWords, type AgentChip, type AgentEvent, type AgentItem } from "./agent-types";

type Props = {
  /** Defaults to /api/agent. */
  api?: string;
  /** Key for dictation and the draft, e.g. "theatres". */
  app: string;
  /** The record on screen now, or null on a page that isn't about one. */
  onScreen: AgentChip | null;
  /** "patient", "page", "encounter". */
  recordWord?: string;
  /** Three suggestions for an empty conversation. */
  starters?: string[];
  /** After a change is applied or undone, so the page shows it. */
  onChanged?: (recordId: string) => void;
  /** Save anything the page hasn't saved yet, so the agent reads and changes the latest version. */
  flush?: () => Promise<void>;
};

const PIN_KEY = "agent:pinned";
const WIDTH_KEY = "agent:width";

const plainHtml = (text: string) =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<i>$2</i>")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .split(/\n{2,}/)
    .map((b) => {
      const lines = b.split("\n");
      if (lines.every((l) => /^\s*\d+[.)] /.test(l))) return `<ol>${lines.map((l) => `<li>${l.replace(/^\s*\d+[.)] /, "")}</li>`).join("")}</ol>`;
      if (lines.every((l) => /^\s*[-•*] /.test(l))) return `<ul>${lines.map((l) => `<li>${l.replace(/^\s*[-•*] /, "")}</li>`).join("")}</ul>`;
      if (/^#{1,4} /.test(b)) return `<p><b>${b.replace(/^#{1,4} /, "")}</b></p>`;
      return `<p>${b.replace(/\n/g, "<br>")}</p>`;
    })
    .join("");

function Reply({ text }: { text: string }) {
  const html = useMemo(() => plainHtml(text), [text]);
  return <div className="ag-text" dangerouslySetInnerHTML={{ __html: html }} />;
}

/** Track changes for short edits; the new version with "See what changed" for long rewrites. */
function ChangeView({ before, after, applied }: { before: string; after: string; applied: boolean }) {
  const parts = useMemo(() => diffWords(before, after), [before, after]);
  const long = changedShare(parts) > 0.45 || after.length > 2500;
  const [showDiff, setShowDiff] = useState(!long);
  // Only the changed stretches and a little around them.
  const trimmed = useMemo(
    () =>
      parts.map((p, i) => {
        if (!p.same) return p;
        const s = p.same;
        if (s.length <= 160) return p;
        const head = i === 0 ? "" : s.slice(0, 70);
        const tail = i === parts.length - 1 ? "" : s.slice(-70);
        return { same: `${head}${head || tail ? " … " : ""}${tail}` };
      }),
    [parts],
  );
  return (
    <div className="ag-diff">
      {showDiff ? (
        <p>
          {trimmed.map((p, i) =>
            p.same !== undefined ? (
              <span key={i} className="ag-same">
                {p.same}
              </span>
            ) : p.del !== undefined ? (
              applied ? null : <del key={i}>{p.del}</del>
            ) : (
              <ins key={i}>{p.ins}</ins>
            ),
          )}
        </p>
      ) : (
        <div className="ag-new">
          <Reply text={after} />
        </div>
      )}
      {long && (
        <button className="text-button quiet ag-diff-toggle" onClick={() => setShowDiff((v) => !v)}>
          {showDiff ? "Show the new version" : "See what changed"}
        </button>
      )}
    </div>
  );
}

export default function Agent({ api = "/api/agent", app, onScreen, recordWord = "patient", starters = [], onChanged, flush }: Props) {
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [width, setWidth] = useState(400);
  const [wide, setWide] = useState(true);
  const [items, setItems] = useState<AgentItem[] | null>(null);
  const [chips, setChips] = useState<AgentChip[]>(onScreen ? [onScreen] : []);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [web, setWeb] = useState(false);
  const [unseen, setUnseen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [found, setFound] = useState<AgentChip[]>([]);
  const [cardError, setCardError] = useState<{ id: string; text: string } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const lastScreen = useRef<string | null>(onScreen?.id ?? null);

  // Pinned and its width are kept on this device.
  useEffect(() => {
    setPinned(localStorage.getItem(PIN_KEY) === "1");
    const w = Number(localStorage.getItem(WIDTH_KEY));
    if (w >= 320 && w <= 640) setWidth(w);
    const check = () => setWide(window.innerWidth >= 1100);
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, []);

  const isPinned = open && pinned && wide;
  // The page makes room for a pinned panel.
  useEffect(() => {
    const root = document.documentElement;
    if (isPinned) {
      root.dataset.agentPinned = "";
      root.style.setProperty("--agent-width", `${width}px`);
    } else {
      delete root.dataset.agentPinned;
      root.style.removeProperty("--agent-width");
    }
  }, [isPinned, width]);
  useEffect(
    () => () => {
      delete document.documentElement.dataset.agentPinned;
    },
    [],
  );

  // Cmd/Ctrl+J anywhere; Esc closes.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "j") {
        e.preventDefault();
        setOpen((o) => !o);
      } else if (e.key === "Escape" && openRef.current && !e.defaultPrevented) {
        if ((e.target as HTMLElement | null)?.closest?.(".ob[data-editing]")) return;
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (open) setUnseen(false);
  }, [open]);

  // The conversation, loaded once it's first opened.
  useEffect(() => {
    if (!open || items) return;
    fetch(api)
      .then((r) => (r.ok ? r.json() : []))
      .then((list: AgentItem[]) => setItems(Array.isArray(list) ? list : []))
      .catch(() => setItems([]));
  }, [open, items, api]);

  // The chip follows the record on screen; patients added with + or @ stay.
  useEffect(() => {
    const id = onScreen?.id ?? null;
    if (id === lastScreen.current) return;
    lastScreen.current = id;
    if (!onScreen) return;
    setChips((cs) => {
      if (cs[0]?.id === onScreen.id) return cs;
      return [{ id: onScreen.id, label: onScreen.label }, ...cs.filter((c) => c.extra && c.id !== onScreen.id)];
    });
    setItems((list) =>
      list && list.length && list[list.length - 1].kind !== "divider"
        ? [...list, { id: `local-${Date.now()}`, kind: "divider", text: `Now looking at ${onScreen.label}` }]
        : list,
    );
  }, [onScreen]);

  // Keep the on-screen label fresh (e.g. once the name is read from the notes).
  useEffect(() => {
    if (!onScreen) return;
    setChips((cs) => cs.map((c) => (c.id === onScreen.id && c.label !== onScreen.label ? { ...c, label: onScreen.label } : c)));
  }, [onScreen]);

  const scrollToLastQuestion = () =>
    requestAnimationFrame(() => {
      const qs = logRef.current?.querySelectorAll<HTMLElement>('[data-kind="user"]');
      qs?.[qs.length - 1]?.scrollIntoView({ block: "start", behavior: "smooth" });
    });

  useEffect(() => {
    if (!open || !items) return;
    requestAnimationFrame(() => {
      const el = logRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    });
    // Only on opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, items === null]);

  const send = useCallback(
    async (question: string, chipsNow: AgentChip[] = chips) => {
      const q = question.trim();
      if (!q || busy) return;
      setText("");
      setBusy(true);
      // Dividers made on this device go with the message as part of the record.
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const tempId = `local-q-${Date.now()}`;
      setItems((list) => [...(list ?? []), { id: tempId, kind: "user", text: q }]);
      scrollToLastQuestion();
      try {
        await flush?.().catch(() => {});
        const res = await fetch(api, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: q, onScreen, chips: chipsNow, web }),
          signal: ctrl.signal,
        });
        if (!res.ok || !res.body) {
          const err = (await res.json().catch(() => null)) as { error?: string } | null;
          throw new Error(err?.error ?? `The agent couldn't answer (${res.status}).`);
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = "";
        let first = true;
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let nl: number;
          while ((nl = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, nl);
            buf = buf.slice(nl + 1);
            if (!line.trim()) continue;
            const e = JSON.parse(line) as AgentEvent;
            if (e.type === "item") {
              // The server's copy of the question replaces the one shown straight away.
              if (first && e.item.kind === "user") {
                first = false;
                setItems((list) => (list ?? []).map((m) => (m.id === tempId ? e.item : m)));
              } else setItems((list) => [...(list ?? []), e.item]);
            } else if (e.type === "delta")
              setItems((list) => (list ?? []).map((m) => (m.id === e.id && m.kind === "text" ? { ...m, text: m.text + e.text } : m)));
            else if (e.type === "patch") setItems((list) => (list ?? []).map((m) => (m.id === e.id ? ({ ...m, ...e.patch } as AgentItem) : m)));
            else if (e.type === "chips") setChips(e.chips);
            else if (e.type === "error") setItems((list) => [...(list ?? []), { id: `local-e-${Date.now()}`, kind: "error", text: e.message }]);
          }
        }
      } catch (err) {
        if ((err as Error).name !== "AbortError")
          setItems((list) => [...(list ?? []), { id: `local-e-${Date.now()}`, kind: "error", text: (err as Error).message }]);
      } finally {
        abortRef.current = null;
        setBusy(false);
        if (!openRef.current) setUnseen(true);
      }
    },
    [api, busy, chips, onScreen, web, flush],
  );

  const stop = () => abortRef.current?.abort();

  const card = async (id: string, op: "apply" | "undo" | "dismiss" | "choose", option?: string) => {
    setCardError(null);
    if (op === "apply" || op === "undo") await flush?.().catch(() => {});
    const res = await fetch(api, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, op, option }) });
    const body = (await res.json().catch(() => null)) as (AgentItem & { error?: string }) | null;
    if (!res.ok || !body || body.error) {
      setCardError({ id, text: body?.error ?? "That didn't work. Try again." });
      return null;
    }
    setItems((list) => (list ?? []).map((m) => (m.id === id ? body : m)));
    if (body.kind === "change" && (op === "apply" || op === "undo") && body.state !== "stale") onChanged?.(body.recordId);
    return body;
  };

  const choose = async (item: Extract<AgentItem, { kind: "choice" }>, option: AgentChip) => {
    await card(item.id, "choose", option.id);
    const label = option.label.split(" · ").slice(0, 2).join(" · ");
    const next = [{ id: option.id, label, picked: true }, ...chips.filter((c) => c.extra && c.id !== option.id)];
    setChips(next);
    void send(option.label, next);
  };

  const clear = async () => {
    if (busy) return;
    await fetch(api, { method: "DELETE" });
    setItems([]);
  };

  // + and @ both search this app's records.
  const search = useCallback(
    async (q: string) => {
      const res = await fetch(`${api}?find=${encodeURIComponent(q)}`);
      const list = (await res.json().catch(() => [])) as { id: string; label: string; detail?: string }[];
      setFound(Array.isArray(list) ? list.filter((r) => !chips.some((c) => c.id === r.id)).slice(0, 8).map((r) => ({ id: r.id, label: r.label })) : []);
    },
    [api, chips],
  );
  const mention = text.match(/(?:^|\s)@([^\s@]*)$/);
  const mentionQuery = mention ? mention[1] : null;
  useEffect(() => {
    if (mentionQuery === null) return;
    const t = setTimeout(() => void search(mentionQuery), 150);
    return () => clearTimeout(t);
  }, [mentionQuery, search]);
  useEffect(() => {
    if (addOpen) void search("");
  }, [addOpen, search]);

  const addChip = (c: AgentChip) => {
    setChips((cs) => (cs.some((x) => x.id === c.id) ? cs : [...cs, { ...c, extra: true }]));
    setAddOpen(false);
  };
  const pickMention = (c: AgentChip) => {
    setText((t) => t.replace(/@([^\s@]*)$/, `@${c.label.split(" · ")[0]} `));
    addChip(c);
  };

  const dictation = useDictation({ draftKey: `${app}:agent`, onText: (t) => setText((x) => (x && !/\s$/.test(x) ? `${x} ${t}` : x + t)) });
  const reader = useFileReading({ onText: (t, file) => setText((x) => `${x ? `${x}\n\n` : ""}${fromLabel(file)}:\n${t}`) });

  const startResize = (e: React.PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = width;
    let w = startW;
    const move = (ev: PointerEvent) => {
      w = Math.min(640, Math.max(320, startW + (startX - ev.clientX)));
      setWidth(w);
    };
    const up = () => {
      localStorage.setItem(WIDTH_KEY, String(w));
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const togglePin = () => {
    setPinned((v) => {
      localStorage.setItem(PIN_KEY, v ? "0" : "1");
      return !v;
    });
  };

  const renderItem = (m: AgentItem) => {
    switch (m.kind) {
      case "user":
        return (
          <div key={m.id} className="ag-user" data-kind="user">
            {m.text}
          </div>
        );
      case "divider":
        return (
          <div key={m.id} className="ag-divider">
            <span>{m.text}</span>
          </div>
        );
      case "error":
        return (
          <p key={m.id} className="ag-error">
            {m.text}
          </p>
        );
      case "text":
        return (
          <div key={m.id} className="ag-answer" data-streaming={(busy && !m.text) || undefined}>
            {m.text ? <Reply text={m.text} /> : <span className="ag-thinking" aria-label="Working" />}
            {m.sources && m.sources.length > 0 && (
              <div className="ag-sources">
                {m.sources.map((s) =>
                  s.url ? (
                    <a key={s.url} href={s.url} target="_blank" rel="noreferrer">
                      {s.title}
                    </a>
                  ) : (
                    <span key={s.title}>{s.title}</span>
                  ),
                )}
              </div>
            )}
          </div>
        );
      case "draft":
        return (
          <div key={m.id} className="ag-card-wrap">
            <OutputBox label={m.label} markdown={m.text} plain={m.plain} />
          </div>
        );
      case "change":
        return (
          <section key={m.id} className="ag-card" data-state={m.state}>
            <header className="ag-card-head">
              <span className="label">Change</span>
              <span className="ag-card-target">
                {m.fieldLabel} · {m.recordLabel}
              </span>
            </header>
            {m.summary && <p className="ag-card-summary">{m.summary}</p>}
            <ChangeView before={m.beforeText ?? m.before} after={m.afterText ?? m.after} applied={m.state === "applied"} />
            <footer className="ag-card-foot">
              {m.state === "open" && (
                <>
                  <button className="ag-apply" onClick={() => void card(m.id, "apply")}>
                    Apply
                  </button>
                  <button className="text-button quiet" onClick={() => void card(m.id, "dismiss")}>
                    Not now
                  </button>
                </>
              )}
              {m.state === "applied" && (
                <>
                  <span className="ag-done">Applied</span>
                  <button className="text-button quiet" onClick={() => void card(m.id, "undo")}>
                    Undo
                  </button>
                </>
              )}
              {m.state === "dismissed" && <span className="ag-muted">Not applied</span>}
              {m.state === "stale" && (
                <>
                  <span className="ag-warn">The {m.fieldLabel.toLowerCase()} has changed since. Redo this change on the new version?</span>
                  <button
                    className="text-button"
                    onClick={() => void send(`Redo the change to ${m.recordLabel.split(" · ")[0]}'s ${m.fieldLabel.toLowerCase()} on the current version: ${m.summary ?? ""}`)}
                  >
                    Redo
                  </button>
                </>
              )}
              {cardError?.id === m.id && <span className="ag-warn">{cardError.text}</span>}
            </footer>
          </section>
        );
      case "choice":
        return (
          <div key={m.id} className="ag-answer">
            <p>{m.text}</p>
            <div className="ag-choices">
              {m.options.map((o) => (
                <button key={o.id} aria-pressed={m.chosen === o.id} disabled={!!m.chosen || busy} onClick={() => void choose(m, o)}>
                  {o.label}
                </button>
              ))}
            </div>
          </div>
        );
    }
  };

  const list = items ?? [];
  const cut = list.map((m) => m.kind).lastIndexOf("user");
  const before = cut < 0 ? list : list.slice(0, cut);
  const latest = cut < 0 ? [] : list.slice(cut);
  const subject = chips[0]?.label.split(" · ")[0];

  return (
    <>
      {open && (
        <aside className="ag-panel" data-pinned={isPinned || undefined} style={isPinned ? { width } : undefined} aria-label="Agent">
          {isPinned && <div className="ag-resize" onPointerDown={startResize} title="Drag to resize" />}
          <header className="ag-head">
            <span className="label">Agent</span>
            <div className="ag-head-tools">
              {list.length > 0 && (
                <button className="text-button quiet ag-clear" onClick={() => void clear()} disabled={busy}>
                  Clear
                </button>
              )}
              {wide && (
                <button
                  className="ag-icon"
                  aria-pressed={pinned}
                  aria-label={pinned ? "Unpin" : "Pin to the side"}
                  title={pinned ? "Unpin: float it again" : "Pin to the side"}
                  onClick={togglePin}
                >
                  {/* The same pin both ways: outline to pin, filled while pinned. */}
                  <svg viewBox="0 0 24 24" width="17" height="17" fill={pinned ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="M9 3.5h6l-.8 6.2 3.8 3.3H6l3.8-3.3z" />
                    <path d="M12 13v7.5" fill="none" />
                  </svg>
                </button>
              )}
              <button className="ag-icon" aria-label="Close" title="Close (Esc)" onClick={() => setOpen(false)}>
                ×
              </button>
            </div>
          </header>

          <div className="ag-log" ref={logRef}>
            {items === null && <p className="ag-muted ag-loading">Loading…</p>}
            {items && list.length === 0 && (
              <div className="ag-empty">
                <p>
                  Ask about {subject ?? `your ${recordWord}s`}, or tell it what to change. Nothing changes until you tap Apply.
                </p>
                {starters.length > 0 && (
                  <div className="ag-starters">
                    {starters.map((s) => (
                      <button key={s} onClick={() => void send(s)} disabled={busy}>
                        {s}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {before.map(renderItem)}
            {latest.length > 0 && (
              <div className="ag-turn">
                {latest.map(renderItem)}
                {busy && latest[latest.length - 1]?.kind !== "text" && <span className="ag-thinking" aria-label="Working" />}
              </div>
            )}
          </div>

          <div className="ag-input">
            <div className="ag-chips">
              {chips.map((c) => (
                <span key={c.id} className="ag-chip" data-picked={c.picked || undefined} title={c.picked ? "The agent picked this from what you said" : undefined}>
                  {c.picked && <span className="ag-chip-dot" aria-hidden />}
                  {c.label}
                  <button aria-label={`Leave out ${c.label}`} onClick={() => setChips((cs) => cs.filter((x) => x.id !== c.id))}>
                    ×
                  </button>
                </span>
              ))}
              {chips.length === 0 && <span className="ag-general">General: not about one {recordWord}</span>}
              <div className="ag-menu-wrap">
                <button className="ag-chip ag-chip-add" aria-label={`Add a ${recordWord}`} aria-expanded={addOpen} onClick={() => setAddOpen((v) => !v)}>
                  +
                </button>
                {addOpen && (
                  <div className="ag-menu ag-menu-up" role="menu">
                    {onScreen && !chips.some((c) => c.id === onScreen.id) && (
                      <button role="menuitem" onClick={() => addChip(onScreen)}>
                        {onScreen.label} <span className="ag-muted">· on screen</span>
                      </button>
                    )}
                    {found.map((f) => (
                      <button key={f.id} role="menuitem" onClick={() => addChip(f)}>
                        {f.label}
                      </button>
                    ))}
                    {found.length === 0 && <span className="ag-menu-empty">Type @ and a name to find others</span>}
                  </div>
                )}
              </div>
            </div>

            {mentionQuery !== null && found.length > 0 && (
              <div className="ag-mentions" role="listbox">
                {found.map((f) => (
                  <button key={f.id} role="option" aria-selected={false} onClick={() => pickMention(f)}>
                    {f.label}
                  </button>
                ))}
              </div>
            )}

            <Composer
              compact
              dictation={dictation}
              empty={!text.trim()}
              onAddFiles={(files) => void reader.read(files)}
              onSend={() => void send(text)}
              canSend={!!text.trim() && !busy}
              status={busy ? "Working…" : reader.reading > 0 ? "Reading…" : reader.error}
              statusTone={busy || reader.reading > 0 ? "busy" : reader.error ? "error" : undefined}
              accessory={
                <>
                  {busy && (
                    <button className="text-button quiet" onClick={stop}>
                      Stop
                    </button>
                  )}
                  <button
                    className="cx-icon ag-web"
                    aria-pressed={web}
                    aria-label={web ? "Web search on" : "Web search off"}
                    title={web ? "Web search on (never with patient details)" : "Web search off"}
                    onClick={() => setWeb((v) => !v)}
                  >
                    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
                      <circle cx="12" cy="12" r="8.5" />
                      <path d="M3.5 12h17M12 3.5c2.5 2.6 2.5 14.4 0 17M12 3.5c-2.5 2.6-2.5 14.4 0 17" />
                    </svg>
                  </button>
                </>
              }
            >
              <textarea
                className="cx-input ag-textarea"
                rows={1}
                value={text}
                placeholder={`Ask, or tell it what to change. @ to add ${/^[aeiou]/i.test(recordWord) ? "an" : "a"} ${recordWord}.`}
                onChange={(e) => setText(e.target.value)}
              />
            </Composer>
          </div>
        </aside>
      )}

      {!isPinned && (
        <button
          className="ag-bubble"
          data-open={open || undefined}
          data-dot={busy && !open ? "working" : unseen ? "new" : undefined}
          aria-label={open ? "Close the agent" : "Open the agent (⌘J)"}
          title={open ? "Close (Esc)" : "Agent (⌘J)"}
          onClick={() => setOpen((o) => !o)}
        >
          {open ? (
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden>
              <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden>
              <path d="M12 3.5l1.9 4.6 4.6 1.9-4.6 1.9-1.9 4.6-1.9-4.6-4.6-1.9 4.6-1.9zM18.5 15l.8 1.9 1.9.8-1.9.8-.8 1.9-.8-1.9-1.9-.8 1.9-.8z" />
            </svg>
          )}
        </button>
      )}
    </>
  );
}
