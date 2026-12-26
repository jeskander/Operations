"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/*
 * The shared dictation engine of Theatres, On Call, Operations and Clinic (canonical copy in Theatres).
 *
 * The microphone is cut into pieces at natural pauses (every 20–60 seconds). Each piece is saved on
 * this device first, then sent to /api/transcribe while you carry on talking, and its text is added
 * in order. A piece is deleted only once its text is back, so nothing is lost to bad wifi: offline,
 * pieces wait and send by themselves when the connection returns, even after a reload.
 *
 * If the app has no AI dictation set up yet, it falls back to the browser's own speech recognition.
 */

const MIN_PIECE_MS = 20_000;
const MAX_PIECE_MS = 60_000;
const PAUSE_MS = 450;
/** Loudness (RMS) below which it's a pause, and above which it's speech. */
const QUIET = 0.012;
const SPEECH = 0.02;
const RETRY_MS = 8_000;
const MAX_TRIES = 4;

// ---------- Pieces kept on the device ----------

type Piece = { id: string; key: string; at: number; blob: Blob; context: string | null; tries: number };

const DB_NAME = "dictation";
const STORE = "pieces";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id" }).createIndex("key", "key");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function store<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const req = run(db.transaction(STORE, mode).objectStore(STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }).finally(() => db.close());
}

const savePiece = (p: Piece) => store("readwrite", (s) => s.put(p)).catch(() => undefined);
const dropPiece = (id: string) => store("readwrite", (s) => s.delete(id)).catch(() => undefined);
const piecesFor = (key: string) =>
  store<Piece[]>("readonly", (s) => s.index("key").getAll(key))
    .then((list) => list.sort((a, b) => a.at - b.at))
    .catch(() => [] as Piece[]);

// ---------- Is AI dictation set up? Asked once per page. ----------

let readyCheck: Promise<boolean> | null = null;
function aiReady(url: string): Promise<boolean> {
  readyCheck ??= fetch(url, { cache: "no-store" })
    .then((r) => r.json())
    .then((b: { ready?: boolean }) => !!b.ready)
    .catch(() => true); // Offline at load: assume it is, the pieces wait.
  return readyCheck;
}

// ---------- Browser speech, the fallback ----------

type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  stop(): void;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
};
type RecognitionCtor = new () => Recognition;
const recognitionCtor = (): RecognitionCtor | undefined => {
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};

function pickType(): string {
  if (typeof MediaRecorder === "undefined") return "";
  for (const t of ["audio/webm;codecs=opus", "audio/mp4", "audio/webm", "audio/ogg;codecs=opus"]) {
    if (MediaRecorder.isTypeSupported(t)) return t;
  }
  return "";
}

const extFor = (type: string) => (type.includes("mp4") ? "m4a" : type.includes("ogg") ? "ogg" : "webm");

type Session = {
  stream: MediaStream;
  ctx: AudioContext;
  timer: ReturnType<typeof setInterval>;
  rec: MediaRecorder | null;
  pieceStart: number;
  quietSince: number | null;
  stopping: boolean;
};

export type DictationState = "idle" | "starting" | "recording" | "finishing";

export type DictationOptions = {
  /** Called with each piece of text, in order. */
  onText: (text: string) => void;
  /** Where this dictation belongs, e.g. "theatres:box:<patient id>". Pieces left from a reload resume here. */
  draftKey: string;
  /** Sent with each piece so the server can add the words on screen, e.g. the operation's id. */
  context?: string | null;
  /** Defaults to /api/transcribe. */
  url?: string;
};

