"use client";

/**
 * The side panel shared by Theatres, On Call, Clinic and Operations. Canonical copy in Theatres
 * (shared/); scripts/sync-theme.sh copies it to the other apps. Styles: shared/side-panel.css.
 *
 * From the top: the app's name (which switches app), the one New action, search, the grouped list
 * (every group folds: today and later open, past days folded, as you leave them on this device), and the links at the foot (three, the rest behind
 * More). Each row has a grip on its left: click it for the row's options, or hold and drag it to move
 * the row within its group (the order is kept on this device). Right-click, or a long press on a
 * phone, also opens the options. Keys: Cmd/Ctrl+K search, Cmd/Ctrl+N new; in the list, ↑↓ move
 * through it and Backspace or Delete asks to delete the open row.
 *
 * The app keeps its own <aside> and layout; this fills it.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { lineText, PATIENT_LINES, type PatientCore, type PatientLine } from "./patient";

export type PanelApp = "theatres" | "oncall" | "clinic" | "operations";

/** The four apps, in the switcher's order. */
export const PANEL_APPS: { id: PanelApp; name: string; url: string }[] = [
  { id: "theatres", name: "Theatres", url: "https://theatres14.vercel.app" },
  { id: "oncall", name: "On Call", url: "https://oncall14.vercel.app" },
  { id: "clinic", name: "Clinic", url: "https://clinic14.vercel.app" },
  { id: "operations", name: "Operations", url: "https://operations14.vercel.app" },
];

export type PanelRow = {
  id: string;
  name: string;
  /** The lines under the name: the first in plain text, the second in mono. Ignored when `patient` is given. */
  lines?: (string | null | undefined)[];
  /** A patient row: its lines are the ones chosen in Settings (see PatientLinesSetting). */
  patient?: PatientCore;
  /** Why it needs you: shows the rose dot. */
  needs?: string | null;
  /** Shown in place of the name while the row is still being prepared, e.g. "Reading…". */
  busy?: string | null;
  /** Extra text search should match, e.g. an NHS number that isn't on screen. */
  search?: string;
};

export type PanelGroup = {
  /** Stable key: the drag order is kept under it. */
  key: string;
  label: string;
  rows: PanelRow[];
  /** Today stands out; past groups fold into Earlier. Left out for lists that aren't by day. */
  when?: "today" | "past";
};

export type PanelLink = {
  id: string;
  label: string;
  count?: number;
  /** A count that needs you: rose, as a P1 chip. */
  urgent?: boolean;
};

type Props = {
  app: PanelApp;
  /** e.g. "New patient". */
  newLabel: string;
  onNew: () => void;
  /** The New page is open. */
  newActive?: boolean;
  /** Shown in place of the New button, e.g. a small form. */
  newSlot?: ReactNode;
  searchPlaceholder: string;
  /** An id for the search box, for an app that focuses it itself. */
  searchId?: string;
  /** Search the app does itself (it filters `groups`); otherwise the panel matches names and lines. */
  query?: string;
  onQuery?: (q: string) => void;
  /** Names the list for screen readers, e.g. "Patients". */
  listLabel: string;
  groups: PanelGroup[];
  /** Shown when there's nothing to list and no search, e.g. "Loading…". */
  empty?: ReactNode;
  selectedId: string | null;
  onSelect: (id: string) => void;
  /** The foot link that's open, if any. */
  page: string | null;
  links: PanelLink[];
  onPage: (id: string) => void;
  onArchive?: (id: string) => void;
  onDelete?: (id: string) => void;
  /** What Delete removes, e.g. "the patient, their boxes, photos and notes". */
  deletes?: string;
  /** For patient rows: the lines shown until changed in Settings. */
  defaultLines?: PatientLines;
};

