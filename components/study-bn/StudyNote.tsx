"use client";

/*
 * The study note on BlockNote (a Notion-style editor), with our own pieces on top:
 * four highlight colours and ⌘⌥Y/G/B/R, Notion's keys, a callout, Ask with Accept / Reject,
 * a formatted copy, and the phone bar. BlockNote does the blocks, drag, nesting, / menu and tables.
 */

import "@blocknote/mantine/style.css";
import { BlockNoteSchema, createExtension, createHeadingBlockSpec, defaultBlockSpecs, filterSuggestionItems, insertOrUpdateBlockForSlashMenu, type BlockNoteEditor } from "@blocknote/core";
import { SideMenuExtension, SuggestionMenu } from "@blocknote/core/extensions";
import { BlockNoteView } from "@blocknote/mantine";
import {
  BasicTextStyleButton,
  BlockColorsItem,
  BlockTypeSelect,
  CreateLinkButton,
  DragHandleMenu,
  FormattingToolbar,
  FormattingToolbarController,
  NestBlockButton,
  UnnestBlockButton,
  RemoveBlockItem,
  SideMenu,
  SideMenuController,
  SuggestionMenuController,
  createReactBlockSpec,
  getDefaultReactSlashMenuItems,
  useBlockNoteEditor,
  useComponentsContext,
  useCreateBlockNote,
  useEditorState,
  useExtensionState,
} from "@blocknote/react";
import { Extension as TiptapExtension } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { diffWords } from "@/shared/agent-types";
import { blocksToHtml, noteSig, type NoteBlock, type NoteDoc } from "@/lib/note-blocks";
import { htmlToBlocks } from "./convert";

/** A phone or tablet: no hover, or a finger as the main pointer (some Android phones say they can hover). */
const TOUCH = "(hover: none), (pointer: coarse)";

type AnyEditor = BlockNoteEditor<any, any, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export type BNBlock = { id: string; type: string; props?: Record<string, unknown>; content?: unknown; children?: BNBlock[] };

export const COLOURS = [
  { id: "yellow", label: "Yellow", key: "Y" },
  { id: "green", label: "Green", key: "G" },
  { id: "blue", label: "Blue", key: "B" },
  { id: "red", label: "Red", key: "R" },
] as const;
type Colour = (typeof COLOURS)[number]["id"];

/* ---------- Blocks ---------- */

/** A callout: a tinted box with a bulb, for things to remember. */
const callout = createReactBlockSpec(
  { type: "callout", propSchema: {}, content: "inline" },
  {
    render: ({ contentRef }) => (
      <div className="snb-callout">
        <span className="snb-callout-icon" contentEditable={false} aria-hidden>
          💡
        </span>
        <div className="snb-callout-text" ref={contentRef} />
      </div>
    ),
  },
);

const { paragraph, bulletListItem, numberedListItem, checkListItem, toggleListItem, quote, codeBlock, divider, table } = defaultBlockSpecs;

const schema = BlockNoteSchema.create({
  blockSpecs: {
    paragraph,
    heading: createHeadingBlockSpec({ levels: [1, 2, 3] }),
    bulletListItem,
    numberedListItem,
    checkListItem,
    toggleListItem,
    quote,
    codeBlock,
    divider,
    table,
    callout: callout(),
  },
});

/* ---------- Notion's keys (from Operations' editor), and ours ---------- */

type Hooks = {
  picked: string[];
  anchor: string | null;
  setPicked: (ids: string[]) => void;
  openMenu: (id: string) => void;
  lastColour: Colour;
  setLastColour: (c: Colour) => void;
};
const hooks = new WeakMap<object, Hooks>();

/** Notion's ⌘⌥0–8 block types. */
const TYPE_KEYS: [string, Record<string, unknown>?][] = [
  ["paragraph"],
  ["heading", { level: 1 }],
  ["heading", { level: 2 }],
  ["heading", { level: 3 }],
  ["checkListItem"],
  ["bulletListItem"],
  ["numberedListItem"],
  ["toggleListItem"],
  ["codeBlock"],
];

/** The blocks a command acts on: the picked ones, else those the selection spans, else the cursor's. */
function targets(editor: AnyEditor): string[] {
  const h = hooks.get(editor);
  if (h?.picked.length) return h.picked;
  const sel = editor.getSelection()?.blocks;
  return sel?.length ? sel.map((b) => b.id) : [editor.getTextCursorPosition().block.id];
}

/** Blocks on screen, top to bottom (closed toggles hide their children). */
function shownOrder(editor: AnyEditor): string[] {
  const root = editor.domElement;
  if (!root) return [];
  return [...root.querySelectorAll<HTMLElement>(".bn-block-outer[data-id]")].filter((el) => el.offsetParent !== null).map((el) => el.dataset.id!);
}

function toggleButton(editor: AnyEditor, id: string) {
  return editor.domElement?.querySelector<HTMLButtonElement>(`.bn-block-outer[data-id="${CSS.escape(id)}"] > .bn-block > .bn-toggle-wrapper > .bn-toggle-button`);
}

const stripIds = (b: BNBlock): Omit<BNBlock, "id"> => ({ type: b.type, props: b.props, content: b.content, children: (b.children ?? []).map((c) => stripIds(c) as BNBlock) });

function duplicateBlocks(editor: AnyEditor, ids: string[]) {
  const blocks = ids.map((id) => editor.getBlock(id)).filter(Boolean) as unknown as BNBlock[];
  if (!blocks.length) return;
  editor.insertBlocks(blocks.map((b) => stripIds(b)) as never, blocks[blocks.length - 1].id, "after");
}

