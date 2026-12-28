"use client";

/*
 * Study note (prototype, sn- prefix): one box that reads like an article and is always editable, with
 * Notion's ways of working. Hover a block for its handle: drag to move, click for the block menu (⌘/),
 * + to add a block below. Select text for the toolbar. Type / for any block. Block keys are in blocks.ts.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Highlight from "@tiptap/extension-highlight";
import { Details, DetailsContent, DetailsSummary } from "@tiptap/extension-details";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { Placeholder } from "@tiptap/extensions";
import { TableKit } from "@tiptap/extension-table";
import { TextSelection, type Transaction } from "@tiptap/pm/state";
import { DOMSerializer, type Node as PMNode } from "@tiptap/pm/model";
import { diffWords } from "@/shared/agent-types";
import {
  BlockKeys,
  ToggleState,
  indentStep,
  BlockSelection,
  Callout,
  Indent,
  TypedBlocks,
  blockAt,
  blockSelOf,
  plain,
  childPos,
  deleteRange,
  duplicateRange,
  groupAt,
  moveRange,
  turnIntoToggle,
  moveCurrent,
  selectedBlocks,
  exitGroup,
  setQuiet,
  setBlockSel,
  joinListsAround,
  blockKey,
  type Group,
  type BlockRef,
} from "./blocks";

export const COLOURS = [
  { id: "yellow", label: "Yellow" },
  { id: "green", label: "Green" },
  { id: "blue", label: "Blue" },
  { id: "red", label: "Red" },
] as const;
type Colour = (typeof COLOURS)[number]["id"];

type Range = { from: number; to: number };

/* ---------- Block types: the / menu and "Turn into" ---------- */

type Kind = { id: string; label: string; keys: string; glyph: string; run: (e: Editor) => boolean };
const KINDS: Kind[] = [
  { id: "text", label: "Text", keys: "⌘⌥0", glyph: "T", run: (e) => plain(e).setParagraph().run() },
  { id: "h1", label: "Heading 1", keys: "#", glyph: "H1", run: (e) => plain(e).setHeading({ level: 1 }).run() },
  { id: "h2", label: "Heading 2", keys: "##", glyph: "H2", run: (e) => plain(e).setHeading({ level: 2 }).run() },
  { id: "h3", label: "Heading 3", keys: "###", glyph: "H3", run: (e) => plain(e).setHeading({ level: 3 }).run() },
  { id: "todo", label: "To-do list", keys: "[]", glyph: "☐", run: (e) => plain(e).toggleTaskList().run() },
  { id: "list", label: "Bulleted list", keys: "-", glyph: "•", run: (e) => plain(e).toggleBulletList().run() },
  { id: "numbered", label: "Numbered list", keys: "1.", glyph: "1.", run: (e) => plain(e).toggleOrderedList().run() },
  { id: "toggle", label: "Toggle", keys: ">", glyph: "▸", run: (e) => e.isActive("details") || (plain(e).run(), turnIntoToggle(e)) },
  { id: "quote", label: "Quote", keys: '"', glyph: "“", run: (e) => plain(e).toggleBlockquote().run() },
  { id: "code", label: "Code", keys: "```", glyph: "</>", run: (e) => plain(e).setCodeBlock().run() },
  { id: "callout", label: "Callout", keys: "", glyph: "💡", run: (e) => e.chain().focus().toggleWrap("callout").run() },
];

type SlashItem = { id: string; label: string; keys: string; glyph?: string; colour?: Colour; run: (e: Editor, r: Range) => void };

const highlightBlock = (e: Editor, r: Range, color: Colour) =>
  e
    .chain()
    .focus()
    .deleteRange(r)
    .command(({ tr, state }) => {
      const $p = state.selection.$from;
      if ($p.end() > $p.start()) tr.addMark($p.start(), $p.end(), state.schema.marks.highlight.create({ color }));
      return true;
    })
    .setHighlight({ color })
    .run();

const SLASH: SlashItem[] = [
  ...KINDS.map((k) => ({ id: k.id, label: k.label, keys: k.keys, glyph: k.glyph, run: (e: Editor, r: Range) => void (e.chain().focus().deleteRange(r).run(), k.run(e)) })),
  { id: "table", label: "Table", keys: "", glyph: "▦", run: (e, r) => e.chain().focus().deleteRange(r).insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
  { id: "divider", label: "Divider", keys: "---", glyph: "—", run: (e, r) => e.chain().focus().deleteRange(r).setHorizontalRule().run() },
  ...COLOURS.map((c) => ({ id: c.id, label: `${c.label} highlight`, keys: "", colour: c.id, run: (e: Editor, r: Range) => highlightBlock(e, r, c.id) })),
];

/* ---------- Ask (mock AI) ---------- */

const ADVERBS = /\b(generally|typically|usually|approximately|in most cases|it is worth noting that|essentially|relatively|particularly)\b,?\s*/gi;
function mockAsk(text: string, instruction: string): { text: string; html: string } {
  const i = instruction.toLowerCase();
  const sentences = text.split(/(?<=[.;])\s+/).map((s) => s.trim()).filter(Boolean);
  if (/bullet|list|points/.test(i)) {
    const items = sentences.map((s) => s.replace(/[.;]$/, ""));
    return { text: items.map((s) => `• ${s}`).join("\n"), html: `<ul>${items.map((s) => `<li><p>${esc(s)}</p></li>`).join("")}</ul>` };
  }
  if (/expand|explain|more|why/.test(i)) {
    const extra = " In practice, this is what changes the decision in clinic, so it is worth knowing the numbers.";
    return { text: text + extra, html: `<p>${esc(text + extra)}</p>` };
  }
  let out = text.replace(/\s*\([^)]*\)/g, "").replace(ADVERBS, "").replace(/\s{2,}/g, " ").trim();
  if (out === text && sentences.length > 1) out = sentences[0];
  out = out.charAt(0).toUpperCase() + out.slice(1);
  return { text: out, html: `<p>${esc(out)}</p>` };
}
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/* ---------- Copy (formatted, for Epic and Word) ---------- */