export default function SidePanel(props: Props) {
  const { app, groups: given, selectedId, page, onSelect } = props;
  const [ownQuery, setOwnQuery] = useState("");
  const query = props.query ?? ownQuery;
  const setQuery = props.onQuery ?? setOwnQuery;
  const [switcher, setSwitcher] = useState(false);
  const [switcherShown, switcherClosing] = useExit(switcher || null);
  const [folds, setFold] = useFolds(app);
  const [menu, setMenu] = useState<MenuState>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [order, setOrder] = useOrder(app);
  const [lines] = usePatientLines(app, props.defaultLines);
  const searchRef = useRef<HTMLInputElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const drag = useRef<Drag | null>(null);
  const tops = useRef(new Map<string, number>());
  const lastQuery = useRef("");

  // Rows in the order you left them, with their lines, filtered by the search.
  const q = props.onQuery ? "" : query.trim().toLowerCase();
  const groups = useMemo(
    () =>
      given
        .map((g) => {
          const rows = ordered(g.rows, order[g.key]).map((r) => withLines(r, lines));
          return {
            ...g,
            rows: rows.filter((r) => !q || [r.name, ...(r.lines ?? []), r.search].join(" ").toLowerCase().includes(q)),
          };
        })
        .filter((g) => g.rows.length > 0),
    [given, order, lines, q],
  );
  // Every group folds. Unless you've set it, today and later start open and past days folded.
  // While searching, everything that matches is shown; so is the group with the open row.
  const forcedOpen = (g: PanelGroup) => !!query.trim() || g.rows.some((r) => r.id === selectedId);
  const isOpen = (g: PanelGroup) => forcedOpen(g) || (folds[g.key] ?? g.when !== "past");
  const visible = groups.filter(isOpen).flatMap((g) => g.rows);

  // Keys, wherever the focus is, unless you're typing.
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    const mod = e.metaKey || e.ctrlKey;
    const target = e.target as HTMLElement | null;
    const typing = target?.closest?.("input, textarea, select, [contenteditable='true']");
    // ↑↓ and Backspace act on the list only while you're in it, so the page keeps its own keys.
    const inList = !!target?.closest?.(".sp-groups");
    if (mod && !e.shiftKey && e.key.toLowerCase() === "k") {
      e.preventDefault();
      searchRef.current?.focus();
      searchRef.current?.select();
    } else if (mod && !e.shiftKey && e.key.toLowerCase() === "n") {
      e.preventDefault();
      props.onNew();
    } else if (inList && !typing && !mod && !e.altKey && (e.key === "ArrowDown" || e.key === "ArrowUp") && visible.length) {
      e.preventDefault();
      const i = visible.findIndex((r) => r.id === selectedId);
      const next = visible[e.key === "ArrowDown" ? Math.min(visible.length - 1, i + 1) : Math.max(0, i < 0 ? 0 : i - 1)];
      setMenu(null);
      onSelect(next.id);
      requestAnimationFrame(() => navRef.current?.querySelector<HTMLElement>(`.sp-item[data-id="${next.id}"] .sp-row`)?.focus());
    } else if (inList && !typing && !mod && (e.key === "Backspace" || e.key === "Delete") && selectedId && !page && props.onDelete) {
      if (!visible.some((r) => r.id === selectedId)) return;
      e.preventDefault();
      setMenu({ id: selectedId, confirm: true });
    }
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);

  // Rows glide to their new places when the list reorders or a row leaves (not while searching).
  useLayoutEffect(() => {
    const items = navRef.current?.querySelectorAll<HTMLElement>(".sp-item") ?? [];
    const animate = query === lastQuery.current && !reducedMotion();
    lastQuery.current = query;
    const next = new Map<string, number>();
    items.forEach((el) => {
      const id = el.dataset.id!;
      const top = el.offsetTop;
      next.set(id, top);
      const d = drag.current;
      if (d?.id === id) {
        // The row being dragged stays under the pointer wherever the list puts it.
        el.style.transform = `translateY(${d.dy - (top - d.startTop)}px)`;
        return;
      }
      const before = tops.current.get(id);
      if (animate && before !== undefined && before !== top) {
        el.getAnimations().forEach((a) => a.cancel());
        el.animate([{ transform: `translateY(${before - top}px)` }, { transform: "none" }], {
          duration: 180,
          easing: "cubic-bezier(0.2, 0, 0, 1)",
        });
      }
    });
    tops.current = next;
  });

  const group = (g: PanelGroup) => {
    const open = isOpen(g);
    return (
    <section key={g.key} className="sp-group" data-open={open || undefined}>
      <h2 className="sp-group-head">
        <button
          type="button"
          className="sp-group-toggle"
          aria-expanded={open}
          onClick={() => setFold(g.key, !open)}
          disabled={forcedOpen(g)}
        >
          <Icon name="chevron" size={13} />
          <span className="label sp-group-label" data-today={g.when === "today" || undefined}>
            {g.label}
          </span>
          <span className="sp-group-count">{g.rows.length}</span>
        </button>
      </h2>
      {open && (
      <ul>
        {g.rows.map((r) => (
          <Row
            key={r.id}
            row={r}
            selected={r.id === selectedId && !page}
            menu={menu?.id === r.id ? menu : null}
            dragging={dragging === r.id}
            drag={drag}
            deletes={props.deletes}
            onSelect={() => {
              setMenu(null);
              onSelect(r.id);
            }}
            onMenu={(open) => setMenu(open ? { id: r.id, confirm: false } : null)}
            onDrag={setDragging}
            onMove={(ids) => setOrder(g.key, ids)}
            onArchive={
              props.onArchive &&
              (() => {
                setMenu(null);
                props.onArchive!(r.id);
              })
            }
            onDelete={
              props.onDelete &&
              (() => {
                setMenu(null);
                props.onDelete!(r.id);
              })
            }
          />
        ))}
      </ul>
      )}
    </section>
    );
  };

  const here = PANEL_APPS.find((a) => a.id === app)!;

  return (
    <div className="sp" data-dragging={dragging ? "" : undefined}>
      <div className="sp-head">
        <button
          type="button"
          className="sp-switch"
          aria-haspopup="menu"
          aria-expanded={switcher}
          onClick={() => setSwitcher((o) => !o)}
        >
          {here.name}
          <Icon name="chevron" size={13} />
        </button>
        {switcherShown && (
          <Popover className="sp-pop" closing={switcherClosing} onClose={() => setSwitcher(false)} ignore=".sp-switch">
            {PANEL_APPS.map((a) => (
              <button
                key={a.id}
                type="button"
                role="menuitem"
                className="sp-menu-item"
                onClick={() => {
                  setSwitcher(false);
                  if (a.id !== app) window.location.assign(a.url);
                }}
              >
                <span>{a.name}</span>
                {a.id === app && <Icon name="check" />}
              </button>
            ))}
          </Popover>
        )}
      </div>

      {props.newSlot ?? (
        <button type="button" className="sp-new" data-active={(props.newActive && !page) || undefined} onClick={props.onNew}>
          <span className="sp-plus" aria-hidden>
            +
          </span>
          {props.newLabel}
        </button>
      )}

      <div className="sp-search">
        <Icon name="search" />
        <input
          ref={searchRef}
          id={props.searchId}
          type="search"
          aria-label="Search"
          placeholder={props.searchPlaceholder}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setQuery("");
              e.currentTarget.blur();
            }
          }}
          autoComplete="off"
          spellCheck={false}
        />
        {query && (
          <span className="sp-search-hint" aria-hidden>
            Esc
          </span>
        )}
      </div>

      <nav ref={navRef} className="sp-groups" aria-label={props.listLabel}>
        {groups.length === 0 && (
          <div className="sp-empty">{query.trim() ? "Nothing matches." : (props.empty ?? `No ${props.listLabel.toLowerCase()} yet.`)}</div>
        )}
        {groups.map(group)}
      </nav>

      <Foot links={props.links} page={page} onPage={props.onPage} />
    </div>
  );
}