/** ⌘⏎: tick the to-do, or open / close the toggle. */
function modEnter(editor: AnyEditor): boolean {
  const b = editor.getTextCursorPosition().block;
  if (b.type === "checkListItem") {
    editor.updateBlock(b, { props: { checked: !(b.props as { checked?: boolean }).checked } } as never);
    return true;
  }
  const btn = toggleButton(editor, b.id);
  if (!btn) return false;
  btn.click();
  return true;
}

/** ⌘⌥T: open every toggle, or close them all if they're all open. */
function toggleAll(editor: AnyEditor): boolean {
  const buttons = [...(editor.domElement?.querySelectorAll<HTMLButtonElement>(".bn-toggle-button") ?? [])];
  const closed = buttons.filter((b) => b.getAttribute("aria-expanded") !== "true");
  (closed.length ? closed : buttons).forEach((b) => b.click());
  return true;
}

/**
 * ⌘⌥Y/G/B/R: highlight the selection; with nothing selected, the whole line. Again takes it off.
 * (BlockNote's background colour style, drawn in our see-through highlighter colours.)
 */
export function highlight(editor: AnyEditor, c: Colour) {
  hooks.get(editor)?.setLastColour(c);
  const sel = editor.prosemirrorState.selection;
  if (!sel.empty) {
    if (editor.getActiveStyles().backgroundColor === c) editor.removeStyles({ backgroundColor: c } as never);
    else editor.addStyles({ backgroundColor: c } as never);
    return true;
  }
  editor.transact((tr) => {
    const { $from } = tr.selection;
    const from = $from.start();
    const to = $from.end();
    const mark = tr.doc.type.schema.marks.backgroundColor;
    if (!mark || to <= from) return;
    let all = true;
    tr.doc.nodesBetween(from, to, (n) => {
      if (n.isText && !n.marks.some((m) => m.type === mark && m.attrs.stringValue === c)) all = false;
    });
    tr.removeMark(from, to, mark);
    if (!all) tr.addMark(from, to, mark.create({ stringValue: c }));
  });
  return true;
}

function extendPick(editor: AnyEditor, by: number): boolean {
  const h = hooks.get(editor);
  if (!h?.picked.length || !h.anchor) return false;
  const order = shownOrder(editor);
  const head = h.picked[0] === h.anchor ? h.picked[h.picked.length - 1] : h.picked[0];
  const next = order[Math.max(0, Math.min(order.length - 1, order.indexOf(head) + by))];
  const [a, b] = [order.indexOf(h.anchor), order.indexOf(next)].sort((x, y) => x - y);
  h.setPicked(order.slice(a, b + 1));
  return true;
}

function removePicked(editor: AnyEditor): boolean {
  const h = hooks.get(editor);
  if (!h?.picked.length) return false;
  editor.removeBlocks(h.picked);
  h.setPicked([]);
  return true;
}

/** Tab / ⇧Tab with blocks picked: each moves in or out one level, its children with it. */
function shiftPicked(editor: AnyEditor, by: 1 | -1): boolean {
  const h = hooks.get(editor);
  if (!h || !h.picked.length) return false;
  const picked = new Set(h.picked);
  const tops = h.picked.filter((id) => {
    const parent = editor.getParentBlock(id);
    return !parent || !picked.has(parent.id);
  });
  const blocks = tops.map((id) => editor.getBlock(id)).filter(Boolean) as unknown as BNBlock[];
  if (!blocks.length) return true;
  editor.transact(() => {
    if (by === 1) {
      const prev = editor.getPrevBlock(blocks[0].id);
      if (!prev) return;
      editor.removeBlocks(blocks.map((b) => b.id));
      const host = editor.getBlock(prev.id) as unknown as BNBlock;
      editor.updateBlock(prev.id, { children: [...(host.children ?? []), ...blocks] } as never);
    } else {
      const parent = editor.getParentBlock(blocks[0].id);
      if (!parent) return;
      editor.removeBlocks(blocks.map((b) => b.id));
      editor.insertBlocks(blocks as never, parent.id, "after");
    }
  });
  h.setPicked(h.picked);
  return true;
}

