"use client";

/*
 * The shared output box: what Claude wrote (a letter, op note, handover, plan), shown the same way
 * in every app. Click anywhere in it to edit right there; it saves as you type. The copy icon in
 * the corner copies it formatted for Epic (shared/copy.ts). One editor does both, so the text
 * doesn't move when editing starts. Canonical copy in Theatres (scripts/sync-theme.sh).
 * There are no other copy buttons: every piece of text to copy is in one of these.
 */
import { useEffect, useRef, useState } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { TableKit } from "@tiptap/extension-table";
import { Markdown } from "@tiptap/markdown";
import { copyMarkdown, copyPlain } from "./copy";

type Props = {
  /** The text, as Markdown (or plain text with `plain`). */
  markdown: string;
  /**
   * Plain text, not Markdown: for request lines, emails and anything pasted into a plain field.
   * Shown line by line, edited as text and copied as plain text.
   */
  plain?: boolean;
  /** Change the text on its way into the editor and back (e.g. Theatres' *** fill-ins). */
  toEditor?: (markdown: string) => string;
  fromEditor?: (markdown: string) => string;
  /** Saves as the surgeon types. Leave out for a box that can't be edited. */
  onChange?: (markdown: string) => void | Promise<void>;
  /** Still being written: no editing or copying until it's done. */
  streaming?: boolean;
  /** Shows a small "Edited". */
  edited?: boolean;
  /** Put back what was there before editing began. */
  onDiscard?: (markdown: string) => void | Promise<void>;
  /** A small label at the top, e.g. "Clinic letter". */
  label?: string;
  /** The app's own actions (Refresh, Start over), quietly underneath. */
  footer?: React.ReactNode;
  /** Shown when there's no text yet. */
  empty?: string;
  className?: string;
  /** Extra class on the text, for an app's own type (e.g. On Call's larger presentation). */
  textClass?: string;
};

const SAVE_AFTER_MS = 800;

type Tool = { label: string; title: string; active: (e: Editor) => boolean; run: (e: Editor) => void; className?: string };
const TOOLS: Tool[] = [
  { label: "B", title: "Bold (⌘B)", className: "ob-bold", active: (e) => e.isActive("bold"), run: (e) => e.chain().focus().toggleBold().run() },
  { label: "I", title: "Italic (⌘I)", className: "ob-italic", active: (e) => e.isActive("italic"), run: (e) => e.chain().focus().toggleItalic().run() },
  { label: "U", title: "Underline (⌘U)", className: "ob-underline", active: (e) => e.isActive("underline"), run: (e) => e.chain().focus().toggleUnderline().run() },
  { label: "H", title: "Heading", active: (e) => e.isActive("heading"), run: (e) => e.chain().focus().toggleHeading({ level: 3 }).run() },
  { label: "•", title: "Bullet list", active: (e) => e.isActive("bulletList"), run: (e) => e.chain().focus().toggleBulletList().run() },
  { label: "1.", title: "Numbered list", active: (e) => e.isActive("orderedList"), run: (e) => e.chain().focus().toggleOrderedList().run() },
];

const CopyGlyph = ({ done }: { done: boolean }) => (
  <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {done ? <path d="M5 12.5l4.5 4.5L19 7.5" /> : <path d="M9 9h10v11H9zM5 15V4h10" />}
  </svg>
);

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Plain text as editor HTML: a paragraph per blank-line block, a line break per newline. */
const plainToHtml = (text: string) =>
  text
    .split(/\n{2,}/)
    .map((block) => `<p>${block.split("\n").map(escapeHtml).join("<br>")}</p>`)
    .join("");

const same = (s: string) => s;

/**
 * The corner copy icon on its own, for text shown some other way (e.g. Clinic's structured
 * patient summary). Copies in the same moment as the tap.
 */
export function CopyIcon({ text, plain = false, className }: { text: () => string; plain?: boolean; className?: string }) {
  const [state, setState] = useState<"" | "done" | "failed">("");
  return (
    <button
      type="button"
      className={`ob-copy${className ? ` ${className}` : ""}`}
      data-state={state || undefined}
      aria-label={state === "done" ? "Copied" : "Copy"}
      title={state === "failed" ? "Couldn't copy" : plain ? "Copy" : "Copy, formatted for Epic"}
      onClick={(e) => {
        e.stopPropagation();
        const t = text();
        (plain ? copyPlain(t) : copyMarkdown(t)).then(
          () => setState("done"),
          () => setState("failed"),
        );
        setTimeout(() => setState(""), 1600);
      }}
    >
      <CopyGlyph done={state === "done"} />
    </button>
  );
}