// ---------- One row ----------

/** Which row's options are open, and whether Delete is already asking to confirm. */
type MenuState = { id: string; confirm: boolean } | null;

type Drag = { id: string; startTop: number; dy: number };

function Row({
  row,
  selected,
  menu,
  dragging,
  drag,
  deletes,
  onSelect,
  onMenu,
  onDrag,
  onMove,
  onArchive,
  onDelete,
}: {
  row: PanelRow;
  selected: boolean;
  menu: MenuState;
  dragging: boolean;
  drag: React.MutableRefObject<Drag | null>;
  deletes?: string;
  onSelect: () => void;
  onMenu: (open: boolean) => void;
  onDrag: (id: string | null) => void;
  onMove: (ids: string[]) => void;
  onArchive?: () => void;
  onDelete?: () => void;
}) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressed = useRef(false);
  const rowRef = useRef<HTMLButtonElement>(null);
  const [menuShown, menuClosing] = useExit(menu);
  const hasMenu = !!(onArchive || onDelete);

  useEffect(() => {
    if (selected) rowRef.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const cancelPress = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };

  // The grip: a click opens the options; a hold and drag moves the row within its group.
  // The row's element moves as the list reorders, so the drag follows the pointer on the window.
  const gripDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const li = e.currentTarget.closest<HTMLElement>(".sp-item")!;
    const startY = e.clientY;
    const startTop = li.offsetTop;
    const wasOpen = !!menu;
    let moved = false;

    const move = (ev: PointerEvent) => {
      const dy = ev.clientY - startY;
      if (!moved) {
        if (Math.abs(dy) < 5) return;
        moved = true;
        onMenu(false);
        onDrag(row.id);
      }
      drag.current = { id: row.id, startTop, dy };
      li.style.transform = `translateY(${dy - (li.offsetTop - startTop)}px)`;
      const items = [...li.parentElement!.children] as HTMLElement[];
      const i = items.indexOf(li);
      const centre = startTop + dy + li.offsetHeight / 2;
      const mid = (el: HTMLElement) => el.offsetTop + el.offsetHeight / 2;
      const ids = items.map((el) => el.dataset.id!);
      if (items[i - 1] && centre < mid(items[i - 1])) {
        [ids[i - 1], ids[i]] = [ids[i], ids[i - 1]];
        onMove(ids);
      } else if (items[i + 1] && centre > mid(items[i + 1])) {
        [ids[i + 1], ids[i]] = [ids[i], ids[i + 1]];
        onMove(ids);
      }
    };

    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      if (!moved) return hasMenu && onMenu(!wasOpen);
      // Settle into its place.
      const from = li.style.transform;
      li.style.transform = "";
      drag.current = null;
      if (from && !reducedMotion()) {
        li.animate([{ transform: from }, { transform: "none" }], { duration: 160, easing: "cubic-bezier(0.2, 0, 0, 1)" });
      }
      onDrag(null);
    };

    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  const [first, second] = row.lines ?? [];

  return (
    <li
      className="sp-item"
      data-id={row.id}
      data-selected={selected || undefined}
      data-menu={menu ? "" : undefined}
      data-dragging={dragging || undefined}
    >
      <button
        type="button"
        className="sp-grip"
        aria-label={hasMenu ? `Options for ${row.name}, or drag to move` : `Drag to move ${row.name}`}
        aria-expanded={hasMenu ? !!menu : undefined}
        onPointerDown={gripDown}
        onKeyDown={(e) => {
          if (hasMenu && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            onMenu(!menu);
          }
        }}
      >
        <Icon name="grip" size={16} />
      </button>
      <button
        ref={rowRef}
        type="button"
        className="sp-row"
        aria-current={selected || undefined}
        onClick={() => {
          // The tap that ends a long press only opens the options.
          if (longPressed.current) {
            longPressed.current = false;
            return;
          }
          onSelect();
        }}
        onContextMenu={(e) => {
          if (!hasMenu) return;
          e.preventDefault();
          onMenu(true);
        }}
        onPointerDown={(e) => {
          if (e.pointerType === "mouse" || !hasMenu) return;
          cancelPress();
          timer.current = setTimeout(() => {
            longPressed.current = true;
            navigator.vibrate?.(10);
            onMenu(true);
          }, 450);
        }}
        onPointerUp={cancelPress}
        onPointerLeave={cancelPress}
        onPointerCancel={cancelPress}
      >
        <span className="sp-name">
          {row.busy ? <span className="sp-busy">{row.busy}</span> : <span>{row.name}</span>}
          {row.needs && <span className="sp-needs-dot" title={row.needs} aria-label={`Needs you: ${row.needs}`} />}
        </span>
        {first && <span className="sp-line">{first}</span>}
        {second && <span className="sp-line sp-line-mono">{second}</span>}
      </button>
      {menuShown && (
        <RowMenu
          key={String(menuShown.confirm)}
          name={row.name}
          confirm={menuShown.confirm}
          closing={menuClosing}
          deletes={deletes}
          onClose={() => onMenu(false)}
          onArchive={onArchive}
          onDelete={onDelete}
        />
      )}
    </li>
  );
}