const notionKeys = createExtension(({ editor }: { editor: AnyEditor }) => {
  const keys: Record<string, () => boolean> = {
    ...Object.fromEntries(
      TYPE_KEYS.map(([type, props], n) => [
        `Mod-Alt-${n}`,
        () => {
          for (const id of targets(editor)) editor.updateBlock(id, { type, props: props ?? {} } as never);
          return true;
        },
      ]),
    ),
    "Mod-Alt-9": () => true, // a note has no sub-pages
    "Mod-Enter": () => modEnter(editor),
    "Mod-Alt-t": () => toggleAll(editor),
    "Mod-d": () => {
      duplicateBlocks(editor, targets(editor));
      return true;
    },
    "Mod-/": () => {
      hooks.get(editor)?.openMenu(targets(editor)[0]);
      return true;
    },
    ...Object.fromEntries(COLOURS.map((c) => [`Mod-Alt-${c.key.toLowerCase()}`, () => highlight(editor, c.id)])),
    "Mod-Shift-h": () => highlight(editor, hooks.get(editor)?.lastColour ?? "yellow"),
    Escape: () => {
      const h = hooks.get(editor);
      if (!h) return false;
      if (editor.getExtension(SuggestionMenu)?.shown()) return false;
      if (h.picked.length) {
        h.setPicked([]);
        return true;
      }
      const id = editor.getTextCursorPosition().block.id;
      h.anchor = id;
      h.setPicked([id]);
      return true;
    },
    "Shift-ArrowUp": () => extendPick(editor, -1),
    "Shift-ArrowDown": () => extendPick(editor, 1),
    Backspace: () => removePicked(editor),
    Delete: () => removePicked(editor),
    Tab: () => shiftPicked(editor, 1),
    "Shift-Tab": () => shiftPicked(editor, -1),
  };
  return {
    key: "notionKeys",
    inputRules: [
      // As in Notion: "> " a toggle ('" ' makes a quote), "[]" a to-do, "```" code.
      { find: /^>\s$/, replace: () => ({ type: "toggleListItem", props: {} }) },
      { find: /^["“]\s$/, replace: () => ({ type: "quote", props: {} }) },
      { find: /^\[\]$/, replace: () => ({ type: "checkListItem", props: {} }) },
      { find: /^```$/, replace: () => ({ type: "codeBlock", props: {} }) },
    ],
    tiptapExtensions: [TiptapExtension.create({ name: "notionKeys", priority: 1000, addKeyboardShortcuts: () => keys })],
  };
});

/* ---------- Ask (mock unless onAsk is given) ---------- */

const ADVERBS = /\b(generally|typically|usually|approximately|in most cases|essentially|relatively|particularly)\b,?\s*/gi;
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
function mockAsk(text: string, instruction: string): string {
  const i = instruction.toLowerCase();
  const sentences = text.split(/(?<=[.;])\s+/).map((s) => s.trim()).filter(Boolean);
  if (/bullet|list|points/.test(i)) return `<ul>${sentences.map((s) => `<li>${esc(s.replace(/[.;]$/, ""))}</li>`).join("")}</ul>`;
  if (/expand|explain|more|why/.test(i)) return esc(text + " In practice, this is what changes the decision in clinic, so it is worth knowing the numbers.");
  let out = text.replace(/\s*\([^)]*\)/g, "").replace(ADVERBS, "").replace(/\s{2,}/g, " ").trim();
  if (out === text && sentences.length > 1) out = sentences[0];
  return esc(out.charAt(0).toUpperCase() + out.slice(1));
}
const textOf = (html: string) => {
  const div = document.createElement("div");
  div.innerHTML = html.replace(/<\/(p|li|h[1-6])>/g, "$&\n");
  return (div.textContent ?? "").replace(/\n{2,}/g, "\n").trim();
};

/* ---------- Copy (formatted, for Epic and Word) ---------- */

const PASTE_COLOUR: Record<Colour, string> = { yellow: "#fff3a3", green: "#d4f0d9", blue: "#d6e6fb", red: "#f9d4d4" };
function copyHtml(html: string) {
  const el = document.createElement("div");
  el.innerHTML = html;
  el.querySelectorAll<HTMLElement>("mark").forEach((m) => {
    const c = (m.dataset.color ?? "yellow") as Colour;
    m.style.backgroundColor = PASTE_COLOUR[c] ?? PASTE_COLOUR.yellow;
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

/* ---------- The menu (⋮⋮ → Options, ⌘/, or the phone bar) ---------- */

const TURN_INTO: { label: string; type: string; props?: Record<string, unknown>; keys?: string }[] = [
  { label: "Text", type: "paragraph", keys: "⌘⌥0" },
  { label: "Heading 1", type: "heading", props: { level: 1 }, keys: "#" },
  { label: "Heading 2", type: "heading", props: { level: 2 }, keys: "##" },
  { label: "Heading 3", type: "heading", props: { level: 3 }, keys: "###" },
  { label: "To-do", type: "checkListItem", keys: "[]" },
  { label: "Bulleted list", type: "bulletListItem", keys: "-" },
  { label: "Numbered list", type: "numberedListItem", keys: "1." },
  { label: "Toggle", type: "toggleListItem", keys: ">" },
  { label: "Quote", type: "quote", keys: '"' },
  { label: "Code", type: "codeBlock", keys: "```" },
  { label: "Callout", type: "callout" },
];

type Ask = { from: number; to: number; text: string; stage: "prompt" | "thinking" | "result"; instruction: string; result?: string; error?: string; x: number; y: number };

type Props = {
  /** The note itself: BlockNote's blocks, with the signature of the HTML copy saved with them. */
  doc: NoteDoc | null;
  /** The note's HTML copy. Only read when there are no blocks yet, or they don't match it (a note from before). */
  html: string;
  /** Both, on every save: the blocks, and the HTML copy made from them. */
  onChange: (html: string, doc: NoteDoc) => void;
  /** Rewrite a selected passage: gets it as HTML with the instruction, returns HTML. Without it, Ask is a mock. */
  onAsk?: (html: string, instruction: string) => Promise<string>;
};

const escHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Claude's HTML, with its highlights in the form BlockNote reads. */
const forPaste = (html: string) => html.replace(/<mark(?: data-color="(\w+)")?>/g, (_m, c) => `<span data-style-type="backgroundColor" data-value="${c || "yellow"}">`).replace(/<\/mark>/g, "</span>");

/** What to show: the stored blocks, or, for a note from before (or changed outside the editor), its HTML read in. */
const blocksFor = (doc: NoteDoc | null, html: string): { blocks: NoteBlock[]; fromHtml: boolean } =>
  doc?.blocks.length && doc.sig === noteSig(html) ? { blocks: doc.blocks, fromHtml: false } : { blocks: htmlToBlocks(html), fromHtml: true };

export default function StudyNote({ doc, html, onChange, onAsk }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const [picked, setPickedState] = useState<string[]>([]);
  const [menu, setMenu] = useState<{ id: string; query: string } | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [focused, setFocused] = useState(false);
  const [copied, setCopied] = useState(false);
  const [lastColour, setLastColourState] = useState<Colour>("yellow");
  const [touch, setTouch] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const changeRef = useRef(onChange);
  changeRef.current = onChange;

  const touchRef = useRef(false);
  useEffect(() => {
    touchRef.current = matchMedia(TOUCH).matches;
    setTouch(touchRef.current);
  }, []);


  // What this editor last saved or showed, so its own saves aren't loaded back in.
  const lastDoc = useRef(doc);
  const lastJson = useRef(doc ? JSON.stringify(doc.blocks) : "");
  const start = useMemo(() => blocksFor(doc, html), []); // eslint-disable-line react-hooks/exhaustive-deps
  const initial = start.blocks;

  const editor = useCreateBlockNote({
    schema,
    initialContent: initial as never,
    extensions: [notionKeys()],
    placeholders: { default: "Write, or type / for blocks", emptyDocument: "Write, or type / for blocks" },
  });

  const h = useMemo<Hooks>(() => ({ picked: [], anchor: null, setPicked: () => {}, openMenu: () => {}, lastColour: "yellow", setLastColour: () => {} }), [editor]); // eslint-disable-line react-hooks/exhaustive-deps
  h.setPicked = (ids) => {
    h.picked = ids;
    if (!ids.length) h.anchor = null;
    setPickedState(ids);
    if (ids.length) {
      try {
        editor.setSelection(ids[0], ids[ids.length - 1]);
      } catch {}
    }
  };
  h.openMenu = (id) => setMenu({ id, query: "" });
  h.lastColour = lastColour;
  h.setLastColour = setLastColourState;
  hooks.set(editor, h);

  // Touch drag: press the ⋮⋮ handle and slide; a line shows where the block goes; let go to drop it.
  useEffect(() => {
    if (!matchMedia(TOUCH).matches) return;
    const root = editor.domElement;
    if (!root) return;
    type Drag = { id: string; el: HTMLElement; y0: number; on: boolean; target?: { id: string; place: "before" | "after" } };
    let drag: Drag | null = null;
    let line: HTMLDivElement | null = null;
    let fade: HTMLStyleElement | null = null;
    let scroll = 0;
    let suppressUntil = 0;

    const contentOf = (outer: Element) => outer.querySelector(":scope > .bn-block > .bn-block-content, :scope > .bn-block > .bn-toggle-wrapper > .bn-toggle-slot > .bn-block-content") as HTMLElement | null;
    /** The block whose first line is level with y (the one the handle sits beside). */
    const blockAt = (y: number): HTMLElement | null => {
      let best: HTMLElement | null = null;
      let bestD = Infinity;
      for (const outer of root.querySelectorAll<HTMLElement>(".bn-block-outer[data-id]")) {
        const c = contentOf(outer);
        if (!c || outer.offsetParent === null) continue;
        const r = c.getBoundingClientRect();
        const d = y < r.top ? r.top - y : y > r.top + 40 ? y - r.top - 40 : 0;
        if (d < bestD || (d === bestD && best && best.contains(outer))) {
          bestD = d;
          best = outer;
        }
      }
      return best;
    };

    const place = (y: number) => {
      if (!drag) return;
      let best: { outer: HTMLElement; rect: DOMRect; d: number } | null = null;
      for (const outer of root.querySelectorAll<HTMLElement>(".bn-block-outer[data-id]")) {
        if (outer.offsetParent === null || drag.el.contains(outer)) continue;
        const c = contentOf(outer);
        if (!c) continue;
        const rect = c.getBoundingClientRect();
        const d = Math.abs(y - (rect.top + rect.height / 2));
        if (!best || d < best.d) best = { outer, rect, d };
      }
      if (!best || !line) return;
      const after = y > best.rect.top + best.rect.height / 2;
      drag.target = { id: best.outer.dataset.id!, place: after ? "after" : "before" };
      // After a block with something nested in it, the line goes under all of that.
      const under = after ? best.outer.getBoundingClientRect().bottom : best.rect.top;
      line.style.top = `${under - 1}px`;
      line.style.left = `${best.rect.left}px`;
      line.style.width = `${best.rect.width}px`;
    };

    const tick = () => {
      if (!drag?.on || !scroll) return;
      window.scrollBy(0, scroll);
      requestAnimationFrame(tick);
    };

    const onStart = (e: TouchEvent) => {
      const grip = (e.target as HTMLElement).closest?.('.bn-side-menu button[draggable="true"]') as HTMLElement | null;
      if (!grip) return;
      const r = grip.getBoundingClientRect();
      const el = blockAt(r.top + r.height / 2);
      if (!el?.dataset.id) return;
      drag = { id: el.dataset.id, el, y0: e.touches[0].clientY, on: false };
    };
    const onMove = (e: TouchEvent) => {
      if (!drag) return;
      const y = e.touches[0].clientY;
      if (!drag.on) {
        if (Math.abs(y - drag.y0) < 8) return;
        drag.on = true;
        fade = document.createElement("style");
        fade.textContent = `.snb .bn-block-outer[data-id="${drag.id.replace(/[^\w-]/g, "")}"] > .bn-block { opacity: 0.4; }`;
        document.head.appendChild(fade);
        line = document.createElement("div");
        line.className = "snb-dropline";
        document.body.appendChild(line);
        navigator.vibrate?.(8);
      }
      e.preventDefault();
      place(y);
      const was = scroll;
      scroll = y < 90 ? -10 : y > window.innerHeight - 90 ? 10 : 0;
      if (scroll && !was) requestAnimationFrame(tick);
    };
    const onEnd = () => {
      const d = drag;
      drag = null;
      scroll = 0;
      line?.remove();
      line = null;
      fade?.remove();
      fade = null;
      if (!d?.on) return;
      suppressUntil = Date.now() + 600; // the tap that ends a drag doesn't open the menu
      const t = d.target;
      if (!t || t.id === d.id) return;
      const block = editor.getBlock(d.id);
      if (!block) return;
      editor.transact(() => {
        editor.removeBlocks([d.id]);
        editor.insertBlocks([block] as never, t.id, t.place);
      });
    };
    const onClick = (e: MouseEvent) => {
      if (Date.now() < suppressUntil && (e.target as HTMLElement).closest?.(".bn-side-menu")) {
        e.stopPropagation();
        e.preventDefault();
      }
    };
    document.addEventListener("touchstart", onStart, { passive: true });
    document.addEventListener("touchmove", onMove, { passive: false });
    document.addEventListener("touchend", onEnd);
    document.addEventListener("touchcancel", onEnd);
    document.addEventListener("click", onClick, true);
    return () => {
      document.removeEventListener("touchstart", onStart);
      document.removeEventListener("touchmove", onMove);
      document.removeEventListener("touchend", onEnd);
      document.removeEventListener("touchcancel", onEnd);
      document.removeEventListener("click", onClick, true);
      line?.remove();
      fade?.remove();
    };
  }, [editor]);

  // Opening or closing a toggle puts the cursor at the start of its line.
  useEffect(() => {
    const root = wrap.current;
    if (!root) return;
    const onClick = (e: MouseEvent) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(".bn-toggle-button");
      if (!btn) return;
      const id = btn.closest<HTMLElement>(".bn-block-outer")?.dataset.id;
      // BlockNote flips the toggle on this same click; look once it has.
      setTimeout(() => {
        if (!id) return;
        try {
          editor.setTextCursorPosition(id, "start");
          editor.focus();
        } catch {}
      }, 0);
    };
    root.addEventListener("click", onClick);
    return () => root.removeEventListener("click", onClick);
  }, [editor]);

  // Picking ends with a click or a key that doesn't act on picked blocks.
  useEffect(() => {
    const root = wrap.current;
    if (!root) return;
    const KEEP = new Set(["Shift", "Escape", "ArrowUp", "ArrowDown", "Tab", "Backspace", "Delete", "Meta", "Control", "Alt"]);
    const onKey = (e: KeyboardEvent) => {
      if (!h.picked.length) return;
      const mod = e.metaKey || e.ctrlKey;
      if (KEEP.has(e.key) && (e.key !== "ArrowUp" && e.key !== "ArrowDown" ? true : e.shiftKey)) return;
      if (mod && ["d", "/", "Enter"].includes(e.key)) return;
      if (mod && e.altKey) return;
      h.setPicked([]);
    };
    const onDown = () => h.picked.length && h.setPicked([]);
    root.addEventListener("keydown", onKey);
    root.addEventListener("mousedown", onDown);
    return () => {
      root.removeEventListener("keydown", onKey);
      root.removeEventListener("mousedown", onDown);
    };
  }, [h]);

  // Saving: after a short pause, and when leaving.
  const flush = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const blocks = editor.document as unknown as NoteBlock[];
    const json = JSON.stringify(blocks);
    if (json === lastJson.current) return;
    const copy = blocksToHtml(blocks);
    const next: NoteDoc = { blocks: JSON.parse(json), sig: noteSig(copy) };
    lastJson.current = json;
    lastDoc.current = next;
    changeRef.current(copy, next);
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;

  // A note from before (HTML only): keep it as blocks from now on, so the agent edits blocks too.
  useEffect(() => {
    if (start.fromHtml && html.trim()) flushRef.current();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // A change from elsewhere (the agent applying an edit, Undo): show it, unless you're mid-typing.
  useEffect(() => {
    if (doc === lastDoc.current || timer.current) return;
    const json = doc ? JSON.stringify(doc.blocks) : "";
    lastDoc.current = doc;
    if (json && json === lastJson.current) return;
    const next = blocksFor(doc, html);
    lastJson.current = next.fromHtml ? "" : json;
    editor.replaceBlocks(editor.document, next.blocks as never);
  }, [doc, html, editor]);
  useEffect(() => () => {
    if (timer.current) flush();
  }); // eslint-disable-line react-hooks/exhaustive-deps

  // The phone bar: while typing on a phone.
  useEffect(() => {
    const root = wrap.current;
    if (!root) return;
    const onIn = (e: FocusEvent) => (e.target as HTMLElement).closest(".bn-editor") && setFocused(true);
    const onOut = (e: FocusEvent) => {
      const to = e.relatedTarget as HTMLElement | null;
      if (!to?.closest(".snb-keys, .bn-editor, .bn-formatting-toolbar, .bn-container")) setFocused(false);
    };
    root.addEventListener("focusin", onIn);
    root.addEventListener("focusout", onOut);
    return () => {
      root.removeEventListener("focusin", onIn);
      root.removeEventListener("focusout", onOut);
    };
  }, []);
  useEffect(() => {
    if (!(focused && touch)) return;
    document.body.dataset.editing = "";
    return () => {
      delete document.body.dataset.editing;
    };
  }, [focused, touch]);

  /* ----- Ask ----- */

  const startAsk = () => {
    const { from, to } = editor.prosemirrorState.selection;
    const text = editor.getSelectedText();
    if (!text.trim()) return;
    const r = window.getSelection()?.getRangeAt(0)?.getBoundingClientRect();
    const box = wrap.current?.getBoundingClientRect();
    const x = r && box ? Math.max(0, Math.min(r.left - box.left - 20, box.width - 380)) : 0;
    const y = r && box ? r.bottom - box.top + 10 : 0;
    setAsk({ from, to, text, stage: "prompt", instruction: "", x, y });
  };
  const runAsk = (instruction: string) => {
    if (!ask) return;
    const asked = ask;
    setAsk({ ...asked, instruction, stage: "thinking", error: undefined });
    const done = (result: string) => setAsk((a) => (a && a.from === asked.from ? { ...a, stage: "result", result } : a));
    if (!onAsk) {
      setTimeout(() => done(mockAsk(asked.text, instruction)), 600);
      return;
    }
    onAsk(asked.text.split("\n").map((l) => `<p>${escHtml(l)}</p>`).join(""), instruction).then(done, (err: unknown) =>
      setAsk((a) => (a && a.from === asked.from ? { ...a, stage: "prompt", error: err instanceof Error ? err.message : "That didn't work. Try again." } : a)),
    );
  };
  const askRef = useRef(startAsk);
  askRef.current = startAsk;
  // Kept the same between redraws, so a click on the toolbar isn't lost to a redraw.
  const toolbar = useCallback(
    () => (
      <FormattingToolbar>
        {touchRef.current && <UnnestBlockButton key="outdent" />}
        {touchRef.current && <NestBlockButton key="indent" />}
        <BlockTypeSelect key="type" />
        <BasicTextStyleButton basicTextStyle="bold" key="bold" />
        <BasicTextStyleButton basicTextStyle="italic" key="italic" />
        <BasicTextStyleButton basicTextStyle="underline" key="underline" />
        <ColourButtons key="colours" />
        <CreateLinkButton key="link" />
        <AskButton key="ask" onAsk={() => askRef.current()} />
      </FormattingToolbar>
    ),
    [],
  );
  const sideMenu = useCallback(
    (props: React.ComponentProps<typeof SideMenu>) => (
      <SideMenu
        {...props}
        dragHandleMenu={() => (
          <DragHandleMenu>
            <OptionsItem onOpen={(id) => h.openMenu(id)} />
            <MoveItem by={-1} />
            <MoveItem by={1} />
            <DuplicateItem />
            <BlockColorsItem>Colours</BlockColorsItem>
            <RemoveBlockItem>Delete</RemoveBlockItem>
          </DragHandleMenu>
        )}
      />
    ),
    [h],
  );
  const accept = () => {
    if (!ask?.result) return;
    const { from, to, result } = ask;
    editor.transact((tr) => tr.setSelection(TextSelection.create(tr.doc, from, Math.min(to, tr.doc.content.size))));
    const parsed = htmlToBlocks(result);
    // One line back: it replaces the selection in place. More: pasted as blocks.
    if (parsed.length === 1 && parsed[0].type === "paragraph") editor.insertInlineContent((parsed[0].content ?? []) as never);
    else editor.pasteHTML(forPaste(result));
    setAsk(null);
    editor.focus();
  };

  /* ----- Menu ----- */

  const menuBlock = menu ? (editor.getBlock(menu.id) as unknown as BNBlock | undefined) : undefined;
  type Item = { label: string; section: string; keys?: string; dot?: Colour | "none"; run: () => void };
  const items: Item[] = menuBlock
    ? [
        ...TURN_INTO.map((t) => ({
          label: t.label,
          section: "Turn into",
          keys: t.keys,
          run: () => editor.updateBlock(menuBlock.id, { type: t.type, props: t.props ?? {} } as never),
        })),
        ...COLOURS.map((c) => ({
          label: c.label,
          section: "Colour",
          dot: c.id as Colour,
          run: () => highlight(editor, c.id),
        })),
        {
          label: "No colour",
          section: "Colour",
          dot: "none" as const,
          run: () =>
            editor.transact((tr) => {
              const { $from } = tr.selection;
              const mark = tr.doc.type.schema.marks.backgroundColor;
              if (mark) tr.removeMark($from.start(), $from.end(), mark);
            }),
        },
        { label: "Duplicate", section: "Actions", keys: "⌘D", run: () => duplicateBlocks(editor, [menuBlock.id]) },
        { label: "Move up", section: "Actions", keys: "⌘⇧↑", run: () => editor.moveBlocksUp() },
        { label: "Move down", section: "Actions", keys: "⌘⇧↓", run: () => editor.moveBlocksDown() },
        { label: "Delete", section: "Actions", keys: "Del", run: () => editor.removeBlocks([menuBlock.id]) },
      ].filter((i) => i.label.toLowerCase().includes(menu!.query.toLowerCase()))
    : [];
  const choose = (i: Item) => {
    if (!menuBlock) return;
    try {
      editor.setTextCursorPosition(menuBlock.id, "end");
    } catch {}
    i.run();
    setMenu(null);
    h.setPicked([]);
    if (!touch) editor.focus();
  };

  const copy = () => {
    if (copyHtml(blocksToHtml(editor.document as unknown as NoteBlock[]))) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    }
  };

  const css = picked.map((id) => `.snb .bn-block-outer[data-id="${id.replace(/["\\]/g, "")}"]>.bn-block{background:var(--snb-pick);border-radius:6px}`).join("\n");

  return (
    <div className="snb" ref={wrap}>
      <style>{css + (picked.length ? `.snb .bn-editor ::selection{background:transparent}` : "")}</style>
      <button type="button" className="snb-copy" data-state={copied ? "done" : undefined} onClick={copy} title="Copy (keeps bold and highlights)" aria-label="Copy">
        {copied ? (
          <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
        ) : (
          <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden><rect x="8.5" y="8.5" width="11" height="11" rx="2" /><path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5" /></svg>
        )}
      </button>

      <BlockNoteView
        editor={editor}
        theme="light"
        sideMenu={false}
        slashMenu={false}
        formattingToolbar={false}
        onChange={() => {
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(flush, 400);
        }}
      >
        <SideMenuController sideMenu={sideMenu} />
        <HandleBesideHeadings wrap={wrap} />
        <SuggestionMenuController
          triggerCharacter="/"
          getItems={async (query) =>
            filterSuggestionItems(
              [
                ...getDefaultReactSlashMenuItems(editor).filter((i) => !/image|video|audio|file|emoji/i.test(i.title)),
                {
                  title: "Callout",
                  subtext: "A box for things to remember",
                  aliases: ["callout", "note", "tip"],
                  group: "Basic blocks",
                  icon: <span aria-hidden>💡</span>,
                  onItemClick: () => insertOrUpdateBlockForSlashMenu(editor, { type: "callout" } as never),
                },
                ...COLOURS.map((c) => ({
                  title: `${c.label} highlight`,
                  subtext: `The whole line (⌘⌥${c.key})`,
                  aliases: [c.id, "highlight", "colour", "color"],
                  group: "Highlight",
                  icon: <span className="snb-dot" data-color={c.id} aria-hidden />,
                  onItemClick: () => highlight(editor, c.id),
                })),
              ],
              query,
            )
          }
        />
        <FormattingToolbarController formattingToolbar={toolbar} />
      </BlockNoteView>

      {ask && (
        <div className="snb-ask" style={{ left: ask.x, top: ask.y }} onMouseDown={(e) => (e.target as HTMLElement).tagName !== "INPUT" && e.preventDefault()}>
          {ask.stage === "prompt" && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const v = new FormData(e.currentTarget).get("q")?.toString().trim();
                if (v) runAsk(v);
              }}
            >
              {ask.error && <p className="snb-askerror">{ask.error}</p>}
              <input name="q" autoFocus defaultValue={ask.error ? ask.instruction : ""} placeholder="What should change? e.g. simplify" className="snb-askinput" onKeyDown={(e) => e.key === "Escape" && setAsk(null)} />
              <div className="snb-askchips">
                {["Simplify", "Bullet points", "Explain more"].map((q) => (
                  <button key={q} type="button" onClick={() => runAsk(q)}>
                    {q}
                  </button>
                ))}
                <button type="button" className="snb-askcancel" onClick={() => setAsk(null)}>
                  Cancel
                </button>
              </div>
            </form>
          )}
          {ask.stage === "thinking" && <p className="snb-askwait">Working on “{ask.instruction}”…</p>}
          {ask.stage === "result" && ask.result !== undefined && (
            <>
              <p className="snb-askdiff">
                {diffWords(ask.text, textOf(ask.result)).map((p, i) => (p.ins ? <ins key={i}>{p.ins}</ins> : p.del ? <del key={i}>{p.del}</del> : <span key={i}>{p.same}</span>))}
              </p>
              <div className="snb-askchips">
                <button type="button" className="snb-accept" onClick={accept}>
                  Accept
                </button>
                <button type="button" onClick={() => setAsk(null)}>
                  Reject
                </button>
                <button type="button" onClick={() => setAsk({ ...ask, stage: "prompt", result: undefined })}>
                  Try again
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {menuBlock && (
        <div className="snb-menu-wrap" onMouseDown={(e) => e.target === e.currentTarget && setMenu(null)}>
          <div className="snb-menu" role="menu">
            <input
              className="snb-menu-search"
              autoFocus={!touch}
              placeholder="Search actions…"
              value={menu!.query}
              onChange={(e) => setMenu({ ...menu!, query: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Escape") setMenu(null);
                if (e.key === "Enter" && items[0]) choose(items[0]);
              }}
            />
            {["Turn into", "Colour", "Actions"].map((sec) =>
              items.some((i) => i.section === sec) ? (
                <div key={sec}>
                  <p className="snb-menu-sec">{sec}</p>
                  {items
                    .filter((i) => i.section === sec)
                    .map((i) => (
                      <button key={i.label} type="button" className="snb-menu-item" data-danger={i.label === "Delete" || undefined} onClick={() => choose(i)}>
                        {i.dot && <span className="snb-dot" data-color={i.dot} aria-hidden />}
                        <span>{i.label}</span>
                        {i.keys && <kbd>{i.keys}</kbd>}
                      </button>
                    ))}
                </div>
              ) : null,
            )}
          </div>
        </div>
      )}

      {focused && touch && (
        <KeyboardBar
          keys={[
            { label: "Outdent", glyph: "⇤", run: () => editor.canUnnestBlock() && editor.unnestBlock() },
            { label: "Indent", glyph: "⇥", run: () => editor.canNestBlock() && editor.nestBlock() },
            { label: "Move block up", glyph: "↑", run: () => editor.moveBlocksUp() },
            { label: "Move block down", glyph: "↓", run: () => editor.moveBlocksDown() },
            {
              label: "Turn into, colour, duplicate, delete",
              glyph: "⋮⋮",
              run: () => {
                const id = editor.getTextCursorPosition().block.id;
                (document.activeElement as HTMLElement | null)?.blur();
                h.openMenu(id);
              },
            },
            { label: "Undo", glyph: "↶", run: () => editor.undo() },
            {
              label: "Done",
              glyph: "Done",
              run: () => {
                flush();
                (document.activeElement as HTMLElement | null)?.blur();
                setFocused(false);
              },
            },
          ]}
        />
      )}
    </div>
  );
}

/* ---------- Toolbar and menu pieces ---------- */

/** Our four highlighter colours, and one to take it off. */
function ColourButtons() {
  const Components = useComponentsContext()!;
  const editor = useBlockNoteEditor() as AnyEditor;
  const active = useEditorState({ editor, selector: ({ editor: e }) => (e as AnyEditor).getActiveStyles().backgroundColor as string | undefined });
  return (
    <>
      {COLOURS.map((c) => (
        <Components.FormattingToolbar.Button
          key={c.id}
          className="snb-colour"
          mainTooltip={`${c.label} highlight`}
          secondaryTooltip={`⌘⌥${c.key}`}
          label={`${c.label} highlight`}
          isSelected={active === c.id}
          icon={<span className="snb-dot" data-color={c.id} />}
          onClick={() => highlight(editor, c.id)}
        />
      ))}
      <Components.FormattingToolbar.Button
        className="snb-colour"
        mainTooltip="No highlight"
        label="No highlight"
        icon={<span className="snb-dot" data-color="none" />}
        onClick={() => active && editor.removeStyles({ backgroundColor: active } as never)}
      />
    </>
  );
}

function AskButton({ onAsk }: { onAsk: () => void }) {
  const Components = useComponentsContext()!;
  return (
    <Components.FormattingToolbar.Button className="snb-askbtn" mainTooltip="Ask Claude to change this" label="Ask" onClick={onAsk}>
      ✦ Ask
    </Components.FormattingToolbar.Button>
  );
}

/** BlockNote's own push down for headings, sized for its larger headings. */
const BN_HEADING_DROP: Record<number, number> = { 1: 39, 2: 27, 3: 18.5 };

/** Keeps the ⋮⋮ handle level with the middle of a heading's first line, whatever size our headings are. */
function HandleBesideHeadings({ wrap }: { wrap: React.RefObject<HTMLDivElement | null> }) {
  const editor = useBlockNoteEditor();
  const block = useExtensionState(SideMenuExtension, { editor, selector: (s) => s?.block });
  useLayoutEffect(() => {
    const root = wrap.current;
    if (!root) return;
    let shift = 0;
    if (block?.type === "heading") {
      const content = root.querySelector<HTMLElement>(`.bn-block-outer[data-id="${CSS.escape(block.id)}"] > .bn-block > .bn-block-content`);
      const text = content?.querySelector(".bn-inline-content");
      if (content && text) {
        const r = document.createRange();
        r.selectNodeContents(text);
        const line = r.getClientRects()[0] ?? text.getBoundingClientRect();
        const mid = line.top + line.height / 2 - content.getBoundingClientRect().top;
        const level = ((block.props as { level?: number }).level ?? 1) as number;
        shift = mid - 15 - (BN_HEADING_DROP[level] ?? 0); // the handle is 30px tall
      }
    }
    root.style.setProperty("--snb-handle-shift", `${Math.round(shift)}px`);
  }, [block, wrap]);
  return null;
}

function OptionsItem({ onOpen }: { onOpen: (id: string) => void }) {
  const Components = useComponentsContext()!;
  const editor = useBlockNoteEditor();
  const block = useExtensionState(SideMenuExtension, { editor, selector: (s) => s?.block });
  if (!block) return null;
  return (
    <Components.Generic.Menu.Item className="bn-menu-item" onClick={() => onOpen(block.id)}>
      Turn into…
    </Components.Generic.Menu.Item>
  );
}

function MoveItem({ by }: { by: 1 | -1 }) {
  const Components = useComponentsContext()!;
  const editor = useBlockNoteEditor() as AnyEditor;
  const block = useExtensionState(SideMenuExtension, { editor, selector: (s) => s?.block });
  if (!block) return null;
  return (
    <Components.Generic.Menu.Item
      className="bn-menu-item"
      onClick={() => {
        editor.setTextCursorPosition(block.id, "start");
        if (by < 0) editor.moveBlocksUp();
        else editor.moveBlocksDown();
      }}
    >
      {by < 0 ? "Move up" : "Move down"}
    </Components.Generic.Menu.Item>
  );
}

function DuplicateItem() {
  const Components = useComponentsContext()!;
  const editor = useBlockNoteEditor();
  const block = useExtensionState(SideMenuExtension, { editor, selector: (s) => s?.block });
  if (!block) return null;
  return (
    <Components.Generic.Menu.Item className="bn-menu-item" onClick={() => duplicateBlocks(editor as AnyEditor, [block.id])}>
      Duplicate
    </Components.Generic.Menu.Item>
  );
}

/** Above the phone keyboard: the keys a phone doesn't have. Tapping keeps the keyboard up. */
function KeyboardBar({ keys }: { keys: { label: string; glyph: string; run: () => unknown }[] }) {
  const [bottom, setBottom] = useState(0);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const place = () => setBottom(Math.max(0, window.innerHeight - vv.height - vv.offsetTop));
    place();
    vv.addEventListener("resize", place);
    vv.addEventListener("scroll", place);
    return () => {
      vv.removeEventListener("resize", place);
      vv.removeEventListener("scroll", place);
    };
  }, []);
  return (
    <div className="snb-keys" style={{ bottom }} role="toolbar" aria-label="Block" onPointerDown={(e) => e.preventDefault()} onMouseDown={(e) => e.preventDefault()}>
      {keys.map((k) => (
        <button key={k.label} type="button" aria-label={k.label} title={k.label} onClick={() => k.run()}>
          {k.glyph}
        </button>
      ))}
    </div>
  );
}
