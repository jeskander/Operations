/*
 * Blocks for the study note: what counts as a block (a top-level paragraph, heading, table, toggle…,
 * or one item of a list), and the Notion-style ways of working with them:
 *   Esc selects the block; ↑/↓ move the selection (Shift extends); ⌘⇧↑/↓ (or ⌥↑/↓) move blocks;
 *   ⌘D duplicates; Delete removes; Enter goes back to typing; ⌘⏎ ticks a to-do or opens a toggle;
 *   ⌘⌥T opens or closes every toggle; ⌘⌥0–8 turn the block into text, headings, to-do, lists,
 *   toggle, code; Tab / ⇧Tab indent; typed shortcuts at the start of a line ([] > " ```).
 */
import { Extension, InputRule, Node, mergeAttributes, type Editor } from "@tiptap/core";
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { Fragment, type Node as PMNode } from "@tiptap/pm/model";

const ITEM = new Set(["listItem", "taskItem"]);
/** What can hold blocks: the note itself, a toggle's inside, a callout. */
const HOLDS = new Set(["doc", "detailsContent", "callout"]);

/** A run of sibling blocks: the parent's content, from `start`. */
export type Group = { start: number; node: PMNode };
export type BlockRef = { group: Group; index: number; pos: number; node: PMNode };

export const childPos = (g: Group, i: number) => {
  let p = g.start;
  for (let k = 0; k < i && k < g.node.childCount; k++) p += g.node.child(k).nodeSize;
  return p;
};

export const groupAt = (doc: PMNode, start: number): Group => ({ start, node: start === 0 ? doc : doc.resolve(start).parent });

/** The block a position is in: the innermost list item, else the top-level block. */
export function blockAt(doc: PMNode, pos: number): BlockRef | null {
  if (!doc.childCount) return null;
  const $ = doc.resolve(Math.max(0, Math.min(pos, doc.content.size)));
  if ($.depth === 0) {
    const index = Math.min($.index(0), doc.childCount - 1);
    const group = { start: 0, node: doc };
    return { group, index, pos: childPos(group, index), node: doc.child(index) };
  }
  // The innermost list item, else the innermost block sitting in the note, a toggle or a callout.
  let depth = 1;
  for (let d = $.depth; d > 0; d--)
    if (ITEM.has($.node(d).type.name) || HOLDS.has($.node(d - 1).type.name)) {
      depth = d;
      break;
    }
  const group = { start: depth === 1 ? 0 : $.start(depth - 1), node: $.node(depth - 1) };
  return { group, index: $.index(depth - 1), pos: $.before(depth), node: $.node(depth) };
}

const sorted = (a: number, b: number): [number, number] => (a <= b ? [a, b] : [b, a]);

/** Move blocks a..b of a group to before index t (in today's numbering). Returns the new first index. */
export function moveRange(tr: Transaction, g: Group, a: number, b: number, t: number): number | null {
  if (t >= a && t <= b + 1) return null;
  const from = childPos(g, a);
  const to = childPos(g, b + 1);
  const frag = g.node.content.cut(from - g.start, to - g.start);
  const target = childPos(g, t);
  tr.delete(from, to);
  tr.insert(tr.mapping.map(target), frag);
  return t > b ? t - (b - a + 1) : t;
}

/** Delete blocks a..b; a list left empty goes too. Returns where the cursor should go. */
export function deleteRange(tr: Transaction, g: Group, a: number, b: number): number {
  if (a === 0 && b === g.node.childCount - 1 && g.start > 0 && HOLDS.has(g.node.type.name)) {
    // Everything inside a toggle or callout: leave one empty line, not a broken toggle.
    const from = childPos(g, a);
    tr.replaceWith(from, childPos(g, b + 1), tr.doc.type.schema.nodes.paragraph.create());
    return from + 1;
  }
  if (a === 0 && b === g.node.childCount - 1 && g.start > 0) {
    // The whole list: remove the list instead.
    const $ = tr.doc.resolve(g.start);
    const outer = blockAt(tr.doc, $.before($.depth));
    if (outer) return deleteRange(tr, outer.group, outer.index, outer.index);
  }
  const from = childPos(g, a);
  const to = childPos(g, b + 1);
  if (g.start === 0 && a === 0 && b === g.node.childCount - 1) {
    tr.replaceWith(0, tr.doc.content.size, tr.doc.type.schema.nodes.paragraph.create());
    return 1;
  }
  tr.delete(from, to);
  return Math.min(from, tr.doc.content.size);
}