/** A row's options. Delete asks once more before it happens. */
function RowMenu({
  name,
  confirm: startConfirmed,
  closing,
  deletes,
  onClose,
  onArchive,
  onDelete,
}: {
  name: string;
  confirm: boolean;
  closing: boolean;
  deletes?: string;
  onClose: () => void;
  onArchive?: () => void;
  onDelete?: () => void;
}) {
  const [confirm, setConfirm] = useState(startConfirmed && !!onDelete);
  return (
    <Popover className="sp-menu" closing={closing} onClose={onClose} ignore=".sp-grip">
      {onArchive && (
        <button type="button" role="menuitem" className="sp-menu-item" onClick={onArchive}>
          <span>Archive</span>
        </button>
      )}
      {onDelete && (
        <button
          type="button"
          role="menuitem"
          className="sp-menu-item sp-danger"
          data-confirm={confirm || undefined}
          autoFocus={startConfirmed}
          onClick={() => (confirm ? onDelete() : setConfirm(true))}
        >
          <span>{confirm ? "Confirm delete" : "Delete"}</span>
        </button>
      )}
      {confirm && (
        <p className="sp-menu-note">
          Deletes {deletes ?? name}. This can&rsquo;t be undone.
        </p>
      )}
    </Popover>
  );
}

// ---------- The foot ----------

