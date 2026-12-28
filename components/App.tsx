"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "@/lib/api";
import { matchLine, searchText } from "@/lib/content";
import SidePanel from "@/shared/SidePanel";
import type { NoteBlock } from "@/lib/note-blocks";
import type { Consultant, Feedback, Filters, Operation, OperationFields, Priority, Proposal, Settings } from "@/lib/types";
import FeedbackView from "./FeedbackView";
import SettingsView from "./SettingsView";
import OperationPage, { type Tab } from "./OperationPage";
import Agent from "@/shared/Agent";
import SimplePage from "./SimplePage";
import type { Version } from "./VersionSwitch";

const NO_FILTERS: Filters = { kit: "", technique: "", consultant: "" };

const readFilters = (id: string): Filters => {
  try {
    return { ...NO_FILTERS, ...JSON.parse(localStorage.getItem(`op-filters-${id}`) ?? "{}") };
  } catch {
    return NO_FILTERS;
  }
};
const writeFilters = (id: string, f: Filters) => {
  try {
    localStorage.setItem(`op-filters-${id}`, JSON.stringify(f));
  } catch {}
};

const fieldsOf = (op: Operation): OperationFields => ({ name: op.name, region: op.region, subtitle: op.subtitle, content: op.content });

const SAVE_DELAY_MS = 700;
const UNDO_LIMIT = 60;

type View = { kind: "op"; id: string } | { kind: "feedback" } | { kind: "settings" } | null;

const viewFromUrl = (): View => {
  const q = new URLSearchParams(window.location.search);
  if (q.get("op")) return { kind: "op", id: q.get("op")! };
  if (q.has("feedback")) return { kind: "feedback" };
  if (q.has("settings")) return { kind: "settings" };
  return null;
};

const urlOf = (v: View) => (!v ? "/" : v.kind === "op" ? `/?op=${v.id}` : `/?${v.kind}`);

/** "feedback: …" in any Claude bar adds to the feedback list instead. */