export function duplicateRange(tr: Transaction, g: Group, a: number, b: number) {
  const from = childPos(g, a);
  const to = childPos(g, b + 1);
  tr.insert(to, g.node.content.cut(from - g.start, to - g.start));
  return to - from;
}

const near = (tr: Transaction, pos: number, bias = 1) => TextSelection.near(tr.doc.resolve(Math.max(0, Math.min(pos, tr.doc.content.size))), bias);

/* ---------- Block selection (Esc) ---------- */

export type BlockSel = { start: number; anchor: number; head: number };
export const blockKey = new PluginKey<BlockSel | null>("snBlockSel");

export function setBlockSel(view: EditorView, sel: BlockSel | null, tr: Transaction = view.state.tr) {
  if (sel) {
    const g = groupAt(tr.doc, sel.start);
    const [a, b] = sorted(sel.anchor, sel.head);
    // A real text selection over the blocks, so copy and cut work as usual.
    const from = childPos(g, a);
    const to = childPos(g, b + 1);
    try {
      tr.setSelection(TextSelection.between(tr.doc.resolve(from), tr.doc.resolve(to)));
    } catch {
      /* a block with no text (a divider) */
    }
  }
  view.dispatch(tr.setMeta(blockKey, sel));
}

export const blockSelOf = (state: EditorState) => blockKey.getState(state) ?? null;

function selectedRange(state: EditorState) {
  const s = blockSelOf(state);
  if (!s) return null;
  const g = groupAt(state.doc, s.start);
  const [a, b] = sorted(s.anchor, s.head);
  return { s, g, a, b };
}

/** Back to typing, at the end of a block. */
function editAt(view: EditorView, g: Group, index: number, tr = view.state.tr) {
  const end = childPos(g, Math.min(index + 1, g.node.childCount)) - 1;
  view.dispatch(tr.setMeta(blockKey, null).setSelection(near(tr, end, -1)).scrollIntoView());
}

const blockSelPlugin = new Plugin<BlockSel | null>({
  key: blockKey,
  state: {
    init: () => null,
    apply(tr, value) {
      const meta = tr.getMeta(blockKey);
      if (meta !== undefined) return meta;
      if (tr.docChanged || tr.selectionSet) return null;
      return value;
    },
  },
  props: {
    attributes: (state): Record<string, string> => (blockSelOf(state) ? { class: "sn-blockmode" } : {}),
    decorations(state) {
      const r = selectedRange(state);
      if (!r) return null;
      const decos: Decoration[] = [];
      for (let i = r.a; i <= r.b; i++) decos.push(Decoration.node(childPos(r.g, i), childPos(r.g, i + 1), { class: "sn-block-selected" }));
      return DecorationSet.create(state.doc, decos);
    },
    handleKeyDown(view, e) {
      const r = selectedRange(view.state);
      if (!r) return false;
      const { s, g, a, b } = r;
      const mod = e.metaKey || e.ctrlKey;
      const count = g.node.childCount;
      if (e.key === "Escape" || e.key === "Enter") {
        editAt(view, g, s.head);
        return true;
      }
      if ((e.key === "ArrowUp" || e.key === "ArrowDown") && mod && e.shiftKey) {
        const tr = view.state.tr;
        const first = moveRange(tr, g, a, b, e.key === "ArrowUp" ? a - 1 : b + 2);
        if (first === null) return true;
        const last = first + (b - a);
        const forward = s.anchor <= s.head;
        setBlockSel(view, { start: s.start, anchor: forward ? first : last, head: forward ? last : first }, tr);
        return true;
      }
      if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !mod && !e.altKey) {
        const head = Math.max(0, Math.min(count - 1, s.head + (e.key === "ArrowUp" ? -1 : 1)));
        setBlockSel(view, { start: s.start, anchor: e.shiftKey ? s.anchor : head, head });
        return true;
      }
      if (e.key === "Backspace" || e.key === "Delete") {
        const tr = view.state.tr;
        const at = deleteRange(tr, g, a, b);
        view.dispatch(tr.setMeta(blockKey, null).setSelection(near(tr, at)));
        return true;
      }
      if (mod && e.key.toLowerCase() === "d") {
        const tr = view.state.tr;
        duplicateRange(tr, g, a, b);
        setBlockSel(view, { start: s.start, anchor: b + 1, head: b + 1 + (b - a) }, tr);
        return true;
      }
      if (e.key === "Tab") return true;
      return false;
    },
  },
});