/** How many links the foot shows before More. */
const FOOT_SHOWN = 3;

/**
 * The links at the foot: the first three, in order of importance, and the rest behind More, which
 * opens upwards. A hidden link that needs you puts a rose dot on More.
 */
function Foot({ links, page, onPage }: { links: PanelLink[]; page: string | null; onPage: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(localStorage.getItem("sp-foot-open") === "1"), []);
  const toggle = () =>
    setOpen((o) => {
      localStorage.setItem("sp-foot-open", o ? "0" : "1");
      return !o;
    });

  const shown = links.slice(0, FOOT_SHOWN);
  const rest = links.slice(FOOT_SHOWN);
  // The page you're on is never hidden.
  const expanded = open || rest.some((l) => l.id === page);
  const urgent = rest.some((l) => l.urgent && l.count);

  if (links.length === 0) return null;

  const link = (f: PanelLink) => (
    <button
      key={f.id}
      type="button"
      className="sp-link"
      data-active={page === f.id || undefined}
      tabIndex={rest.includes(f) && !expanded ? -1 : undefined}
      onClick={() => onPage(f.id)}
    >
      <span>{f.label}</span>
      {f.count ? (
        f.urgent ? (
          <span className="priority" data-priority="P1">
            {f.count}
          </span>
        ) : (
          <span className="sp-count">{f.count}</span>
        )
      ) : null}
    </button>
  );

  return (
    <div className="sp-foot">
      {rest.length > 0 && (
        <div className="sp-foot-more" data-open={expanded || undefined} aria-hidden={!expanded}>
          <div>{rest.map(link)}</div>
        </div>
      )}
      {shown.map(link)}
      {rest.length > 0 && (
        <button type="button" className="sp-foot-toggle" aria-expanded={expanded} onClick={toggle} disabled={expanded && !open}>
          <span className="label">{expanded ? "Less" : "More"}</span>
          {!expanded && urgent && <span className="sp-needs-dot" aria-label="Something here needs you" />}
          <Icon name="chevron" size={13} />
        </button>
      )}
    </div>
  );
}

// ---------- What a patient row shows (Settings) ----------

/** The lines under a patient's name: the first, and an optional second. */
export type PatientLines = [PatientLine, PatientLine | null];

const LINES_KEY = "sp-lines";
const LINES_EVENT = "sp-lines";

/** The lines chosen for this app's patient rows, kept on this device. */
export function usePatientLines(app: PanelApp, fallback?: PatientLines): [PatientLines | undefined, (l: PatientLines) => void] {
  const [chosen, setChosen] = useState<PatientLines | undefined>(undefined);
  useEffect(() => {
    const read = () => {
      try {
        setChosen(JSON.parse(localStorage.getItem(LINES_KEY) ?? "{}")[app]);
      } catch {
        setChosen(undefined);
      }
    };
    read();
    window.addEventListener(LINES_EVENT, read);
    return () => window.removeEventListener(LINES_EVENT, read);
  }, [app]);
  const set = useCallback(
    (l: PatientLines) => {
      let all: Record<string, PatientLines> = {};
      try {
        all = JSON.parse(localStorage.getItem(LINES_KEY) ?? "{}");
      } catch {}
      localStorage.setItem(LINES_KEY, JSON.stringify({ ...all, [app]: l }));
      window.dispatchEvent(new Event(LINES_EVENT));
    },
    [app],
  );
  return [chosen ?? fallback, set];
}

/** Settings: what a patient row shows under the name. */
export function PatientLinesSetting({ app, defaults }: { app: PanelApp; defaults: PatientLines }) {
  const [lines = defaults, setLines] = usePatientLines(app, defaults);
  return (
    <div className="sp-lines-setting">
      <LineChoice title="Under the name" value={lines[0]} onChange={(v) => setLines([v ?? lines[0], lines[1]])} />
      <LineChoice title="Below that" value={lines[1]} allowNone onChange={(v) => setLines([lines[0], v])} />
    </div>
  );
}

