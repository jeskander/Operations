"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { Dictation } from "./useDictation";
import { FILE_ACCEPT } from "./useFileReading";

/*
 * The shared input box of Theatres, On Call, Operations and Clinic (canonical copy in Theatres).
 * It is the frame: files, the tool row with paperclip, camera, mic and send, the dictation status,
 * drop and paste, and Space to dictate. The app puts its own editor inside (rich text or a plain
 * textarea), owns the text, and inserts what useDictation hears.
 */

const ICONS = {
  mic: "M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3",
  stop: "M7 7h10v10H7z",
  attach: "M20 11.5l-8.2 8.2a5 5 0 0 1-7.1-7.1l8.6-8.6a3.3 3.3 0 0 1 4.7 4.7l-8.6 8.6a1.7 1.7 0 0 1-2.4-2.4l7.9-7.9",
  camera: "M4 8h3l2-3h6l2 3h3v11H4zM12 16.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z",
  send: "M12 19V5M6 11l6-6 6 6",
  close: "M7 7l10 10M17 7L7 17",
  doc: "M7 3h7l4 4v14H7zM14 3v4h4M10 12h5M10 16h5",
  photo: "M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15 9.5h.01",
} as const;

function Icon({ name, size = 18 }: { name: keyof typeof ICONS; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={ICONS[name]} />
    </svg>
  );
}

export type ComposerFile = {
  id: string;
  name: string;
  /** An image to show as a thumbnail. */
  thumb?: string;
};

type Props = {
  /** The app's editor: a textarea or rich text. */
  children: React.ReactNode;
  /** From useDictation. Leave out for a box without a mic. */
  dictation?: Dictation;
  /** Nothing typed: Space starts dictation from inside the box. */
  empty: boolean;
  files?: ComposerFile[];
  onRemoveFile?: (id: string) => void;
  /**
   * Files from the paperclip (any file), photo (the gallery), camera (phones), a drop or a paste.
   * Every box that takes files has all three. Leave out for a box that takes none.
   */
  onAddFiles?: (files: File[]) => void;
  /** Leave out for a box without a send button, e.g. notes. */
  onSend?: () => void;
  canSend?: boolean;
  sendLabel?: string;
  /** The app's own line under the text: what's happening, or what went wrong. */
  status?: React.ReactNode;
  statusTone?: "error" | "busy";
  /** Extra controls in the tool row, e.g. a priority picker or Organise notes. */
  accessory?: React.ReactNode;
  disabled?: boolean;
  compact?: boolean;
  className?: string;
};

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

/** The box that answers Space: the one used last. */
let active: string | null = null;

const isTyping = (el: EventTarget | null) =>
  el instanceof HTMLElement && !!el.closest("input, textarea, select, button, [contenteditable=''], [contenteditable='true']");