export default function App() {
  const [ops, setOpsState] = useState<Operation[] | null>(null);
  const opsRef = useRef<Operation[] | null>(null);
  const setOps = (next: Operation[] | null) => {
    opsRef.current = next;
    setOpsState(next);
  };
  const [loadError, setLoadError] = useState<string | null>(null);
  const [view, setView] = useState<View>(null);
  const viewRef = useRef<View>(null);
  viewRef.current = view;
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<Tab>("steps");
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  // Simple (one note) or full (steps, tabs, tags). Kept per device; simple unless switched.
  // Simple (one note), Notion-style or Classic (the full page with either steps editor). Kept per device.
  const [mode, setModeState] = useState<Version>("notion");
  useEffect(() => {
    try {
      const saved = localStorage.getItem("op-version");
      if (saved === "classic" || saved === "simple") setModeState(saved);
    } catch {}
  }, []);
  const setMode = (m: Version) => {
    setModeState(m);
    try {
      localStorage.setItem("op-version", m);
    } catch {}
  };
  const [toast, setToast] = useState<{ text: string; undoId?: string } | null>(null);
  const [creating, setCreating] = useState<{ name: string; region: string } | null>(null);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [, bump] = useState(0);
  const mainRef = useRef<HTMLElement>(null);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const undo = useRef(new Map<string, OperationFields[]>());
  const [settings, setSettings] = useState<Settings>({ instructions: "", parts: [], groups: [], vocab: [] });
  const [feedback, setFeedback] = useState<Feedback[] | null>(null);

  // ---------- Load ----------

  const load = useCallback(
    () =>
      api<{ operations: Operation[] }>("/api/operations")
        .then((r) => {
          setOps(r.operations);
          setLoadError(null);
        })
        .catch((e: Error) => setLoadError(e.message)),
    [], // eslint-disable-line react-hooks/exhaustive-deps
  );

  useEffect(() => {
    load();
    api<{ settings: Settings }>("/api/settings")
      .then((r) => setSettings(r.settings))
      .catch(() => {});
    setView(viewFromUrl());
    const onPop = () => setView(viewFromUrl());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [load]);

  const op = view?.kind === "op" ? (ops?.find((o) => o.id === view.id) ?? null) : null;

  useEffect(() => {
    if (view?.kind === "feedback" && !feedback)
      api<{ feedback: Feedback[] }>("/api/feedback")
        .then((r) => setFeedback(r.feedback))
        .catch((e: Error) => setToast({ text: e.message }));
  }, [view?.kind]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (op) setFilters(readFilters(op.id));
  }, [op?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 7000);
    return () => clearTimeout(t);
  }, [toast]);

  // On a phone the list is a drawer that slides in from the left, as in the other apps.
  const [drawer, setDrawer] = useState(false);
  const narrow = () => window.matchMedia("(max-width: 820px)").matches;
  // With nothing open there's nothing behind the drawer, so it stays open.
  useEffect(() => setDrawer(!view && narrow()), [view]);

  const go = (next: View) => {
    const url = urlOf(next);
    if (url !== window.location.pathname + window.location.search) window.history.pushState(null, "", url);
    setView(next);
    setDrawer(!next && narrow());
    setTab("steps");
    setSaveState("idle");
    mainRef.current?.scrollTo(0, 0);
  };

  // "← Operations" opens the list: the drawer on a phone, the previous page on a computer.
  const back = () => {
    if (narrow()) setDrawer(true);
    else if (window.history.length > 1) window.history.back();
    else go(null);
  };

  const replaceOp = (o: Operation) => {
    const list = opsRef.current ?? [];
    setOps(list.some((x) => x.id === o.id) ? list.map((x) => (x.id === o.id ? o : x)) : [...list, o]);
  };

  // ---------- Notion's app-wide keys ----------

  const [sidebarHidden, setSidebarHidden] = useState(false);
  const focusSearch = () => {
    setSidebarHidden(false);
    if (narrow()) setDrawer(true);
    requestAnimationFrame(() => {
      const el = document.getElementById("search") as HTMLInputElement | null;
      el?.focus();
      el?.select();
    });
  };

  const keysRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keysRef.current = (e: KeyboardEvent) => {
    if (e.defaultPrevented || !(e.metaKey || e.ctrlKey)) return;
    const k = e.key.toLowerCase();
    const inEditor = !!(e.target as HTMLElement | null)?.closest?.(".bn-editor");
    if ((k === "p" || (k === "k" && !inEditor)) && !e.altKey) {
      e.preventDefault();
      focusSearch();
    } else if (k === "[" || k === "]") {
      e.preventDefault();
      if (k === "[") window.history.back();
      else window.history.forward();
    } else if (k === "\\") {
      e.preventDefault();
      setSidebarHidden((v) => !v);
    } else if (k === "n" && !e.shiftKey) {
      // Browsers may keep Cmd+N for a new window; where they let it through, it starts a new operation.
      e.preventDefault();
      setSidebarHidden(false);
      go(null);
      setCreating({ name: "", region: settings.groups[0] ?? "Other" });
    }
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keysRef.current(e);
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  // ---------- Locking (only when you press Lock) ----------

  const locking = useRef(false);

  const lock = useCallback(async () => {
    if (locking.current) return;
    locking.current = true;
    for (const id of [...timers.current.keys()]) {
      clearTimeout(timers.current.get(id));
      await saveNowRef.current?.(id, true);
    }
    await fetch("/api/logout", { method: "POST", keepalive: true }).catch(() => {});
    window.location.replace("/login");
  }, []);

  // ---------- Saving: every change saves itself shortly after ----------

  const saveNow = useCallback(async (id: string, keepalive = false) => {
    timers.current.delete(id);
    const cur = opsRef.current?.find((o) => o.id === id);
    if (!cur) return;
    try {
      const res = await fetch(`/api/operations/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...fieldsOf(cur), source: "auto" }),
        keepalive,
      });
      if (res.status === 401) window.location.href = "/login";
      if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? "Couldn't save");
      if (!timers.current.size) setSaveState("saved");
    } catch (e) {
      setSaveState("error");
      setToast({ text: `Not saved: ${(e as Error).message}` });
    }
  }, []);

  const saveNowRef = useRef(saveNow);
  saveNowRef.current = saveNow;

  const scheduleSave = (id: string) => {
    clearTimeout(timers.current.get(id));
    setSaveState("saving");
    timers.current.set(
      id,
      setTimeout(() => saveNow(id), SAVE_DELAY_MS),
    );
  };

  useEffect(() => {
    const flush = () => {
      for (const id of [...timers.current.keys()]) {
        clearTimeout(timers.current.get(id));
        saveNow(id, true);
      }
    };
    const onHide = () => document.visibilityState === "hidden" && flush();
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", flush);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", flush);
    };
  }, [saveNow]);

  const pushUndo = (o: Operation) => {
    const stack = undo.current.get(o.id) ?? [];
    stack.push(fieldsOf(o));
    if (stack.length > UNDO_LIMIT) stack.shift();
    undo.current.set(o.id, stack);
    bump((n) => n + 1);
  };

  const change = (id: string, next: OperationFields | ((f: OperationFields) => OperationFields)) => {
    const cur = opsRef.current?.find((o) => o.id === id);
    if (!cur) return;
    const fields = typeof next === "function" ? next(fieldsOf(cur)) : next;
    if (JSON.stringify(fields) === JSON.stringify(fieldsOf(cur))) return;
    pushUndo(cur);
    replaceOp({ ...cur, ...fields });
    scheduleSave(id);
  };

  const undoLast = (id: string) => {
    const stack = undo.current.get(id);
    const prev = stack?.pop();
    const cur = opsRef.current?.find((o) => o.id === id);
    if (!prev || !cur) return;
    bump((n) => n + 1);
    replaceOp({ ...cur, ...prev });
    scheduleSave(id);
  };

  // ---------- List ----------

  const groups = useMemo(() => {
    if (!ops) return [];
    const q = query.trim().toLowerCase();
    const shown = q ? ops.filter((o) => q.split(/\s+/).every((w) => searchText(o).includes(w))) : ops;
    const byRegion = new Map<string, Operation[]>();
    for (const o of [...shown].sort((a, b) => a.name.localeCompare(b.name))) byRegion.set(o.region, [...(byRegion.get(o.region) ?? []), o]);
    const order = (r: string) => (settings.groups.indexOf(r) === -1 ? 99 : settings.groups.indexOf(r));
    return [...byRegion.entries()].sort((a, b) => order(a[0]) - order(b[0]) || a[0].localeCompare(b[0]));
  }, [ops, query, settings.groups]);

  const create = async () => {
    if (!creating?.name.trim()) return;
    try {
      const r = await api<{ operation: Operation }>("/api/operations", { method: "POST", body: creating });
      replaceOp(r.operation);
      setCreating(null);
      go({ kind: "op", id: r.operation.id });
    } catch (e) {
      setToast({ text: (e as Error).message });
    }
  };

  // ---------- Claude ----------

  /** Blocks Claude just added or changed, highlighted on the page until the next change. */
  const [recent, setRecent] = useState<{ opId: string; ids: string[] } | null>(null);

  // ---------- Feedback ----------

  const addFeedback = async (text: string, priority: Priority = "P2") => {
    try {
      const r = await api<{ item: Feedback }>("/api/feedback", { method: "POST", body: { text, priority } });
      setFeedback((f) => (f ? [r.item, ...f] : f));
      setToast({ text: "Added to feedback" });
    } catch (e) {
      setToast({ text: (e as Error).message });
    }
  };
  const updateFeedback = (id: string, patch: { priority?: Priority; done?: boolean; text?: string }) => {
    setFeedback((f) =>
      f?.map((x) =>
        x.id === id
          ? { ...x, ...(patch.text !== undefined ? { text: patch.text } : {}), ...(patch.priority ? { priority: patch.priority } : {}), ...(patch.done !== undefined ? { doneAt: patch.done ? new Date().toISOString() : null } : {}) }
          : x,
      ) ?? null,
    );
    api(`/api/feedback/${id}`, { method: "PATCH", body: patch }).catch((e: Error) => setToast({ text: e.message }));
  };
  const deleteFeedback = (id: string) => {
    setFeedback((f) => f?.filter((x) => x.id !== id) ?? null);
    api(`/api/feedback/${id}`, { method: "DELETE" }).catch((e: Error) => setToast({ text: e.message }));
  };

  // ---------- Other ----------

  const removeById = async (id: string) => {
    const target = opsRef.current?.find((o) => o.id === id);
    clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    try {
      await api(`/api/operations/${id}`, { method: "DELETE" });
      setOps(opsRef.current?.filter((o) => o.id !== id) ?? null);
      setToast({ text: `Deleted ${target?.name ?? "the operation"}` });
      if (view?.kind === "op" && view.id === id) go(null);
    } catch (e) {
      setToast({ text: (e as Error).message });
    }
  };

  const remove = async () => {
    if (op) await removeById(op.id);
  };

  const setFilter = (k: keyof Filters, v: string) => {
    if (!op) return;
    setFilters((f) => {
      const next = { ...f, [k]: v };
      writeFilters(op.id, next);
      return next;
    });
  };

  const saveSettings = async (s: Settings) => {
    const r = await api<{ settings: Settings }>("/api/settings", { method: "PUT", body: s });
    setSettings(r.settings);
  };

  const opsList = useMemo(() => (ops ?? []).map((o) => ({ id: o.id, name: o.name })), [ops]);


  return (
    <div className="shell" data-drawer={drawer || undefined} data-sidebar={sidebarHidden ? "hidden" : undefined}>
      <aside className="sidebar">
        <SidePanel
          app="operations"
          newLabel="New operation"
          onNew={() => {
            setSidebarHidden(false);
            go(null);
            setCreating({ name: query.trim(), region: settings.groups[0] ?? "Other" });
          }}
          newSlot={
            creating && (
              <form
                className="new-op-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  create();
                }}
              >
                <input id="new-name" className="input" placeholder="Operation name" autoFocus value={creating.name} onChange={(e) => setCreating({ ...creating, name: e.target.value })} />
                <select id="new-region" className="select" value={creating.region} onChange={(e) => setCreating({ ...creating, region: e.target.value })}>
                  {settings.groups.map((r) => (
                    <option key={r}>{r}</option>
                  ))}
                </select>
                <div className="new-op-actions">
                  <button type="button" className="mono-btn" onClick={() => setCreating(null)}>
                    Cancel
                  </button>
                  <button className="mono-btn" data-primary="" disabled={!creating.name.trim()}>
                    Create
                  </button>
                </div>
              </form>
            )
          }
          searchId="search"
          searchPlaceholder="Search everything"
          query={query}
          onQuery={setQuery}
          listLabel="Operations"
          groups={groups.map(([region, list]) => ({
            key: region,
            label: region,
            rows: list.map((o) => ({ id: o.id, name: o.name, lines: [(query.trim() ? matchLine(o, query.trim()) : null) ?? o.subtitle] })),
          }))}
          empty={!ops && !loadError ? "Loading…" : (loadError ?? undefined)}
          selectedId={view?.kind === "op" ? view.id : null}
          onSelect={(id) => go({ kind: "op", id })}
          page={view?.kind === "feedback" || view?.kind === "settings" ? view.kind : null}
          links={[
            { id: "feedback", label: "Feedback", count: feedback?.filter((f) => f.priority === "P1" && !f.doneAt).length, urgent: true },
            { id: "settings", label: "Settings" },
            { id: "signout", label: "Sign out" },
          ]}
          onPage={(id) => (id === "signout" ? lock() : go({ kind: id as "feedback" | "settings" }))}
          onDelete={removeById}
          deletes="this operation and everything on its page"
        />
      </aside>

      <div className="scrim" onClick={() => view && setDrawer(false)} />

      <main className="main" ref={mainRef}>
        {view?.kind === "feedback" && <FeedbackView items={feedback} onAdd={addFeedback} onUpdate={updateFeedback} onDelete={deleteFeedback} onBack={back} />}

        {view?.kind === "settings" && (
          <SettingsView
            key={JSON.stringify(settings)}
            settings={settings}
            onSave={saveSettings}
            onLock={lock}
            onBack={back}
            mode={mode}
            onMode={setMode}
          />
        )}

        {view?.kind === "op" && !op && (
          <div className="home">
            <div>
              <button className="back" onClick={back}>
                ← Operations
              </button>
              <p className={ops ? "" : "reading"}>{ops ? "This operation isn't here any more." : "Loading…"}</p>
            </div>
          </div>
        )}

        {!view && <div className="home">Choose an operation, or add a learning and Claude will file it.</div>}

        {op && mode === "simple" && (
          <SimplePage
            op={op}
            consultants={op.content.consultants}
            groups={settings.groups}
            change={(next) => change(op.id, next)}
            saveState={saveState}
            canUndo={!!undo.current.get(op.id)?.length}
            onUndo={() => undoLast(op.id)}
            onDelete={remove}
            onBack={back}
            version={mode}
            onVersion={setMode}
          />
        )}

        {op && (
          <>
            {mode !== "simple" && (
            <OperationPage
              op={op}
              groups={settings.groups}
              operations={opsList}
              onSearch={focusSearch}
              version={mode}
              onVersion={setMode}
              
              filters={filters}
              setFilter={setFilter}
              tab={tab}
              setTab={setTab}
              change={(next) => change(op.id, next)}
              saveState={saveState}
              canUndo={!!undo.current.get(op.id)?.length}
              onUndo={() => undoLast(op.id)}
              onDelete={remove}
              onBack={back}
            />
            )}
          </>
        )}
      </main>

      {recent && view?.kind === "op" && view.id === recent.opId && recent.ids.length > 0 && (
        <style>
          {recent.ids
            .map((raw) => {
              const at = `:is(.op-editor, .snb) .bn-block-outer[data-id="${raw.replace(/[^\w-]/g, "")}"] > .bn-block`;
              return `${at} > .bn-block-content, ${at} > .bn-toggle-wrapper > .bn-toggle-slot > .bn-block-content`;
            })
            .join(",\n") + " { background: var(--claude-mark); border-radius: 4px; }"}
        </style>
      )}
      <Agent
        app="operations"
        recordWord="page"
        onScreen={view?.kind === "op" ? (() => { const o = ops?.find((x) => x.id === view.id); return o ? { id: o.id, label: o.name } : null; })() : null}
        starters={
          view?.kind === "op"
            ? ["What does this page still miss?", "Tidy the approach.", "Quiz me on this operation."]
            : ["Which operations use the Exeter stem?", "What do I do differently for Mako?", "Find my notes on revision hips."]
        }
        flush={async () => {
          for (const id of [...timers.current.keys()]) await saveNow(id);
        }}
        onChanged={async (id) => {
          const before = opsRef.current?.find((o) => o.id === id);
          const r = await api<{ operation: Operation }>(`/api/operations/${id}`).catch(() => null);
          if (!r) return;
          // Light up the lines the agent changed, as before.
          const old = new Map((before?.content.blocks ?? []).map((b) => [b.id, JSON.stringify(b)]));
          // And the note's blocks the agent changed or added.
          const flat = (l: NoteBlock[] = [], m = new Map<string, string>()) => {
            for (const b of l) {
              if (b.id) m.set(b.id, JSON.stringify({ ...b, children: undefined }));
              flat(b.children, m);
            }
            return m;
          };
          const oldNote = flat(before?.content.noteDoc?.blocks);
          const noteIds = [...flat(r.operation.content.noteDoc?.blocks)].filter(([k, v]) => oldNote.get(k) !== v).map(([k]) => k);
          setRecent({ opId: id, ids: [...r.operation.content.blocks.filter((b) => old.get(b.id) !== JSON.stringify(b)).map((b) => b.id), ...noteIds] });
          replaceOp(r.operation);
        }}
      />
      {toast && (
        <div className="toast" role="status">
          <span>{toast.text}</span>
          {toast.undoId && (
            <button
              className="mono-btn"
              onClick={() => {
                undoLast(toast.undoId!);
                setToast({ text: "Undone" });
              }}
            >
              Undo
            </button>
          )}
        </div>
      )}
    </div>
  );
}
