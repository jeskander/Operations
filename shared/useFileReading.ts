"use client";

import { useRef, useState } from "react";

/*
 * Client side of the shared file reading (canonical copy in Theatres). Turns files from the
 * paperclip, photo, camera, a drop or a paste into text via /api/read, one at a time so the
 * text lands in the order the files were added.
 */

/** What the paperclip takes. */
export const FILE_ACCEPT = "image/*,.docx,.pdf,.txt,.md,.csv,.rtf,application/pdf,text/plain";

/** Vercel caps a request at 4.5 MB, and base64 adds a third. */
const MAX_BYTES = 3_200_000;
const IMAGE_EDGE = 2400;

export type ReadKind = "image" | "docx" | "pdf" | "txt";

export function fileKind(file: File): ReadKind | null {
  const name = file.name.toLowerCase();
  if (file.type.startsWith("image/")) return "image";
  if (name.endsWith(".docx")) return "docx";
  if (name.endsWith(".pdf") || file.type === "application/pdf") return "pdf";
  if (/\.(txt|md|csv|rtf)$/.test(name) || file.type.startsWith("text/")) return "txt";
  return null;
}

const toBase64 = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(new Error("Couldn't open the file"));
    reader.readAsDataURL(blob);
  });

/** Scale a photo or screenshot down to a sensible size, as JPEG (PNG kept for screenshots). */
export async function shrinkImage(file: File, edge = IMAGE_EDGE): Promise<{ mediaType: string; data: string }> {
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return { mediaType: file.type || "image/jpeg", data: await toBase64(file) };
  const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const type = file.type === "image/png" && scale === 1 ? "image/png" : "image/jpeg";
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, type, 0.88));
  return { mediaType: type, data: await toBase64(blob ?? file) };
}

export function useFileReading({ onText, url = "/api/read" }: { onText: (text: string, file: File) => void; url?: string }) {
  const [reading, setReading] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const onTextRef = useRef(onText);
  onTextRef.current = onText;

  const readOne = async (file: File) => {
    const kind = fileKind(file);
    if (!kind) {
      setError(`Can't read ${file.name}. Use Word, PDF, text or an image.`);
      return;
    }
    setReading((n) => n + 1);
    try {
      let mediaType: string | undefined;
      let data: string;
      if (kind === "image") ({ mediaType, data } = await shrinkImage(file));
      else {
        if (file.size > MAX_BYTES) throw new Error("it's over 3 MB. Paste the text, or add it in parts.");
        data = await toBase64(file);
      }
      const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind, mediaType, data }) });
      const body = (await res.json().catch(() => null)) as { text?: string; error?: string } | null;
      if (!res.ok) throw new Error(body?.error ?? "something went wrong");
      const text = body?.text?.trim();
      if (!text) throw new Error("no text was found in it.");
      onTextRef.current(text, file);
    } catch (e) {
      setError(`Couldn't read ${kind === "image" ? "the image" : file.name}: ${(e as Error).message}`);
    } finally {
      setReading((n) => n - 1);
    }
  };

  /** Read each file into text, in order. */
  const read = (files: File[]) => {
    setError(null);
    for (const f of files) queue.current = queue.current.then(() => readOne(f));
    return queue.current;
  };

  return { reading, error, read, clearError: () => setError(null) };
}

/** A heading for text read from a file, e.g. "From screenshot" or "From referral.pdf". */
export const fromLabel = (file: File) => (file.type.startsWith("image/") ? "From screenshot" : `From ${file.name}`);