const PASTE_COLOUR: Record<Colour, string> = { yellow: "#fff3a3", green: "#d4f0d9", red: "#f9d4d4", blue: "#d6e6fb" };
function copyHtml(html: string) {
  const el = document.createElement("div");
  el.innerHTML = html;
  el.querySelectorAll("mark").forEach((m) => {
    const c = (m.getAttribute("data-color") ?? "yellow") as Colour;
    m.setAttribute("style", `background-color:${PASTE_COLOUR[c] ?? PASTE_COLOUR.yellow}`);
  });
  el.querySelectorAll("strong").forEach((b) => b.setAttribute("style", "font-weight:bold"));
  el.querySelectorAll("em").forEach((b) => b.setAttribute("style", "font-style:italic"));
  el.setAttribute("style", "font-family:Arial;font-size:11pt;color:#000");
  el.contentEditable = "true";
  el.style.position = "fixed";
  el.style.left = "-9999px";
  document.body.appendChild(el);
  const range = document.createRange();
  range.selectNodeContents(el);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
  const ok = document.execCommand("copy");
  sel?.removeAllRanges();
  el.remove();
  return ok;
}

/* ---------- The box ---------- */

type Ask = { from: number; to: number; text: string; html: string; stage: "prompt" | "thinking" | "result"; instruction: string; result?: { text: string; html: string }; error?: string };
type Handle = { block: BlockRef; top: number; left: number };
type Menu = { block: BlockRef; x: number; y: number; query: string; index: number };
type Drag = { block: BlockRef; a: number; b: number; moved: boolean; x0: number; y0: number; xBase: number; startDoc: PMNode | null };

/** How far sideways to drag for one step of indent (into the toggle above), or out. */
const DRAG_STEP = 34;
type MenuItem = { id: string; label: string; section: string; keys?: string; glyph?: string; colour?: Colour | "none"; run: (b: BlockRef) => void };

/** The phone's bar above the keyboard: what Tab, ⌘⇧↑↓ and ⌘/ do on a computer. */
const PHONE_KEYS = [
  { id: "out", label: "Outdent", glyph: "⇤" },
  { id: "in", label: "Indent (into the toggle above)", glyph: "⇥" },
  { id: "up", label: "Move block up", glyph: "↑" },
  { id: "down", label: "Move block down", glyph: "↓" },
  { id: "menu", label: "Turn into, colour, duplicate, delete", glyph: "⋮⋮" },
  { id: "undo", label: "Undo", glyph: "↶" },
  { id: "done", label: "Done", glyph: "Done" },
] as const;

type TableBox = { pos: number; top: number; left: number; width: number; height: number };

/** Inside the paragraph of cell (r, c) of the table at pos. */
function cellPos(table: Editor["state"]["doc"], pos: number, r: number, c: number) {
  let p = pos + 1;
  for (let i = 0; i < r; i++) p += table.child(i).nodeSize;
  p += 1;
  const row = table.child(r);
  for (let j = 0; j < c; j++) p += row.child(j).nodeSize;
  return p + 2;
}

/** The block that starts at pos (pos is just before it). */
function refAt(doc: Editor["state"]["doc"], pos: number): BlockRef | null {
  const n = doc.nodeAt(pos);
  if (!n) return null;
  const b = blockAt(doc, n.isLeaf ? pos : pos + 1);
  return b && b.pos === pos ? b : null;
}

type Props = {
  html: string;
  onChange: (html: string) => void;
  label?: string;
  /** Rewrite a selected passage. Gets its HTML and the instruction; returns new HTML. Without it, Ask is a mock. */
  onAsk?: (html: string, instruction: string) => Promise<string>;
};

/** The HTML of part of the note. */
function sliceHtml(e: Editor, from: number, to: number) {
  const div = document.createElement("div");
  div.appendChild(DOMSerializer.fromSchema(e.schema).serializeFragment(e.state.doc.slice(from, to).content));
  return div.innerHTML;
}
const textOf = (html: string) => {
  const div = document.createElement("div");
  div.innerHTML = html.replace(/<\/(p|li|h[1-6]|summary|tr)>/g, "$&\n");
  return (div.textContent ?? "").replace(/\n{2,}/g, "\n").trim();
};

