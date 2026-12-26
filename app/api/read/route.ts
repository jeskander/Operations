import { readRoute } from "@/shared/reading";

export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";

/** Shared file reading (shared/reading.ts): screenshots Tesseract first then Claude, PDFs, Word and text. */
export const { POST } = readRoute();
