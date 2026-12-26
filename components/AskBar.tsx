"use client";

import { useEffect, useRef, useState } from "react";
import Composer, { readDraft, writeDraft } from "@/shared/Composer";
import { useDictation } from "@/shared/useDictation";

type Props = {
  placeholder: string;
  busy: boolean;
  /** What's happening, or what went wrong. */
  note?: string | null;
  error?: boolean;
  onSend: (text: string) => void;
  id?: string;
  autoFocus?: boolean;
  /** The operation on screen, so dictation knows its words. */
  currentId?: string | null;
};

/** Type, paste or dictate for Claude: the shared Composer around a textarea. Unsent text stays on this device. */
export default function AskBar({
  placeholder,
  busy,
  note,
  error,
  onSend,
  id = "ask",
  autoFocus,
  currentId = null,
}: Props) {
  const key = `operations:${id}`;
  const [text, setText] = useState("");
  const area = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    // Drafts used to be kept under op-draft:<id>.
    let saved = readDraft(key);
    try {
      saved ||= localStorage.getItem(`op-draft:${id}`) ?? "";
      localStorage.removeItem(`op-draft:${id}`);
    } catch {
      // Storage blocked: nothing to bring back.
    }
    setText(saved);
  }, [key, id]);

  // Grow with the text, up to the box's limit.
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);

  const update = (v: string) => {
    setText(v);
    writeDraft(key, v);
  };

  const dictation = useDictation({
    draftKey: key,
    context: currentId,
    onText: (spoken) =>
      setText((t) => {
        const v = t.trim() ? `${t.trimEnd()} ${spoken}` : spoken;
        writeDraft(key, v);
        return v;
      }),
  });

  const canSend = !!text.trim() && !busy;
  const send = () => {
    const v = text.trim();
    if (!v || busy || dictation.state !== "idle" || dictation.waiting > 0)
      return;
    onSend(v);
    update("");
  };

  return (
    <div className="ask">
      <Composer
        compact
        dictation={dictation}
        empty={!text.trim()}
        status={note}
        statusTone={error ? "error" : busy ? "busy" : undefined}
        onSend={send}
        canSend={canSend}
      >
        <textarea
          ref={area}
          id={id}
          rows={1}
          autoFocus={autoFocus}
          value={text}
          placeholder={placeholder}
          onChange={(e) => update(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
        />
      </Composer>
    </div>
  );
}