/* ---------- Commands on the block the cursor is in ---------- */

const current = (state: EditorState) => blockAt(state.doc, state.selection.from);

export function moveCurrent(editor: Editor, dir: -1 | 1) {
  const { state, view } = editor;
  const b = current(state);
  if (!b) return false;
  const tr = state.tr;
  const offset = state.selection.from - b.pos;
  const first = moveRange(tr, b.group, b.index, b.index, dir < 0 ? b.index - 1 : b.index + 2);
  if (first === null) return true;
  const g = groupAt(tr.doc, b.group.start);
  view.dispatch(tr.setSelection(near(tr, childPos(g, first) + offset)).scrollIntoView());
  return true;
}

export function duplicateCurrent(editor: Editor) {
  const { state, view } = editor;
  const b = current(state);
  if (!b) return false;
  const tr = state.tr;
  const size = duplicateRange(tr, b.group, b.index, b.index);
  view.dispatch(tr.setSelection(near(tr, state.selection.from + size)).scrollIntoView());
  return true;
}

export function selectCurrent(editor: Editor) {
  const b = current(editor.state);
  if (!b) return false;
  setBlockSel(editor.view, { start: b.group.start, anchor: b.index, head: b.index });
  return true;
}

/** Turn the line into a toggle whose title is the line (Notion's way), in a transaction. */
export function toggleTr(tr: Transaction): boolean {
  const { $from } = tr.selection;
  const tb = $from.parent;
  const s = tr.doc.type.schema;
  if (!tb.isTextblock || tb.type.name === "detailsSummary") return false;
  const d = $from.depth;
  try {
    const node = s.nodes.details.createChecked({ open: false }, [s.nodes.detailsSummary.createChecked(null, tb.content.size ? Fragment.from(tb.content) : undefined), s.nodes.detailsContent.createChecked(null, s.nodes.paragraph.create())]);
    const from = $from.before(d);
    tr.replaceWith(from, $from.after(d), node);
    tr.setSelection(TextSelection.create(tr.doc, from + 2 + tb.content.size));
    return true;
  } catch {
    return false;
  }
}
export const turnIntoToggle = (editor: Editor) => editor.chain().focus().command(({ tr }) => toggleTr(tr)).run() || editor.chain().focus().setDetails().run();

/** ⌘⏎: tick the to-do, or open/close the toggle, the cursor is in. */
function modEnter(editor: Editor) {
  const { state, view } = editor;
  const { $from } = state.selection;
  for (let d = $from.depth; d > 0; d--) {
    const n = $from.node(d);
    if (n.type.name === "taskItem") {
      view.dispatch(state.tr.setNodeMarkup($from.before(d), undefined, { ...n.attrs, checked: !n.attrs.checked }));
      return true;
    }
    if (n.type.name === "details") {
      view.dispatch(state.tr.setNodeMarkup($from.before(d), undefined, { ...n.attrs, open: !n.attrs.open }));
      return true;
    }
  }
  return false;
}

/** ⌘⌥T: open every toggle, or close them all if they're all open. */
export function toggleAll(editor: Editor) {
  const { state, view } = editor;
  const found: { pos: number; node: PMNode }[] = [];
  state.doc.descendants((node, pos) => {
    if (node.type.name === "details") found.push({ pos, node });
  });
  if (!found.length) return true;
  const open = found.some((f) => !f.node.attrs.open);
  const tr = state.tr;
  found.forEach((f) => tr.setNodeMarkup(f.pos, undefined, { ...f.node.attrs, open }));
  // Closing a toggle the cursor is in would hide it: move to the toggle's title.
  if (!open) {
    const { $from } = state.selection;
    for (let d = $from.depth; d > 0; d--)
      if ($from.node(d).type.name === "detailsContent") {
        tr.setSelection(near(tr, $from.before(d - 1) + 2));
        break;
      }
  }
  view.dispatch(tr);
  return true;
}

/* ---------- Extensions ---------- */

