"use client";

import { useEffect, useState } from "react";

/*
 * Settings → Dictation, shared by all four apps (canonical copy in Theatres). The words and the
 * clean-up switch live in shared_settings, so a word added in one app works in all of them.
 */

type Loaded = { words: string[]; cleanup: boolean; ready: boolean };

const toLines = (s: string) => s.split("\n").map((w) => w.trim()).filter(Boolean);

export default function DictationSettings({ url = "/api/dictation" }: { url?: string }) {
  const [saved, setSaved] = useState<Loaded | null>(null);
  const [words, setWords] = useState("");
  const [cleanup, setCleanup] = useState(false);
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch(url, { cache: "no-store" })
      .then(async (r) => {
        const b = (await r.json()) as Loaded & { error?: string };
        if (!r.ok) throw new Error(b.error ?? "Couldn't load the dictation settings");
        setSaved(b);
        setWords(b.words.join("\n"));
        setCleanup(b.cleanup);
      })
      .catch((e: Error) => setError(e.message));
  }, [url]);

  const dirty = !!saved && (toLines(words).join("\n") !== saved.words.join("\n") || cleanup !== saved.cleanup);

  const save = async () => {
    setState("saving");
    setError(null);
    try {
      const r = await fetch(url, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ words: toLines(words), cleanup }) });
      const b = (await r.json()) as Loaded & { error?: string };
      if (!r.ok) throw new Error(b.error ?? "Couldn't save");
      setSaved((s) => ({ ...b, ready: s?.ready ?? true }));
      setWords(b.words.join("\n"));
      setState("saved");
    } catch (e) {
      setError((e as Error).message);
      setState("idle");
    }
  };

  return (
    <section className="cx-settings">
      <h2 className="label">Dictation</h2>
      {saved && !saved.ready && (
        <p className="cx-hint">AI dictation isn&apos;t set up in this app yet: add OPENAI_API_KEY in Vercel. Until then the mic uses the browser&apos;s own speech recognition.</p>
      )}
      <label className="label" htmlFor="cx-words" style={{ display: "block", marginTop: 14 }}>
        Your words
      </label>
      <p className="cx-hint">Names, kit and terms the speech model gets wrong, one per line. Shared by all four apps.</p>
      <textarea
        id="cx-words"
        value={words}
        disabled={!saved}
        placeholder={"e.g. Kyani\nJourney II\nPhilos"}
        onChange={(e) => {
          setWords(e.target.value);
          setState("idle");
        }}
      />
      <label className="cx-switch">
        <input
          type="checkbox"
          checked={cleanup}
          disabled={!saved}
          onChange={(e) => {
            setCleanup(e.target.checked);
            setState("idle");
          }}
        />
        <span>
          Clean up with Claude
          <span className="cx-hint" style={{ display: "block" }}>
            After the speech model, Claude fixes misheard terms and nothing else. Adds about a second to each piece.
          </span>
        </span>
      </label>
      <p style={{ marginTop: 14 }}>
        <button type="button" className="text-button" disabled={!dirty || state === "saving"} onClick={() => void save()}>
          {state === "saving" ? "Saving…" : state === "saved" && !dirty ? "Saved" : "Save"}
        </button>
        {error && <span className="cx-hint" style={{ color: "var(--rose)", marginLeft: 12 }}>{error}</span>}
      </p>
    </section>
  );
}