export default function OutputBox({
  markdown,
  plain = false,
  toEditor = same,
  fromEditor = same,
  onChange,
  streaming,
  edited,
  onDiscard,
  label,
  footer,
  empty = "Nothing here yet.",
  className,
  textClass,
}: Props) {
  const [editing, setEditing] = useState(false);
  const [save, setSave] = useState<"" | "saving" | "saved" | "failed">("");
  const [copied, setCopied] = useState<"" | "done" | "failed">("");
  const boxRef = useRef<HTMLDivElement>(null);
  const pending = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const before = useRef(markdown);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const plainRef = useRef(plain);
  const io = useRef({ toEditor, fromEditor });
  io.current = { toEditor, fromEditor };

  /** The editor's text, as the app stores it. */
  const read = (e: Editor) => (plainRef.current ? e.getText({ blockSeparator: "\n\n" }) : io.current.fromEditor(e.getMarkdown()));
  /** Put the app's text into the editor. */
  const load = (e: Editor, text: string) =>
    plainRef.current
      ? e.commands.setContent(plainToHtml(text), { emitUpdate: false })
      : e.commands.setContent(io.current.toEditor(text), { contentType: "markdown", emitUpdate: false });

  const flush = async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const md = pending.current;
    pending.current = null;
    if (md === null || !md.trim() || !onChangeRef.current) return;
    setSave("saving");
    try {
      await onChangeRef.current(md);
      setSave("saved");
    } catch {
      setSave("failed");
    }
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;

  const editor = useEditor({
    immediatelyRender: false,
    shouldRerenderOnTransaction: true,
    editable: false,
    extensions: [StarterKit.configure({ link: { openOnClick: false } }), TableKit, Markdown],
    content: plain ? plainToHtml(markdown) : toEditor(markdown),
    contentType: plain ? "html" : "markdown",
    editorProps: { attributes: { class: textClass ? `ob-text ${textClass}` : "ob-text" } },
    onUpdate: ({ editor }) => {
      if (!editor.isEditable) return;
      pending.current = read(editor);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => flushRef.current(), SAVE_AFTER_MS);
      setSave("saving");
    },
  });

  // New text from outside (streaming, a refresh) shows straight away, unless it's being edited.
  useEffect(() => {
    if (!editor || editing) return;
    if (read(editor) !== markdown) load(editor, markdown);
  }, [editor, markdown, editing]);

  // Closing never loses what was typed.
  useEffect(() => () => void flushRef.current(), []);

  const canEdit = !!onChange && !streaming && !!markdown.trim();

  const startEditing = (x: number, y: number) => {
    if (!editor || !canEdit || editing) return;
    before.current = read(editor);
    setSave("");
    editor.setEditable(true);
    setEditing(true);
    requestAnimationFrame(() => {
      const hit = editor.view.posAtCoords({ left: x, top: y });
      editor.commands.focus(hit?.pos ?? "end");
    });
  };

  const finish = async () => {
    if (!editor) return;
    await flush();
    editor.setEditable(false);
    setEditing(false);
  };

  const discard = async () => {
    if (!editor) return;
    if (timer.current) clearTimeout(timer.current);
    pending.current = null;
    load(editor, before.current);
    editor.setEditable(false);
    setEditing(false);
    if (save) await (onDiscard ?? onChangeRef.current)?.(before.current);
    setSave("");
  };

  // Clicking outside the box finishes editing.
  useEffect(() => {
    if (!editing) return;
    const away = (e: PointerEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) void finish();
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  });

  const copy = async () => {
    // Copy first, in the same moment as the tap: Safari and phones refuse a copy that waits for
    // anything (even a save). The save follows.
    const text = editor ? read(editor) : markdown;
    try {
      await (plain ? copyPlain(text) : copyMarkdown(text));
      setCopied("done");
    } catch {
      setCopied("failed");
    }
    void flush();
    setTimeout(() => setCopied(""), 1600);
  };

  const hasText = !!markdown.trim();

  return (
    <div
      ref={boxRef}
      className={`ob${className ? ` ${className}` : ""}`}
      data-editing={editing || undefined}
      data-streaming={streaming || undefined}
      data-can-edit={canEdit || undefined}
      onClick={(e) => {
        if (editing || !canEdit) return;
        const target = e.target as HTMLElement;
        // Links still open, buttons do their own thing, and selecting text to copy doesn't start an edit.
        if (target.closest("a, button") || window.getSelection()?.toString()) return;
        startEditing(e.clientX, e.clientY);
      }}
      onKeyDown={(e) => {
        if (editing && (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey)))) {
          e.preventDefault();
          e.stopPropagation();
          void finish();
        }
      }}
    >
      {(label || edited) && (
        <div className="ob-head">
          {label && <span className="label">{label}</span>}
          {edited && !editing && <span className="ob-edited">Edited</span>}
        </div>
      )}

      {hasText && !streaming && (
        <button
          type="button"
          className="ob-copy"
          data-state={copied || undefined}
          aria-label={copied === "done" ? "Copied" : "Copy"}
          title={copied === "failed" ? "Couldn't copy" : plain ? "Copy" : "Copy, formatted for Epic"}
          onClick={(e) => {
            e.stopPropagation();
            void copy();
          }}
        >
          <CopyGlyph done={copied === "done"} />
        </button>
      )}

      {hasText ? <EditorContent editor={editor} /> : <p className="ob-empty">{empty}</p>}

      {editing && editor && (
        <div className="ob-bar" onClick={(e) => e.stopPropagation()}>
          <div className="ob-tools" aria-label="Formatting" hidden={plain}>
            {TOOLS.map((t) => (
              <button
                key={t.title}
                type="button"
                className={`ob-tool ${t.className ?? ""}`}
                title={t.title}
                aria-pressed={t.active(editor)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => t.run(editor)}
              >
                {t.label}
              </button>
            ))}
          </div>
          <div className="ob-actions">
            <span className="ob-save" aria-live="polite">
              {save === "saving" ? "Saving…" : save === "saved" ? "Saved" : save === "failed" ? "Couldn't save" : ""}
            </span>
            <button type="button" className="text-button quiet" onClick={() => void discard()}>
              Discard changes
            </button>
            <button type="button" className="text-button" onClick={() => void finish()}>
              Done
            </button>
          </div>
        </div>
      )}

      {footer && !editing && <div className="ob-foot">{footer}</div>}
    </div>
  );
}