/** A callout: a shaded box for the one thing to remember. */
export const Callout = Node.create({
  name: "callout",
  group: "block",
  content: "block+",
  defining: true,
  parseHTML: () => [{ tag: 'div[data-type="callout"]' }],
  renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes(HTMLAttributes, { "data-type": "callout", class: "sn-callout" }), 0],
});

/**
 * Notion's nesting. Tab: a block right under a toggle (or callout) goes inside it, at the end.
 * ⇧Tab: a block inside a toggle (or callout) comes out, just after it. False when neither applies.
 */
function nest(view: EditorView, by: 1 | -1): boolean {
  const { state } = view;
  const { $from } = state.selection;
  let d = 0;
  for (let k = $from.depth; k > 0; k--)
    if (HOLDS.has($from.node(k - 1).type.name)) {
      d = k;
      break;
    }
  if (!d) return false;
  const unit = $from.node(d);
  const from = $from.before(d);
  const to = $from.after(d);
  const offset = state.selection.from - from;
  const parent = $from.node(d - 1);
  const tr = state.tr;
  if (by > 0) {
    const index = $from.index(d - 1);
    if (index === 0) return false;
    const prev = parent.child(index - 1);
    const prevPos = from - prev.nodeSize;
    let at: number;
    let blank: number | null = null; // an empty toggle's (or callout's) blank line, which the block replaces
    const isBlank = (n: PMNode) => n.childCount === 1 && n.child(0).isTextblock && n.child(0).content.size === 0;
    if (prev.type.name === "details") {
      tr.setNodeMarkup(prevPos, undefined, { ...prev.attrs, open: true });
      const inside = prev.child(1);
      const insideStart = prevPos + 1 + prev.child(0).nodeSize + 1;
      at = insideStart + inside.content.size; // end of the toggle's inside
      if (isBlank(inside)) blank = insideStart;
    } else if (prev.type.name === "callout") {
      at = prevPos + prev.nodeSize - 1;
      if (isBlank(prev)) blank = prevPos + 1;
    } else return false;
    tr.delete(from, to);
    if (blank !== null) {
      tr.replaceWith(blank, blank + 2, unit);
      at = blank;
    } else tr.insert(at, unit);
    view.dispatch(tr.setSelection(near(tr, at + offset)).scrollIntoView());
    return true;
  }
  if (parent.type.name === "doc") return false;
  if (parent.type.name === "callout" && parent.childCount === 1) {
    // The callout's only line: the callout goes, the line stays.
    const cFrom = $from.before(d - 1);
    tr.replaceWith(cFrom, $from.after(d - 1), unit);
    view.dispatch(tr.setSelection(near(tr, cFrom + offset)).scrollIntoView());
    return true;
  }
  // Out: after the toggle (whose inside is the parent) or the callout (the parent).
  const outerEnd = parent.type.name === "detailsContent" ? $from.after(d - 2) : $from.after(d - 1);
  if (parent.childCount === 1) tr.replaceWith(from, to, state.schema.nodes.paragraph.create());
  else tr.delete(from, to);
  const at = tr.mapping.map(outerEnd);
  tr.insert(at, unit);
  view.dispatch(tr.setSelection(near(tr, at + offset)).scrollIntoView());
  return true;
}

const INDENTED = ["paragraph", "heading", "blockquote", "codeBlock", "callout", "bulletList", "orderedList", "taskList", "table", "details"];