export default function Composer({
  children,
  dictation,
  empty,
  files = [],
  onRemoveFile,
  onAddFiles,
  onSend,
  canSend,
  sendLabel = "Send",
  status,
  statusTone,
  accessory,
  disabled,
  compact,
  className,
}: Props) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const mic = useRef<HTMLButtonElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const photoRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const d = dictation;
  const live = d?.state === "recording" || d?.state === "starting";

  const emptyRef = useRef(empty);
  emptyRef.current = empty;
  const dRef = useRef(d);
  dRef.current = d;

  // Space dictates: anywhere that isn't a text field, or in this box while it's empty.
  useEffect(() => {
    if (!d || disabled) return;
    active ??= id;
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.repeat || e.metaKey || e.ctrlKey || e.altKey || active !== id) return;
      const inside = root.current?.contains(e.target as Node);
      if (isTyping(e.target) && !(inside && emptyRef.current && !(e.target instanceof HTMLButtonElement))) return;
      if (document.querySelector("[role='dialog'], [aria-modal='true']") && !inside) return;
      e.preventDefault();
      const cur = dRef.current;
      if (!cur?.supported) return;
      // Move focus to the mic, so Space again (a button press) stops it.
      mic.current?.focus();
      void cur.toggle();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (active === id) active = null;
    };
  }, [id, disabled, !!d]); // eslint-disable-line react-hooks/exhaustive-deps

  const take = (list: FileList | null | undefined) => {
    const picked = list ? [...list] : [];
    if (picked.length && onAddFiles) onAddFiles(picked);
  };

  const fileInput = (ref: React.RefObject<HTMLInputElement | null>, accept: string, capture?: boolean) => (
    <input
      ref={ref}
      type="file"
      accept={accept}
      multiple={!capture}
      capture={capture ? "environment" : undefined}
      hidden
      onChange={(e) => {
        take(e.target.files);
        e.target.value = "";
      }}
    />
  );

  // The dictation's own line wins over the app's while it has something to say.
  let line: React.ReactNode = null;
  let tone: "error" | "busy" | "amber" | undefined;
  if (d?.state === "starting") line = "Starting…";
  else if (d?.state === "recording")
    line = (
      <>
        <span className="cx-dot" aria-hidden />
        {mmss(d.elapsed)}
        {d.waiting > 0 && !d.offline ? ` · ${d.waiting} sending` : ""}
        {d.offline ? " · offline, saving here" : ""}
      </>
    );
  else if (d?.state === "finishing") {
    line = "Finishing the transcript…";
    tone = "busy";
  } else if (d && d.failed > 0) {
    line = (
      <>
        {d.failed === 1 ? "A piece of dictation" : `${d.failed} pieces of dictation`} couldn&apos;t be transcribed{d.error ? `: ${d.error}` : ""}.{" "}
        <button type="button" className="text-button" onClick={() => void d.retry()}>
          Retry
        </button>{" "}
        <button type="button" className="text-button quiet" onClick={() => void d.discard()}>
          Discard
        </button>
      </>
    );
    tone = "error";
  } else if (d && d.waiting > 0) {
    line = d.offline ? (
      <>
        <span className="cx-dot" data-tone="amber" aria-hidden />
        Offline · {d.waiting} saved here, will send
      </>
    ) : (
      `Transcribing ${d.waiting === 1 ? "the last piece" : `${d.waiting} pieces`}…`
    );
    tone = d.offline ? "amber" : "busy";
  } else if (d?.error) {
    line = d.error;
    tone = "error";
  } else if (status) {
    line = status;
    tone = statusTone;
  }

  return (
    <div
      ref={root}
      className={`cx${className ? ` ${className}` : ""}`}
      data-compact={compact || undefined}
      data-live={live || undefined}
      data-drop={dragging || undefined}
      onKeyDown={(e) => {
        // Every box: Enter is a new line, Cmd/Ctrl+Enter does the main action. An editor that
        // already sent on Cmd+Enter has prevented the default, so it isn't sent twice.
        if (e.key !== "Enter" || !(e.metaKey || e.ctrlKey) || e.defaultPrevented || !onSend) return;
        e.preventDefault();
        if (!disabled && canSend && (!d || (d.state === "idle" && d.waiting === 0))) onSend();
      }}
      onFocusCapture={() => (active = id)}
      onPointerDownCapture={() => (active = id)}
      onPasteCapture={(e) => {
        if (!onAddFiles || !e.clipboardData.files.length) return;
        e.preventDefault();
        e.stopPropagation();
        take(e.clipboardData.files);
      }}
      onDragOver={(e) => {
        if (!onAddFiles || !e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false);
      }}
      onDropCapture={(e) => {
        setDragging(false);
        if (!onAddFiles || !e.dataTransfer.files.length) return;
        e.preventDefault();
        e.stopPropagation();
        take(e.dataTransfer.files);
      }}
    >
      {dragging && <div className="cx-drop">Drop to add</div>}

      {files.length > 0 && (
        <ul className="cx-files">
          {files.map((f) => (
            <li key={f.id} className="cx-file">
              {f.thumb ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img className="cx-thumb" src={f.thumb} alt="" />
              ) : (
                <Icon name="doc" size={15} />
              )}
              <span className="cx-file-name">{f.name}</span>
              {onRemoveFile && (
                <button type="button" className="cx-x" aria-label={`Remove ${f.name}`} onClick={() => onRemoveFile(f.id)}>
                  <Icon name="close" size={13} />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      <div className="cx-body">{children}</div>

      {d?.interim && <p className="cx-interim">{d.interim}</p>}

      <div className="cx-bar">
        <div className="cx-tools">
          {onAddFiles && (
            <>
              <button type="button" className="cx-icon" aria-label="Add a file" title="Add a file: Word, PDF, text or an image" disabled={disabled} onClick={() => fileRef.current?.click()}>
                <Icon name="attach" />
              </button>
              <button type="button" className="cx-icon" aria-label="Add a photo" title="Add a photo or screenshot" disabled={disabled} onClick={() => photoRef.current?.click()}>
                <Icon name="photo" />
              </button>
              <button type="button" className="cx-icon cx-camera" aria-label="Take a photo" title="Take a photo" disabled={disabled} onClick={() => cameraRef.current?.click()}>
                <Icon name="camera" />
              </button>
              {fileInput(fileRef, FILE_ACCEPT)}
              {fileInput(photoRef, "image/*")}
              {fileInput(cameraRef, "image/*", true)}
            </>
          )}
        </div>

        {accessory && <div className="cx-accessory">{accessory}</div>}

        <div className="cx-status label" data-tone={tone} aria-live="polite">
          {line}
        </div>

        <div className="cx-actions">
          {d?.supported && (
            <button
              ref={mic}
              type="button"
              className="cx-icon cx-mic"
              data-on={live || undefined}
              aria-pressed={live}
              aria-label={live ? "Stop dictating" : "Dictate"}
              title={live ? "Stop (Space)" : "Dictate (Space)"}
              disabled={disabled || d.state === "finishing"}
              onClick={() => void d.toggle()}
            >
              <Icon name={live ? "stop" : "mic"} />
            </button>
          )}
          {onSend && (
            <button
              type="button"
              className="cx-send"
              aria-label={sendLabel}
              title={`${sendLabel} (⌘↵)`}
              disabled={disabled || !canSend || (d ? d.state !== "idle" || d.waiting > 0 : false)}
              data-text={sendLabel !== "Send" || undefined}
              onClick={onSend}
            >
              {sendLabel !== "Send" && sendLabel}
              <Icon name="send" size={sendLabel !== "Send" ? 14 : 17} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------- Drafts: what's typed is kept on this device until it's sent ----------

export function readDraft(key: string): string {
  try {
    return localStorage.getItem(`draft:${key}`) ?? "";
  } catch {
    return "";
  }
}

export function writeDraft(key: string, text: string) {
  try {
    if (text.trim()) localStorage.setItem(`draft:${key}`, text);
    else localStorage.removeItem(`draft:${key}`);
  } catch {
    // Private mode or storage blocked: the draft just isn't kept.
  }
}