function LineChoice({
  title,
  value,
  allowNone,
  onChange,
}: {
  title: string;
  value: PatientLine | null;
  allowNone?: boolean;
  onChange: (v: PatientLine | null) => void;
}) {
  const options: [PatientLine | null, string][] = [
    ...(Object.entries(PATIENT_LINES) as [PatientLine, string][]),
    ...(allowNone ? ([[null, "Nothing"]] as [null, string][]) : []),
  ];
  return (
    <div className="sp-line-choice">
      <p className="sp-line-title">{title}</p>
      <div className="sp-chips" role="radiogroup" aria-label={title}>
        {options.map(([v, label]) => (
          <button key={label} type="button" role="radio" aria-checked={value === v} onClick={() => onChange(v)}>
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}

function withLines(r: PanelRow, lines: PatientLines | undefined): PanelRow {
  if (!r.patient || !lines) return r;
  return { ...r, lines: [lineText(r.patient, lines[0]), lines[1] ? lineText(r.patient, lines[1]) : null] };
}

// ---------- Small pieces ----------

/** Rows moved by hand, per group, kept on this device. */
/** Which groups you've opened or folded, kept on this device per app. */
function useFolds(app: PanelApp): [Record<string, boolean>, (group: string, open: boolean) => void] {
  const key = `sp-folds:${app}`;
  const [folds, setFolds] = useState<Record<string, boolean>>({});
  useEffect(() => {
    try {
      setFolds(JSON.parse(localStorage.getItem(key) ?? "{}"));
    } catch {}
  }, [key]);
  const set = useCallback(
    (group: string, open: boolean) =>
      setFolds((prev) => {
        const next = { ...prev, [group]: open };
        try {
          localStorage.setItem(key, JSON.stringify(next));
        } catch {}
        return next;
      }),
    [key],
  );
  return [folds, set];
}

function useOrder(app: PanelApp): [Record<string, string[]>, (group: string, ids: string[]) => void] {
  const key = `sp-order:${app}`;
  const [order, setOrderState] = useState<Record<string, string[]>>({});
  useEffect(() => {
    try {
      setOrderState(JSON.parse(localStorage.getItem(key) ?? "{}"));
    } catch {}
  }, [key]);
  const set = useCallback(
    (group: string, ids: string[]) =>
      setOrderState((o) => {
        const next = { ...o, [group]: ids };
        localStorage.setItem(key, JSON.stringify(next));
        return next;
      }),
    [key],
  );
  return [order, set];
}

/** The rows you've moved keep their places; new rows stay where the app put them. */
function ordered(rows: PanelRow[], ids: string[] | undefined): PanelRow[] {
  if (!ids) return rows;
  const rank = new Map(ids.map((id, i) => [id, i]));
  const known = rows.filter((r) => rank.has(r.id)).sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
  let k = 0;
  return rows.map((r) => (rank.has(r.id) ? known[k++] : r));
}

/** A small menu that closes on Escape or a tap anywhere else. */
function Popover({
  className,
  closing,
  onClose,
  ignore,
  children,
}: {
  className: string;
  closing: boolean;
  onClose: () => void;
  ignore: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const away = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      if (!ref.current?.contains(t) && !t.closest(ignore)) close.current();
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && close.current();
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [ignore]);
  return (
    <div ref={ref} className={className} role="menu" data-closing={closing || undefined}>
      {children}
    </div>
  );
}

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Keeps the last value on screen a moment after it goes, so a menu can fade out. */
function useExit<T>(value: T | null, ms = 120): [T | null, boolean] {
  const [kept, setKept] = useState<T | null>(value);
  useEffect(() => {
    if (value) return setKept(value);
    const t = setTimeout(() => setKept(null), reducedMotion() ? 0 : ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return [value ?? kept, !value && !!kept];
}

const ICONS = {
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4",
  grip: "M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01",
  chevron: "M7 10l5 5 5-5",
  check: "M5 12l5 5 9-10",
} as const;

/** Fine line icons, on a 24 grid with a 1.6 stroke, in the text colour. */
function Icon({ name, size = 16 }: { name: keyof typeof ICONS; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === "grip" ? 2.6 : 1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d={ICONS[name]} />
    </svg>
  );
}