/** Tab / ⇧Tab (and the phone's indent buttons): nest list items, go into or out of a toggle, else step in or out (up to 4). */
export function indentStep(editor: Editor, by: 1 | -1): boolean {
  const { state, view } = editor;
  const { $from } = state.selection;
  // The line you're on: the innermost list item, and the innermost block that sits in the note, a toggle or a callout.
  let di = 0;
  let du = 0;
  for (let d = $from.depth; d > 0; d--) {
    if (!di && ITEM.has($from.node(d).type.name)) di = d;
    if (!du && HOLDS.has($from.node(d - 1).type.name)) du = d;
  }
  if (!du) return true;
  const unit = $from.node(du);
  const unitPos = $from.before(du);
  const setIndent = (pos: number, node: PMNode, indent: number) => {
    indent = Math.max(0, Math.min(4, indent));
    if (!INDENTED.includes(node.type.name) || indent === (node.attrs.indent ?? 0)) return;
    const tr = view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, indent });
    if (/List$/.test(node.type.name)) {
      // Back level with the list next to it: one list again, so its points nest as usual.
      const same = (n: PMNode | null | undefined) => !!n && n.type === node.type && (n.attrs.indent ?? 0) === indent;
      const end = pos + node.nodeSize;
      if (same(tr.doc.resolve(end).nodeAfter)) tr.join(end);
      if (same(tr.doc.resolve(pos).nodeBefore)) tr.join(pos);
    }
    view.dispatch(tr);
  };

  if (di) {
    const item = $from.node(di);
    const list = $from.node(di - 1);
    const topList = di - 1 === du; // the list sits right in the note / toggle, not inside another item
    if (by > 0) {
      if (editor.commands.sinkListItem(item.type.name)) return true;
      if (!topList) return true; // first item of a nested list: nothing to nest under
      // The list's first item: indent just this item, by moving it into its own indented list.
      if (list.childCount > 1) {
        const tr = state.tr;
        const itemFrom = $from.before(di);
        const offset = state.selection.from - itemFrom;
        tr.delete(itemFrom, itemFrom + item.nodeSize);
        tr.insert(unitPos, list.type.create({ ...list.attrs, indent: Math.min(4, (list.attrs.indent ?? 0) + 1) }, item));
        view.dispatch(tr.setSelection(near(tr, unitPos + 1 + offset)));
        return true;
      }
      setIndent(unitPos, unit, (unit.attrs.indent ?? 0) + 1);
      return true;
    }
    if (!topList) return editor.commands.liftListItem(item.type.name) || true;
    if ((unit.attrs.indent ?? 0) > 0) return setIndent(unitPos, unit, unit.attrs.indent - 1), true;
    nest(view, -1); // a list inside a toggle comes out of it
    return true;
  }

  if (by > 0) {
    if (nest(view, 1)) return true; // into the toggle (or callout) just above
    setIndent(unitPos, unit, (unit.attrs.indent ?? 0) + 1);
    return true;
  }
  if ((unit.attrs.indent ?? 0) > 0) setIndent(unitPos, unit, unit.attrs.indent - 1);
  else nest(view, -1); // out of the toggle it's in
  return true;
}

/** Tab / ⇧Tab: see indentStep. */
export const Indent = Extension.create({
  name: "snIndent",
  priority: 50, // after tables (Tab moves cells) and lists (Tab nests)
  addGlobalAttributes: () => [
    {
      types: INDENTED,
      attributes: {
        indent: {
          default: 0,
          parseHTML: (el) => Number(el.getAttribute("data-indent")) || 0,
          renderHTML: (a) => (a.indent ? { "data-indent": a.indent, style: `--sn-indent:${a.indent}` } : {}),
        },
      },
    },
  ],
  addKeyboardShortcuts() {
    const step = (by: 1 | -1) => () => indentStep(this.editor, by);
    return { Tab: step(1), "Shift-Tab": step(-1) };
  },
});

/** Marks toggles with nothing inside (sn-empty), so their arrow can show it. */
export const ToggleState = Extension.create({
  name: "snToggleState",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          decorations(state) {
            const decos: Decoration[] = [];
            state.doc.descendants((n, pos) => {
              if (n.type.name !== "details") return;
              const inside = n.childCount > 1 ? n.child(1) : null;
              const empty = !inside || (inside.childCount === 1 && inside.child(0).isTextblock && inside.child(0).content.size === 0);
              const indent = n.attrs.indent ?? 0;
              if (empty || indent)
                decos.push(Decoration.node(pos, pos + n.nodeSize, { ...(empty ? { class: "sn-empty" } : {}), ...(indent ? { "data-indent": String(indent), style: `--sn-indent:${indent}` } : {}) }));
            });
            return DecorationSet.create(state.doc, decos);
          },
        },
      }),
    ];
  },
});