export default function StudyNote({ html, onChange, label, onAsk }: Props) {
  const lastEmitted = useRef(html);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const [focused, setFocused] = useState(false);
  const [kbBottom, setKbBottom] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  const [bar, setBar] = useState<{ x: number; y: number; below: boolean } | null>(null);
  const [slash, setSlash] = useState<{ range: Range; query: string; x: number; y: number; up?: boolean; index: number } | null>(null);
  const slashRef = useRef(slash);
  slashRef.current = slash;
  const dismissed = useRef<number | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [lastColour, setLastColour] = useState<Colour>("yellow");
  const lastColourRef = useRef(lastColour);
  lastColourRef.current = lastColour;
  const [copied, setCopied] = useState(false);
  const [handle, setHandle] = useState<Handle | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const [held, setHeld] = useState(false);
  const [tableSel, setTableSel] = useState<TableBox | null>(null);
  const [tableHover, setTableHover] = useState<TableBox | null>(null);
  const touch = useRef(false);
  const [, force] = useState(0);

  useEffect(() => {
    touch.current = matchMedia("(hover: none)").matches;
  }, []);

  const items = slash ? SLASH.filter((s) => `${s.id} ${s.label}`.toLowerCase().includes(slash.query.toLowerCase())) : [];
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({ link: { openOnClick: false } }),
      Highlight.configure({ multicolor: true }),
      Details.configure({ persist: true, HTMLAttributes: { class: "sn-details" } }),
      DetailsSummary,
      DetailsContent,
      TaskList,
      TaskItem.configure({ nested: true }),
      TableKit,
      Callout,
      Indent,
      TypedBlocks,
      ToggleState,
      BlockSelection,
      BlockKeys.configure({ lastColour: () => lastColourRef.current, onColour: (c) => setLastColour(c as Colour) }),
      Placeholder.configure({
        includeChildren: true,
        placeholder: ({ node }) => (node.type.name === "detailsSummary" ? "Toggle" : node.type.name === "heading" ? `Heading ${node.attrs.level}` : "Write, or type / for blocks"),
      }),
    ],
    content: html,
    editorProps: {
      attributes: { class: "sn-text", spellcheck: "true" },
      handleKeyDown: (view, event) => {
        if ((event.metaKey || event.ctrlKey) && event.key === "/") {
          const b = blockAt(view.state.doc, view.state.selection.from);
          if (b) openMenu(b);
          return true;
        }
        const s = slashRef.current;
        if (!s) return false;
        const list = itemsRef.current;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          const n = list.length || 1;
          setSlash({ ...s, index: (s.index + (event.key === "ArrowDown" ? 1 : -1) + n) % n });
          return true;
        }
        if (event.key === "Enter" || event.key === "Tab") {
          const item = list[s.index];
          if (!item) return false;
          choose(item, s.range);
          return true;
        }
        if (event.key === "Escape") {
          dismissed.current = s.range.from;
          setSlash(null);
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor: e }) => {
      // Hand the note over after a short pause, not on every key (phones, long notes).
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => {
        saveTimer.current = null;
        lastEmitted.current = e.getHTML();
        onChangeRef.current(lastEmitted.current);
      }, 400);
      if (!dragRef.current) setHandle(null);
      setTableHover(null);
      place(e);
    },
    onSelectionUpdate: ({ editor: e }) => place(e),
    onFocus: () => setFocused(true),
    onBlur: () =>
      setTimeout(() => {
        setFocused(!!editorRef.current?.isFocused);
        if (!wrap.current?.contains(document.activeElement)) {
          setBar(null);
          setSlash(null);
        }
      }, 150),
  });
  const editorRef = useRef<Editor | null>(null);
  editorRef.current = editor;

  // Opening or closing a toggle never focuses the note: on a phone that brought up the keyboard and jumped to the cursor.
  useEffect(() => {
    const root = wrap.current;
    if (!root || !editor) return;
    const button = (ev: Event) => {
      const t = ev.target as HTMLElement | null;
      const b = t?.closest?.(".sn-details > button") as HTMLElement | null;
      return b && editor.view.dom.contains(b) ? b : null;
    };
    const stop = (ev: Event) => {
      if (!button(ev)) return;
      ev.preventDefault();
      ev.stopPropagation();
    };
    const flip = (b: HTMLElement) => {
      const el = b.parentElement as HTMLElement;
      const { state, view } = editor;
      let at = -1;
      try {
        const $ = state.doc.resolve(view.posAtDOM(el, 0));
        for (let d = $.depth; d > 0; d--) if ($.node(d).type.name === "details" && view.nodeDOM($.before(d)) === el) at = $.before(d);
      } catch {
        /* not in the note */
      }
      const node = at >= 0 ? state.doc.nodeAt(at) : null;
      if (node) view.dispatch(state.tr.setNodeMarkup(at, undefined, { ...node.attrs, open: !node.attrs.open }).setMeta("addToHistory", false));
    };
    // A tap: handled on touchend, whose default (focus, the keyboard, the jump to the cursor) is cancelled.
    let touchAt: { x: number; y: number; b: HTMLElement } | null = null;
    let lastTouch = 0;
    const touchstart = (ev: TouchEvent) => {
      const b = button(ev);
      touchAt = b ? { x: ev.touches[0].clientX, y: ev.touches[0].clientY, b } : null;
      if (b) ev.stopPropagation(); // the editor never hears it
    };
    const touchend = (ev: TouchEvent) => {
      const t = touchAt;
      touchAt = null;
      if (!t) return;
      ev.stopPropagation();
      const c = ev.changedTouches[0];
      if (Math.hypot(c.clientX - t.x, c.clientY - t.y) > 10) return; // a scroll, not a tap
      ev.preventDefault();
      lastTouch = Date.now();
      flip(t.b);
    };
    const click = (ev: Event) => {
      const b = button(ev);
      if (!b) return;
      ev.preventDefault();
      ev.stopPropagation();
      if (Date.now() - lastTouch < 800) return; // already done by the tap
      flip(b);
    };
    root.addEventListener("touchstart", touchstart, { capture: true, passive: true });
    root.addEventListener("touchend", touchend, { capture: true, passive: false });
    root.addEventListener("pointerdown", stop, true);
    root.addEventListener("mousedown", stop, true);
    root.addEventListener("click", click, true);
    return () => {
      root.removeEventListener("pointerdown", stop, true);
      root.removeEventListener("mousedown", stop, true);
      root.removeEventListener("click", click, true);
      root.removeEventListener("touchstart", touchstart, true);
      root.removeEventListener("touchend", touchend, true);
    };
  }, [editor]);

  // While typing on a phone, the page's own bottom bar steps aside for the note's bar.
  useEffect(() => {
    if (!(focused && touch.current)) return;
    document.body.dataset.editing = "";
    return () => {
      delete document.body.dataset.editing;
    };
  }, [focused]);

  // The phone bar sits just above the keyboard.
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const fit = () => setKbBottom(Math.max(0, window.innerHeight - vv.height - vv.offsetTop));
    fit();
    vv.addEventListener("resize", fit);
    vv.addEventListener("scroll", fit);
    return () => {
      vv.removeEventListener("resize", fit);
      vv.removeEventListener("scroll", fit);
    };
  }, []);

  // Save what's typed when leaving.
  useEffect(
    () => () => {
      if (saveTimer.current && editor) {
        clearTimeout(saveTimer.current);
        onChangeRef.current(editor.getHTML());
      }
    },
    [editor],
  );

  // A change from elsewhere (Claude, Undo): show it, unless you're mid-typing (yours saves in a moment).
  useEffect(() => {
    if (!editor || html === lastEmitted.current || saveTimer.current || editor.view.composing) return;
    lastEmitted.current = html;
    editor.commands.setContent(html, { emitUpdate: false });
  }, [html, editor]);

  const rel = () => wrap.current?.getBoundingClientRect() ?? ({ left: 0, top: 0, width: 0 } as DOMRect);

  /** Where a table sits, for its + strips and bar. */
  const tableBox = (e: Editor, pos: number): TableBox | null => {
    const dom = e.view.nodeDOM(pos) as HTMLElement | null;
    const t = (dom?.querySelector?.("table") as HTMLElement | null) ?? dom;
    if (!t?.getBoundingClientRect) return null;
    const r = t.getBoundingClientRect();
    const box = rel();
    return { pos, top: r.top - box.top, left: r.left - box.left, width: r.width, height: r.height };
  };
  const tableAround = (e: Editor) => {
    const { $from } = e.state.selection;
    for (let d = $from.depth; d > 0; d--) if ($from.node(d).type.name === "table") return $from.before(d);
    return null;
  };

  /** Where a block's handle goes: left of its first line. */
  const handleFor = (e: Editor, b: BlockRef): Handle | null => {
    const dom = e.view.nodeDOM(b.pos) as HTMLElement | null;
    if (!dom || !dom.getBoundingClientRect) return null;
    const box = rel();
    const first = dom.matches("p,h1,h2,h3,pre,hr") ? dom : ((dom.querySelector("p,h1,h2,h3,summary,pre,th") as HTMLElement | null) ?? dom);
    const fr = first.getBoundingClientRect();
    const lh = parseFloat(getComputedStyle(first).lineHeight) || 26;
    const item = b.node.type.name === "listItem" || b.node.type.name === "taskItem";
    const width = touch.current ? 26 : 50; // phones show only the grip
    const left = Math.max(0, dom.getBoundingClientRect().left - box.left - (item ? 22 : 0) - width);
    return { block: b, left, top: fr.top - box.top + Math.min(lh, fr.height || lh) / 2 - 12 };
  };

  const place = useCallback((e: Editor) => {
    const { state, view } = e;
    const tp = tableAround(e);
    setTableSel(tp === null ? null : tableBox(e, tp));
    if (blockSelOf(state)) {
      setBar(null);
      setSlash(null);
      return;
    }
    const { from, to, empty, $from } = state.selection;
    const box = rel();
    if (touch.current) {
      const b = blockAt(state.doc, from);
      if (b) setHandle(handleFor(e, b));
    }
    if (empty) {
      const before = $from.parent.textBetween(0, $from.parentOffset, undefined, "\ufffc");
      const m = before.match(/(?:^|\s)\/(\w{0,20})$/);
      const start = m ? from - m[1].length - 1 : -1;
      if (m && dismissed.current !== start) {
        const c = view.coordsAtPos(from);
        const up = c.bottom + 330 > window.innerHeight && c.top > 340;
        setSlash((old) => ({ range: { from: start, to: from }, query: m[1], x: c.left - box.left, y: up ? c.top - box.top - 6 : c.bottom - box.top + 6, up, index: old && old.range.from === start && old.query === m[1] ? old.index : 0 }));
      } else {
        setSlash(null);
        if (!m) dismissed.current = null;
      }
      setBar(null);
      return;
    }
    setSlash(null);
    const kind = state.selection.constructor.name;
    if (kind === "CellSelection" || kind === "NodeSelection") return setBar(null);
    const a = view.coordsAtPos(from);
    const b = view.coordsAtPos(to);
    const below = a.top - box.top < 56;
    const x = Math.max(8, Math.min((Math.min(a.left, b.left) + Math.max(a.right, b.right)) / 2 - box.left, (box.width || 600) - 8));
    setBar({ x, y: below ? b.bottom - box.top + 8 : a.top - box.top - 8, below });
    force((n) => n + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const choose = (item: SlashItem, range: Range) => {
    const ed = editorRef.current;
    if (!ed) return;
    setSlash(null);
    item.run(ed, range);
    if (item.colour) setLastColour(item.colour);
  };

  // Outside changes (e.g. Reset) replace the text.
  useEffect(() => {
    if (editor && !editor.isFocused && editor.getHTML() !== html) editor.commands.setContent(html, { emitUpdate: false });
  }, [editor, html]);

  /* ----- Hover handle ----- */

  const onMouseMove = (ev: React.MouseEvent) => {
    const e = editorRef.current;
    if (!e || dragRef.current || menu) return;
    if ((ev.target as HTMLElement).closest?.(".sn-tablestrip, .sn-tablebar")) return;
    {
      const t = (ev.target as HTMLElement).closest?.("table") as HTMLElement | null;
      if (t && e.view.dom.contains(t)) {
        try {
          const $ = e.state.doc.resolve(e.view.posAtDOM(t, 0));
          for (let d = $.depth; d > 0; d--)
            if ($.node(d).type.name === "table") {
              const pos = $.before(d);
              if (tableHover?.pos !== pos) setTableHover(tableBox(e, pos));
              break;
            }
        } catch {
          /* not in the document */
        }
      } else if (tableHover) setTableHover(null);
    }
    if (touch.current) return;
    const root = e.view.dom as HTMLElement;
    const r = root.getBoundingClientRect();
    if (ev.clientY < r.top || ev.clientY > r.bottom) return;
    const x = Math.min(Math.max(ev.clientX, r.left + 4), r.right - 4);
    const hit = document.elementFromPoint(x, ev.clientY) as HTMLElement | null;
    if (!hit || !root.contains(hit) || hit === root) return;
    let el: HTMLElement | null = null;
    for (let n: HTMLElement | null = hit; n && n !== root; n = n.parentElement) {
      if (n.tagName === "LI" || n.parentElement === root || n.parentElement?.matches('[data-type="detailsContent"], .sn-callout')) {
        el = n;
        break;
      }
    }
    if (!el) return;
    if (handle && (e.view.nodeDOM(handle.block.pos) as HTMLElement | null) === el) return;
    let p: number;
    try {
      p = e.view.posAtDOM(el, 0);
    } catch {
      return;
    }
    for (const c of [p, p - 1, p + 1]) {
      const b = blockAt(e.state.doc, c);
      if (b && e.view.nodeDOM(b.pos) === el) return setHandle(handleFor(e, b));
    }
  };

  const addBelow = () => {
    const e = editorRef.current;
    if (!e || !handle) return;
    const n = e.state.doc.nodeAt(handle.block.pos);
    if (!n) return;
    const end = handle.block.pos + n.nodeSize;
    const item = n.type.name === "listItem" || n.type.name === "taskItem";
    const para = { type: "paragraph", content: [{ type: "text", text: "/" }] };
    e.chain()
      .focus()
      .insertContentAt(end, item ? { type: n.type.name, content: [para] } : para)
      .setTextSelection(end + (item ? 3 : 2))
      .run();
  };

  const onGripDown = (ev: React.PointerEvent) => {
    const e = editorRef.current;
    if (!e || !handle) return;
    ev.preventDefault();
    (ev.currentTarget as Element).setPointerCapture(ev.pointerId);
    const b = refAt(e.state.doc, handle.block.pos) ?? handle.block;
    let a = b.index;
    let c = b.index;
    const sel = blockSelOf(e.state);
    if (sel && sel.start === b.group.start) {
      const [x, y] = sel.anchor <= sel.head ? [sel.anchor, sel.head] : [sel.head, sel.anchor];
      if (b.index >= x && b.index <= y) [a, c] = [x, y];
    }
    dragRef.current = { block: b, a, b: c, moved: false, x0: ev.clientX, y0: ev.clientY, xBase: ev.clientX, startDoc: null };
    setHeld(true);
  };

  /** The selected block(s) as a ref, for the handle. */
  const selRef = (e: Editor): BlockRef | null => {
    const r = selectedBlocks(e.state);
    if (!r) return null;
    return { group: r.g, index: r.a, pos: childPos(r.g, r.a), node: r.g.node.child(r.a) };
  };
  /** Select the block that starts at pos, and the n after it. */
  const selectAt = (e: Editor, tr: Transaction, pos: number, n: number) => {
    const $ = tr.doc.resolve(pos);
    const start = $.depth ? $.start() : 0;
    const index = $.index();
    setBlockSel(e.view, { start, anchor: index, head: index + n }, tr);
  };
  const rectOf = (e: Editor, g: Group, i: number) => (e.view.nodeDOM(childPos(g, i)) as HTMLElement | null)?.getBoundingClientRect?.() ?? null;

  // The block itself moves through the note as you drag: up and down between blocks, out at the edge of a
  // toggle or list, and sideways for one step of indent (into the toggle above when there is one).
  const onGripMove = (ev: React.PointerEvent) => {
    const e = editorRef.current;
    const d = dragRef.current;
    if (!e || !d) return;
    if (!d.moved) {
      if (Math.hypot(ev.clientX - d.x0, ev.clientY - d.y0) < 5) return;
      d.moved = true;
      d.startDoc = e.state.doc;
      setQuiet(true);
      setBlockSel(e.view, { start: d.block.group.start, anchor: d.a, head: d.b });
      setBar(null);
      wrap.current?.setAttribute("data-dragging", "");
    }
    const y = ev.clientY;
    for (let i = 0; i < 40; i++) {
      const r = selectedBlocks(e.state);
      if (!r) break;
      const { g, a, b } = r;
      const count = g.node.childCount;
      const n = b - a;
      // A whole list (one point, or all of them) moves as the list.
      if (a === 0 && b === count - 1 && g.start && /List$/.test(g.node.type.name)) {
        const $ = e.state.doc.resolve(g.start);
        if (["doc", "detailsContent", "callout"].includes($.node($.depth - 1).type.name)) {
          const tr = e.state.tr;
          selectAt(e, tr, $.before($.depth), 0);
          continue;
        }
      }
      const prev = a > 0 ? rectOf(e, g, a - 1) : null;
      const next = b < count - 1 ? rectOf(e, g, b + 1) : null;
      const first = rectOf(e, g, a);
      const last = rectOf(e, g, b);
      const tr = e.state.tr;
      if (prev && y < prev.top + prev.height / 2) {
        const f = moveRange(tr, g, a, b, a - 1);
        if (f === null) break;
        setBlockSel(e.view, { start: g.start, anchor: f, head: f + n }, tr);
      } else if (next && y > next.top + next.height / 2) {
        const f = moveRange(tr, g, a, b, b + 2);
        if (f === null) break;
        setBlockSel(e.view, { start: g.start, anchor: f, head: f + n }, tr);
      } else if (a === 0 && first && y < first.top - 8 && g.start) {
        const at = exitGroup(tr, g, a, b, -1);
        if (at === null) break;
        selectAt(e, tr, /List$/.test(g.node.type.name) && !(a === 0 && b === count - 1) ? at + 1 : at, n);
      } else if (b === count - 1 && last && y > last.bottom + 8 && g.start) {
        const at = exitGroup(tr, g, a, b, 1);
        if (at === null) break;
        selectAt(e, tr, /List$/.test(g.node.type.name) && !(a === 0 && b === count - 1) ? at + 1 : at, n);
      } else break;
    }
    // Sideways: one block at a time.
    const r = selectedBlocks(e.state);
    const dx = ev.clientX - d.xBase;
    if (r && r.a === r.b && Math.abs(dx) >= DRAG_STEP) {
      const by = dx > 0 ? 1 : -1;
      d.xBase += by * DRAG_STEP;
      const tr = e.state.tr;
      tr.setSelection(TextSelection.near(tr.doc.resolve(childPos(r.g, r.a) + 1)));
      e.view.dispatch(tr);
      indentStep(e, by);
      const b = blockAt(e.state.doc, e.state.selection.from);
      if (b) setBlockSel(e.view, { start: b.group.start, anchor: b.index, head: b.index });
    }
    const ref = selRef(e);
    if (ref) setHandle(handleFor(e, ref));
    if (ev.clientY < 70) window.scrollBy(0, -14);
    else if (ev.clientY > window.innerHeight - 70) window.scrollBy(0, 14);
  };

  /** Drop (or cancel): the whole drag becomes one Undo step. */
  const finishDrag = (menuIfClick: boolean) => {
    const e = editorRef.current;
    const d = dragRef.current;
    dragRef.current = null;
    setHeld(false);
    setQuiet(false);
    wrap.current?.removeAttribute("data-dragging");
    if (!e || !d) return;
    if (!d.moved) {
      if (menuIfClick) openMenu(d.block);
      return;
    }
    const r = selectedBlocks(e.state);
    const at = r ? childPos(r.g, r.a) : e.state.selection.from;
    const final = e.state.doc;
    if (d.startDoc && !d.startDoc.eq(final)) {
      setQuiet(true);
      e.view.dispatch(e.state.tr.replaceWith(0, e.state.doc.content.size, d.startDoc.content));
      setQuiet(false);
      const tr = e.state.tr.replaceWith(0, e.state.doc.content.size, final.content);
      // Dropped next to a list of the same kind: one list again.
      const node = tr.doc.nodeAt(at);
      const listPos = node && /List$/.test(node.type.name) ? at : r && /List$/.test(r.g.node.type.name) ? r.g.start - 1 : null;
      if (listPos !== null) joinListsAround(tr, listPos);
      tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(tr.mapping.map(at) + 1, tr.doc.content.size))));
      e.view.dispatch(tr.setMeta(blockKey, null));
    } else setBlockSel(e.view, null);
    if (!touch.current) e.commands.focus();
  };
  const onGripUp = () => finishDrag(true);

  /* ----- Block menu (⌘/ or click the handle) ----- */

  const openMenu = (b: BlockRef) => {
    const e = editorRef.current;
    if (!e) return;
    const h = handleFor(e, b);
    setBar(null);
    setSlash(null);
    setMenu({ block: b, x: Math.max(0, (h?.left ?? 0) + 4), y: (h?.top ?? 0) + 28, query: "", index: 0 });
  };

  const selectBlock = (e: Editor, b: BlockRef) => {
    const tr = e.state.tr;
    const end = b.pos + b.node.nodeSize;
    try {
      tr.setSelection(TextSelection.between(tr.doc.resolve(b.pos + 1), tr.doc.resolve(end - 1)));
    } catch {
      tr.setSelection(TextSelection.near(tr.doc.resolve(b.pos)));
    }
    e.view.dispatch(tr);
  };

  const MENU: MenuItem[] = [
    ...KINDS.map((k) => ({
      id: k.id,
      label: k.label,
      section: "Turn into",
      keys: k.keys,
      glyph: k.glyph,
      run: (b: BlockRef) => {
        const e = editorRef.current!;
        selectBlock(e, b);
        k.run(e);
      },
    })),
    ...[...COLOURS, { id: "none" as const, label: "No" }].map((c) => ({
      id: `colour-${c.id}`,
      label: `${c.label} colour`,
      section: "Colour",
      colour: c.id,
      run: (b: BlockRef) => {
        const e = editorRef.current!;
        const tr = e.state.tr;
        const mark = e.schema.marks.highlight;
        if (c.id === "none") tr.removeMark(b.pos, b.pos + b.node.nodeSize, mark);
        else {
          tr.addMark(b.pos, b.pos + b.node.nodeSize, mark.create({ color: c.id }));
          setLastColour(c.id);
        }
        e.view.dispatch(tr);
      },
    })),
    {
      id: "duplicate",
      label: "Duplicate",
      section: "Actions",
      keys: "⌘D",
      run: (b) => {
        const e = editorRef.current!;
        const tr = e.state.tr;
        duplicateRange(tr, b.group, b.index, b.index);
        e.view.dispatch(tr);
      },
    },
    ...([
      ["up", "Move up", "⌘⇧↑", -1],
      ["down", "Move down", "⌘⇧↓", 1],
    ] as const).map(([id, label, keys, dir]) => ({
      id: `move-${id}`,
      label,
      section: "Actions",
      keys,
      run: (b: BlockRef) => {
        const e = editorRef.current!;
        const tr = e.state.tr;
        if (moveRange(tr, b.group, b.index, b.index, dir < 0 ? b.index - 1 : b.index + 2) !== null) e.view.dispatch(tr);
      },
    })),
    {
      id: "delete",
      label: "Delete",
      section: "Actions",
      keys: "Del",
      run: (b) => {
        const e = editorRef.current!;
        const tr = e.state.tr;
        const at = deleteRange(tr, b.group, b.index, b.index);
        tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(at, tr.doc.content.size))));
        e.view.dispatch(tr);
      },
    },
  ];
  const menuItems = menu ? MENU.filter((m) => `${m.section} ${m.label}`.toLowerCase().includes(menu.query.toLowerCase())) : [];

  const runMenu = (item: MenuItem) => {
    const e = editorRef.current;
    if (!e || !menu) return;
    const b = refAt(e.state.doc, menu.block.pos) ?? menu.block;
    setMenu(null);
    setHandle(null);
    e.commands.focus();
    item.run(b);
  };

  /* ----- Tables ----- */

  const addAtEnd = (pos: number, what: "row" | "column") => {
    const e = editorRef.current;
    const t = e?.state.doc.nodeAt(pos);
    if (!e || !t || t.type.name !== "table") return;
    const at = what === "row" ? cellPos(t, pos, t.childCount - 1, 0) : cellPos(t, pos, 0, t.child(0).childCount - 1);
    const c = e.chain().focus().setTextSelection(at);
    (what === "row" ? c.addRowAfter() : c.addColumnAfter()).run();
  };
  type Chain = ReturnType<Editor["chain"]>;
  const TABLE_TOOLS: { label: string; title: string; run: (c: Chain) => Chain; danger?: boolean; gap?: boolean }[] = [
    { label: "Row above", title: "Add a row above", run: (c) => c.addRowBefore() },
    { label: "Row below", title: "Add a row below (Tab in the last cell does it too)", run: (c) => c.addRowAfter() },
    { label: "Column left", title: "Add a column to the left", run: (c) => c.addColumnBefore() },
    { label: "Column right", title: "Add a column to the right", run: (c) => c.addColumnAfter() },
    { label: "Header", title: "Header row on or off", run: (c) => c.toggleHeaderRow(), gap: true },
    { label: "Delete row", title: "Delete this row", run: (c) => c.deleteRow(), danger: true, gap: true },
    { label: "Delete column", title: "Delete this column", run: (c) => c.deleteColumn(), danger: true },
    { label: "Delete table", title: "Delete the table", run: (c) => c.deleteTable(), danger: true },
  ];
  const strips = tableSel ?? tableHover;

  /* ----- Toolbar actions ----- */

  const colour = (c: Colour) => {
    if (!editor) return;
    setLastColour(c);
    if (editor.isActive("highlight", { color: c })) editor.chain().focus().unsetHighlight().run();
    else editor.chain().focus().setHighlight({ color: c }).run();
  };

  const startAsk = () => {
    if (!editor) return;
    const { from, to } = editor.state.selection;
    setAsk({ from, to, text: editor.state.doc.textBetween(from, to, "\n"), html: sliceHtml(editor, from, to), stage: "prompt", instruction: "" });
  };
  const runAsk = (instruction: string) => {
    if (!ask) return;
    const asked = ask;
    setAsk({ ...asked, instruction, stage: "thinking", error: undefined });
    const done = (result: { text: string; html: string }) => setAsk((a) => (a && a.from === asked.from ? { ...a, stage: "result", result } : a));
    if (!onAsk) {
      setTimeout(() => done(mockAsk(asked.text, instruction)), 700);
      return;
    }
    onAsk(asked.html, instruction).then(
      (out) => done({ html: out, text: textOf(out) }),
      (err: unknown) => setAsk((a) => (a && a.from === asked.from ? { ...a, stage: "prompt", error: err instanceof Error ? err.message : "That didn't work. Try again." } : a)),
    );
  };
  const accept = () => {
    if (!editor || !ask?.result) return;
    editor.chain().focus().insertContentAt({ from: ask.from, to: ask.to }, ask.result.html).run();
    setAsk(null);
  };

  const copy = () => {
    if (!editor) return;
    if (copyHtml(editor.getHTML())) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    }
  };

  const askPos =
    ask && editor
      ? (() => {
          const box = rel();
          try {
            const c = editor.view.coordsAtPos(Math.min(ask.to, editor.state.doc.content.size));
            return { x: Math.max(0, Math.min(c.left - box.left - 40, (box.width || 600) - 380)), y: c.bottom - box.top + 10 };
          } catch {
            return { x: 0, y: 0 };
          }
        })()
      : null;

  let lastSection = "";

  return (
    <div className="sn" ref={wrap} onMouseMove={onMouseMove} onMouseLeave={() => !dragRef.current && !menu && !touch.current && setHandle(null)}>
      <div className="sn-head">
        {label ? <span className="label">{label}</span> : <span />}
        <button type="button" className="sn-copy" data-state={copied ? "done" : undefined} onClick={copy} title="Copy (keeps bold and highlights)" aria-label="Copy">
          {copied ? (
            <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
          ) : (
            <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden><rect x="8.5" y="8.5" width="11" height="11" rx="2" /><path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5" /></svg>
          )}
        </button>
      </div>

      <EditorContent editor={editor} />

      {editor && focused && touch.current && (
        <div className="sn-keys" style={{ bottom: kbBottom }} role="toolbar" aria-label="Block" onPointerDown={(e) => e.preventDefault()} onMouseDown={(e) => e.preventDefault()}>
          {PHONE_KEYS.map((k) => (
            <button
              key={k.label}
              type="button"
              aria-label={k.label}
              title={k.label}
              onClick={() => {
                if (k.id === "done") return editor.commands.blur();
                if (k.id === "menu") {
                  const b = blockAt(editor.state.doc, editor.state.selection.from);
                  return b && openMenu(b);
                }
                if (k.id === "out" || k.id === "in") return indentStep(editor, k.id === "in" ? 1 : -1);
                if (k.id === "up" || k.id === "down") return moveCurrent(editor, k.id === "down" ? 1 : -1);
                if (k.id === "undo") return editor.chain().undo().run();
              }}
            >
              {k.glyph}
            </button>
          ))}
        </div>
      )}

      {handle && (
        <div className="sn-handle" data-held={held || undefined} style={{ left: handle.left, top: handle.top }} onMouseDown={(e) => e.preventDefault()}>
          {!touch.current && <button type="button" className="sn-add" onClick={addBelow} title="Add a block below" aria-label="Add a block below">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden><path d="M12 5v14M5 12h14" /></svg>
          </button>}
          <button
            type="button"
            className="sn-grip"
            title="Drag to move · click for options (⌘/)"
            aria-label="Move or change this block"
            onPointerDown={onGripDown}
            onPointerMove={onGripMove}
            onPointerUp={onGripUp}
            onPointerCancel={() => finishDrag(false)}
          >
            <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden>
              {[6, 12, 18].map((y) => (
                <g key={y}><circle cx="9" cy={y} r="1.6" /><circle cx="15" cy={y} r="1.6" /></g>
              ))}
            </svg>
          </button>
        </div>
      )}

      {strips && !dragRef.current && (
        <>
          <button type="button" className="sn-tablestrip" data-dir="row" style={{ left: strips.left, top: strips.top + strips.height + 3, width: strips.width }} onMouseDown={(e) => e.preventDefault()} onClick={() => addAtEnd(strips.pos, "row")} title="Add a row" aria-label="Add a row">+</button>
          <button type="button" className="sn-tablestrip" data-dir="col" style={{ left: strips.left + strips.width + 3, top: strips.top, height: strips.height }} onMouseDown={(e) => e.preventDefault()} onClick={() => addAtEnd(strips.pos, "column")} title="Add a column" aria-label="Add a column">+</button>
        </>
      )}

      {editor && tableSel && !bar && !menu && (
        <div className="sn-tablebar" style={{ left: tableSel.left, top: tableSel.top + tableSel.height + 26 }} onMouseDown={(e) => e.preventDefault()}>
          {TABLE_TOOLS.map((t) => (
            <span key={t.label} className="sn-tablebar-item">
              {t.gap && <span className="sn-sep" />}
              <button type="button" data-danger={t.danger || undefined} title={t.title} onClick={() => t.run(editor.chain().focus()).run()}>{t.label}</button>
            </span>
          ))}
        </div>
      )}


      {menu && (
        <div className="sn-menu" style={{ left: menu.x, top: menu.y }}>
          <input
            autoFocus
            className="sn-menu-search"
            placeholder="Search actions…"
            value={menu.query}
            onChange={(e) => setMenu({ ...menu, query: e.target.value, index: 0 })}
            onBlur={() => setTimeout(() => setMenu((m) => (m && !wrap.current?.querySelector(".sn-menu")?.contains(document.activeElement) ? null : m)), 120)}
            onKeyDown={(e) => {
              const n = menuItems.length || 1;
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                setMenu({ ...menu, index: (menu.index + (e.key === "ArrowDown" ? 1 : -1) + n) % n });
              } else if (e.key === "Enter") {
                e.preventDefault();
                const it = menuItems[menu.index];
                if (it) runMenu(it);
              } else if (e.key === "Escape") {
                e.preventDefault();
                setMenu(null);
                editorRef.current?.commands.focus();
              }
            }}
          />
          <div className="sn-menu-list" onMouseDown={(e) => e.preventDefault()}>
            {menuItems.length === 0 && <p className="sn-slash-none">No match</p>}
            {menuItems.map((it, i) => {
              const head = it.section !== lastSection ? (lastSection = it.section) : null;
              return (
                <div key={it.id}>
                  {head && <p className="sn-menu-section">{head}</p>}
                  <button type="button" className="sn-slash-item" data-on={i === menu.index || undefined} data-danger={it.id === "delete" || undefined} onMouseEnter={() => setMenu({ ...menu, index: i })} onClick={() => runMenu(it)}>
                    {it.colour ? <span className="sn-dot" data-color={it.colour} /> : <span className="sn-slash-glyph">{it.glyph ?? "·"}</span>}
                    <span className="sn-slash-label">{it.label}</span>
                    <span className="sn-slash-keys">{it.keys}</span>
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {editor && bar && !ask && !menu && (
        <div className="sn-bar" data-below={bar.below || undefined} style={{ left: bar.x, top: bar.y }} onMouseDown={(e) => e.preventDefault()}>
          <button type="button" className="sn-b" data-on={editor.isActive("bold") || undefined} onClick={() => editor.chain().focus().toggleBold().run()} title="Bold (⌘B)">B</button>
          <button type="button" className="sn-i" data-on={editor.isActive("italic") || undefined} onClick={() => editor.chain().focus().toggleItalic().run()} title="Italic (⌘I)">I</button>
          <button type="button" className="sn-u" data-on={editor.isActive("underline") || undefined} onClick={() => editor.chain().focus().toggleUnderline().run()} title="Underline (⌘U)">U</button>
          <span className="sn-sep" />
          {COLOURS.map((c) => (
            <button key={c.id} type="button" className="sn-dot" data-color={c.id} data-on={editor.isActive("highlight", { color: c.id }) || undefined} onClick={() => colour(c.id)} title={`${c.label} highlight (⌘⌥${c.label[0]})`} aria-label={`${c.label} highlight`} />
          ))}
          <button type="button" className="sn-x" onClick={() => editor.chain().focus().unsetHighlight().run()} title="Remove highlight" aria-label="Remove highlight">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden><circle cx="12" cy="12" r="7.5" /><path d="M6.7 17.3L17.3 6.7" /></svg>
          </button>
          <span className="sn-sep" />
          <button type="button" data-on={editor.isActive("heading", { level: 2 }) || undefined} onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()} title="Heading (⌘⌥2)">H</button>
          <button type="button" data-on={editor.isActive("bulletList") || undefined} onClick={() => editor.chain().focus().toggleBulletList().run()} title="Bulleted list (⌘⌥5)">•</button>
          <span className="sn-sep" />
          <button type="button" className="sn-ask" onClick={startAsk} title="Ask Claude to change this">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden><path d="M12 2.5l1.9 5.6 5.6 1.9-5.6 1.9L12 17.5l-1.9-5.6L4.5 10l5.6-1.9z" /></svg>
            Ask
          </button>
        </div>
      )}

      {editor && slash && (
        <div className="sn-slash" data-up={slash.up || undefined} style={{ left: slash.x, top: slash.y }} onMouseDown={(e) => e.preventDefault()} role="listbox">
          {items.length === 0 ? (
            <p className="sn-slash-none">No match</p>
          ) : (
            items.map((it, i) => (
              <button key={it.id} type="button" role="option" aria-selected={i === slash.index} className="sn-slash-item" data-on={i === slash.index || undefined} onMouseEnter={() => setSlash({ ...slash, index: i })} onClick={() => choose(it, slash.range)}>
                {it.colour ? <span className="sn-dot" data-color={it.colour} /> : <span className="sn-slash-glyph">{it.glyph}</span>}
                <span className="sn-slash-label">{it.label}</span>
                <span className="sn-slash-keys">{it.keys}</span>
              </button>
            ))
          )}
        </div>
      )}

      {ask && askPos && (
        <div className="sn-askcard" style={{ left: askPos.x, top: askPos.y }}>
          {ask.stage === "prompt" && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const v = new FormData(e.currentTarget).get("q")?.toString().trim();
                if (v) runAsk(v);
              }}
            >
              {ask.error && <p className="sn-askerror">{ask.error}</p>}
              <input name="q" autoFocus defaultValue={ask.error ? ask.instruction : ""} placeholder="What should change? e.g. simplify" className="sn-askinput" onKeyDown={(e) => e.key === "Escape" && setAsk(null)} />
              <div className="sn-askchips">
                {["Simplify", "Bullet points", "Explain more"].map((q) => (
                  <button key={q} type="button" onClick={() => runAsk(q)}>{q}</button>
                ))}
                <button type="button" className="sn-askcancel" onClick={() => setAsk(null)}>Cancel</button>
              </div>
            </form>
          )}
          {ask.stage === "thinking" && <p className="sn-askwait">Working on “{ask.instruction}”…</p>}
          {ask.stage === "result" && ask.result && (
            <>
              <p className="sn-askdiff">
                {diffWords(ask.text, ask.result.text).map((p, i) => (p.ins ? <ins key={i}>{p.ins}</ins> : p.del ? <del key={i}>{p.del}</del> : <span key={i}>{p.same}</span>))}
              </p>
              <div className="sn-askchips">
                <button type="button" className="sn-accept" onClick={accept}>Accept</button>
                <button type="button" onClick={() => setAsk(null)}>Reject</button>
                <button type="button" onClick={() => setAsk({ ...ask, stage: "prompt", result: undefined })}>Try again</button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
