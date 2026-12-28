import type { NoteDoc } from "./note-blocks";

export type BlockType = "text" | "bullet" | "number" | "toggle" | "heading" | "todo" | "quote" | "code" | "divider" | "image";

/**
 * One block of the steps, Notion-style. The steps are a flat list in reading order; depth nests a
 * block inside the nearest shallower block above it. A toggle at depth 0 is a part of the operation.
 * A kit, mode (technique) or consultant tag makes the block, and everything nested in it, show only
 * when that one is chosen.
 */
export type Block = {
  id: string;
  type: BlockType;
  text: string;
  depth: number;
  kit: string | null;
  technique: string | null;
  consultant: string | null;
  /** Heading level 1–3. */
  level?: number;
  /** A ticked to-do. */
  checked?: boolean;
  /** An image's address; its text is the caption. */
  url?: string;
};

export type Kit = { id: string; name: string; maker: string; url: string };
export type Technique = { id: string; name: string };
export type VideoGroup = "full" | "other";
export type Video = { id: string; title: string; url: string; source: string; note: string; group: VideoGroup };
export type Link = { id: string; title: string; url: string; source: string; note: string };
export type Question = { id: string; q: string; a: string };
/** Something you dictated after a case, kept word for word. */
export type Debrief = { id: string; at: string; text: string };

export type Content = {
  kits: Kit[];
  techniques: Technique[];
  /** This page's own consultants. */
  consultants: Consultant[];
  blocks: Block[];
  videos: Video[];
  links: Link[];
  questions: Question[];
  /** Raw debriefs, newest first. Claude files them into the page; these keep your exact words. */
  debriefs: Debrief[];
  /** The simple version's one note, as HTML: a copy made from noteDoc, for search, reading and copying. Empty until first opened. */
  note: string;
  /** The simple version's note itself: BlockNote's blocks. Null until the note is first saved from the editor. */
  noteDoc: NoteDoc | null;
};

export type Operation = {
  id: string;
  name: string;
  region: string;
  subtitle: string;
  content: Content;
  updatedAt: string;
};

export type OperationFields = Pick<Operation, "name" | "region" | "subtitle" | "content">;

export type Consultant = { id: string; name: string };

export type Filters = { kit: string; technique: string; consultant: string };

export type Proposal = { summary: string[]; operation: OperationFields; newConsultants: Consultant[] };

export type Priority = "P1" | "P2" | "P3";
export type Feedback = { id: string; text: string; priority: Priority; createdAt: string; doneAt: string | null };

export type Settings = {
  /** Added to every request to Claude. */
  instructions: string;
  /** The parts a new operation starts with. */
  parts: string[];
  /** The groups operations are filed under, in order. */
  groups: string[];
  /** Extra words for dictation to get right: implants, people, local names. */
  vocab: string[];
};