/** Notion's typed shortcuts that TipTap doesn't have: [] to-do, > toggle, " quote, ``` code. */
export const TypedBlocks = Extension.create({
  name: "snTyped",
  addInputRules() {
    return [
      new InputRule({ find: /^\[\]$/, handler: ({ range, chain }) => void chain().deleteRange(range).toggleTaskList().run() }),
      new InputRule({ find: /^>\s$/, handler: ({ range, chain }) => void chain().deleteRange(range).command(({ tr }) => toggleTr(tr)).run() }),
      new InputRule({ find: /^["“]\s$/, handler: ({ range, chain }) => void chain().deleteRange(range).toggleBlockquote().run() }),
      new InputRule({ find: /^```$/, handler: ({ range, chain }) => void chain().deleteRange(range).toggleCodeBlock().run() }),
    ];
  },
});

/** The block keys, and Esc block selection. `lastColour` is read when ⌘⇧H is pressed. */
/** Esc's block selection: its keys come before every other key. */
export const BlockSelection = Extension.create({
  name: "snBlockSelection",
  priority: 1100,
  addProseMirrorPlugins: () => [blockSelPlugin],
});

/** Leave a toggle or to-do list first, so any block can turn into any other. */
export function plain(editor: Editor) {
  const { $from } = editor.state.selection;
  for (let d = $from.depth; d > 0; d--) {
    const n = $from.node(d).type.name;
    if (n === "details") editor.chain().focus().unsetDetails().run();
    if (n === "taskItem") editor.chain().focus().liftListItem("taskItem").run();
  }
  return editor.chain().focus().clearNodes();
}

/** ⌘⌥Y/G/B/R: highlight the selection, or the whole line when nothing is selected. Again removes it. */
function colourKey(editor: Editor, color: string, onColour: (c: string) => void) {
  const { state, view } = editor;
  const { empty, $from } = state.selection;
  const mark = state.schema.marks.highlight;
  onColour(color);
  if (!empty) return editor.chain().focus().toggleHighlight({ color }).run();
  const from = $from.start();
  const to = $from.end();
  if (to <= from) return editor.chain().focus().toggleHighlight({ color }).run();
  let all = true;
  state.doc.nodesBetween(from, to, (n) => {
    if (n.isText && !n.marks.some((m) => m.type === mark && m.attrs.color === color)) all = false;
  });
  const tr = state.tr.removeMark(from, to, mark);
  if (!all) tr.addMark(from, to, mark.create({ color }));
  view.dispatch(tr);
  return true;
}

export const BlockKeys = Extension.create<{ lastColour: () => string; onColour: (c: string) => void }>({
  name: "snBlockKeys",
  priority: 1000,
  addOptions: () => ({ lastColour: () => "yellow", onColour: () => {} }),
  addKeyboardShortcuts() {
    const e = () => this.editor;
    return {
      Escape: () => selectCurrent(e()),
      "Mod-Shift-ArrowUp": () => moveCurrent(e(), -1),
      "Mod-Shift-ArrowDown": () => moveCurrent(e(), 1),
      "Alt-ArrowUp": () => moveCurrent(e(), -1),
      "Alt-ArrowDown": () => moveCurrent(e(), 1),
      "Mod-d": () => duplicateCurrent(e()),
      "Mod-Enter": () => modEnter(e()),
      "Mod-Alt-t": () => toggleAll(e()),
      "Mod-Alt-0": () => plain(e()).setParagraph().run(),
      "Mod-Alt-1": () => plain(e()).setHeading({ level: 1 }).run(),
      "Mod-Alt-2": () => plain(e()).setHeading({ level: 2 }).run(),
      "Mod-Alt-3": () => plain(e()).setHeading({ level: 3 }).run(),
      "Mod-Alt-4": () => plain(e()).toggleTaskList().run(),
      "Mod-Alt-5": () => plain(e()).toggleBulletList().run(),
      "Mod-Alt-6": () => plain(e()).toggleOrderedList().run(),
      "Mod-Alt-7": () => (e().isActive("details") ? true : (plain(e()).run(), turnIntoToggle(e()))),
      "Mod-Alt-8": () => plain(e()).setCodeBlock().run(),
      "Mod-Alt-9": () => true, // "New page": a note has no sub-pages
      "Mod-Alt-y": () => colourKey(e(), "yellow", this.options.onColour),
      "Mod-Alt-g": () => colourKey(e(), "green", this.options.onColour),
      "Mod-Alt-b": () => colourKey(e(), "blue", this.options.onColour),
      "Mod-Alt-r": () => colourKey(e(), "red", this.options.onColour),
      "Mod-Shift-h": () => e().chain().focus().toggleHighlight({ color: this.options.lastColour() }).run(),
    };
  },
});