export function useDictation({ onText, draftKey, context = null, url = "/api/transcribe" }: DictationOptions) {
  const [supported, setSupported] = useState(false);
  const [state, setState] = useState<DictationState>("idle");
  const [elapsed, setElapsed] = useState(0);
  /** Pieces saved here and not yet transcribed. */
  const [waiting, setWaiting] = useState(0);
  const [offline, setOffline] = useState(false);
  /** Pieces that keep failing for a reason other than the connection. */
  const [failed, setFailed] = useState(0);
  const [error, setError] = useState<string | null>(null);
  /** Browser fallback only: the words still being heard. */
  const [interim, setInterim] = useState("");

  const onTextRef = useRef(onText);
  onTextRef.current = onText;
  const contextRef = useRef(context);
  contextRef.current = context;
  const keyRef = useRef(draftKey);
  keyRef.current = draftKey;
  const session = useRef<Session | null>(null);
  const recognition = useRef<Recognition | null>(null);
  const said = useRef("");
  const pumping = useRef(false);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const idle = useRef<(() => void)[]>([]);
  const again = useRef(false);
  const lastSave = useRef<Promise<unknown>>(Promise.resolve());

  /** Send every waiting piece for this key, oldest first, one at a time. */
  const pump = useCallback(async (): Promise<void> => {
    if (pumping.current) {
      again.current = true;
      return;
    }
    pumping.current = true;
    again.current = false;
    if (retryTimer.current) clearTimeout(retryTimer.current);
    retryTimer.current = null;
    const key = keyRef.current;
    try {
      for (;;) {
        const list = await piecesFor(key);
        const due = list.filter((p) => p.tries < MAX_TRIES);
        setWaiting(due.length);
        setFailed(list.length - due.length);
        const piece = due[0];
        if (!piece) break;
        try {
          const form = new FormData();
          form.append("audio", piece.blob, `dictation.${extFor(piece.blob.type)}`);
          if (said.current) form.append("previous", said.current.slice(-400));
          if (piece.context) form.append("context", piece.context);
          const res = await fetch(url, { method: "POST", body: form, cache: "no-store" });
          const body = (await res.json().catch(() => null)) as { text?: string; error?: string } | null;
          if (res.status === 422) {
            // The server heard no speech in it: nothing to add.
            await dropPiece(piece.id);
            continue;
          }
          if (!res.ok) {
            // The server answered: count it as a try. Signed out or not set up: stop and say so.
            await savePiece({ ...piece, tries: res.status === 401 || res.status === 503 ? MAX_TRIES : piece.tries + 1 });
            setError(body?.error ?? "Couldn't transcribe a piece");
            if (res.status !== 401 && res.status !== 503) retryTimer.current = setTimeout(() => void pump(), RETRY_MS);
            break;
          }
          setOffline(false);
          setError(null);
          const text = body?.text?.trim();
          if (text && keyRef.current === key) {
            said.current = `${said.current} ${text}`.trim();
            onTextRef.current(text);
          }
          await dropPiece(piece.id);
        } catch {
          // No connection: keep the piece and try again when it's back.
          setOffline(true);
          retryTimer.current = setTimeout(() => void pump(), RETRY_MS);
          break;
        }
      }
    } finally {
      pumping.current = false;
    }
    if (again.current) return pump();
    const done = idle.current;
    idle.current = [];
    done.forEach((f) => f());
  }, [url]);

  // On opening, send anything left over from before a reload or a lost connection.
  useEffect(() => {
    said.current = "";
    void pump();
  }, [draftKey, pump]);

  useEffect(() => {
    setSupported(
      typeof window !== "undefined" &&
        ((!!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== "undefined") || !!recognitionCtor()),
    );
    const online = () => void pump();
    window.addEventListener("online", online);
    return () => {
      window.removeEventListener("online", online);
      if (retryTimer.current) clearTimeout(retryTimer.current);
      const s = session.current;
      if (s) {
        s.stopping = true;
        if (s.rec?.state === "recording") s.rec.stop();
        clearInterval(s.timer);
        s.stream.getTracks().forEach((t) => t.stop());
        s.ctx.close().catch(() => {});
      }
      recognition.current?.stop();
    };
  }, [pump]);

  const keep = (blob: Blob) => {
    const piece: Piece = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, key: keyRef.current, at: Date.now(), blob, context: contextRef.current, tries: 0 };
    setWaiting((n) => n + 1);
    lastSave.current = savePiece(piece);
    void lastSave.current.then(() => pump());
  };

  const startPiece = (s: Session) => {
    const mimeType = pickType();
    const rec = new MediaRecorder(s.stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 32_000 });
    const chunks: Blob[] = [];
    const heard = { speech: false };
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = () => {
      // Skip pieces with no speech: speech models invent words for silence.
      if (heard.speech && chunks.length) keep(new Blob(chunks, { type: rec.mimeType || mimeType || "audio/webm" }));
    };
    rec.start(1000);
    s.rec = rec;
    s.pieceStart = Date.now();
    s.quietSince = null;
    return heard;
  };

  const startBrowser = () => {
    const Ctor = recognitionCtor();
    if (!Ctor) {
      setError("Dictation isn't available in this browser.");
      setState("idle");
      return;
    }
    const r = new Ctor();
    r.lang = "en-GB";
    r.continuous = true;
    r.interimResults = true;
    const startedAt = Date.now();
    const tick = setInterval(() => setElapsed(Math.floor((Date.now() - startedAt) / 1000)), 1000);
    r.onresult = (e) => {
      let pending = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i];
        if (res.isFinal) onTextRef.current(res[0].transcript.trim());
        else pending += res[0].transcript;
      }
      setInterim(pending);
    };
    r.onend = r.onerror = () => {
      clearInterval(tick);
      recognition.current = null;
      setInterim("");
      setState("idle");
    };
    recognition.current = r;
    r.start();
    setElapsed(0);
    setState("recording");
  };

  const start = async () => {
    if (session.current || recognition.current || state !== "idle") return;
    setError(null);
    setState("starting");
    if (!(await aiReady(url)) || typeof MediaRecorder === "undefined") return startBrowser();

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
    } catch (err) {
      const name = err instanceof DOMException ? err.name : "";
      try {
        // Some microphones reject the preferred settings: try any microphone.
        if (name !== "NotFoundError" && name !== "OverconstrainedError") throw err;
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (e) {
        const n = e instanceof DOMException ? e.name : name;
        setError(
          n === "NotFoundError"
            ? "No microphone found."
            : n === "NotReadableError"
              ? "The microphone is in use by another app, such as Teams."
              : "Microphone blocked. Allow it in the browser's settings.",
        );
        setState("idle");
        return;
      }
    }
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    ctx.createMediaStreamSource(stream).connect(analyser);
    const buf = new Float32Array(analyser.fftSize);
    const startedAt = Date.now();

    const s: Session = { stream, ctx, timer: 0 as unknown as ReturnType<typeof setInterval>, rec: null, pieceStart: 0, quietSince: null, stopping: false };
    let heard = startPiece(s);
    s.timer = setInterval(() => {
      if (s.stopping) return;
      setElapsed(Math.floor((Date.now() - startedAt) / 1000));
      analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += v * v;
      const rms = Math.sqrt(sum / buf.length);
      const now = Date.now();
      if (rms > SPEECH) heard.speech = true;
      s.quietSince = rms < QUIET ? (s.quietSince ?? now) : null;
      const age = now - s.pieceStart;
      const pause = s.quietSince !== null && now - s.quietSince > PAUSE_MS;
      if ((age > MIN_PIECE_MS && pause) || age > MAX_PIECE_MS) {
        s.rec?.stop();
        heard = startPiece(s);
      }
    }, 100);
    session.current = s;
    setElapsed(0);
    setState("recording");
  };

  /** Stop listening. Resolves once every piece that can be sent has its text back. */
  const stop = async () => {
    if (recognition.current) {
      recognition.current.stop();
      return;
    }
    const s = session.current;
    if (!s) return;
    s.stopping = true;
    clearInterval(s.timer);
    setState("finishing");
    await new Promise<void>((resolve) => {
      if (s.rec?.state !== "recording") return resolve();
      s.rec.addEventListener("stop", () => resolve(), { once: true });
      s.rec.stop();
    });
    s.stream.getTracks().forEach((t) => t.stop());
    s.ctx.close().catch(() => {});
    session.current = null;
    await lastSave.current;
    // Wait for the last piece, unless it's waiting for a connection: then it sends later.
    await new Promise<void>((resolve) => {
      idle.current.push(resolve);
      setTimeout(resolve, 30_000);
      void pump();
    });
    setState("idle");
  };

  const toggle = () => (state === "recording" ? stop() : state === "idle" ? start() : undefined);

  /** Try the pieces that kept failing again. */
  const retry = async () => {
    for (const p of await piecesFor(keyRef.current)) if (p.tries >= MAX_TRIES) await savePiece({ ...p, tries: 0 });
    setError(null);
    void pump();
  };

  /** Give up on the pieces that kept failing. */
  const discard = async () => {
    for (const p of await piecesFor(keyRef.current)) if (p.tries >= MAX_TRIES) await dropPiece(p.id);
    setError(null);
    void pump();
  };

  return { supported, state, elapsed, waiting, offline, failed, error, interim, start, stop, toggle, retry, discard };
}

export type Dictation = ReturnType<typeof useDictation>;
