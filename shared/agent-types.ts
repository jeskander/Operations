/*
 * The shared agent's conversation, the same in all four apps (canonical copy in Theatres).
 * Used by the panel (shared/Agent.tsx) and the server (shared/agent-server.ts).
 */

/** Something the agent is reading: a patient, an operation page or an encounter. */
export type AgentChip = {
  id: string;
  label: string;
  /** The agent picked this itself from what was said; marked until the surgeon has seen it. */
  picked?: boolean;
  /** Added with + or @: stays when the surgeon moves to another record. */
  extra?: boolean;
};

export type AgentSource = { title: string; url?: string };

export type AgentItem =
  | { id: string; kind: "user"; text: string }
  | { id: string; kind: "text"; text: string; sources?: AgentSource[] }
  | { id: string; kind: "divider"; text: string }
  /** Something new to paste or keep: a letter, an email, a request. */
  | { id: string; kind: "draft"; label: string; text: string; plain?: boolean }
  /** A change to text that exists. Nothing changes until it's applied. */
  | {
      id: string;
      kind: "change";
      recordId: string;
      recordLabel: string;
      field: string;
      fieldLabel: string;
      before: string;
      after: string;
      /** Readable versions for the card, when the stored value isn't text (e.g. a structured page). */
      beforeText?: string;
      afterText?: string;
      summary?: string;
      state: "open" | "applied" | "dismissed" | "stale";
    }
  /** The agent isn't sure which record was meant: it asks, never guesses. */
  | { id: string; kind: "choice"; text: string; options: AgentChip[]; chosen?: string }
  | { id: string; kind: "error"; text: string };

/** One line of the reply stream (newline-delimited JSON). */
export type AgentEvent =
  | { type: "item"; item: AgentItem }
  | { type: "delta"; id: string; text: string }
  | { type: "patch"; id: string; patch: Partial<AgentItem> }
  | { type: "chips"; chips: AgentChip[] }
  | { type: "done" }
  | { type: "error"; message: string };

export type AgentRequest = {
  text: string;
  /** What the surgeon has on screen now. */
  onScreen: AgentChip | null;
  /** The chips above the input box: what the agent reads. */
  chips: AgentChip[];
  web: boolean;
};

export type AgentApply = { id: string; op: "apply" | "undo" | "dismiss" | "choose"; option?: string };

// ---------- Track changes ----------

export type DiffPart = { same?: string; del?: string; ins?: string };

const words = (s: string) => s.match(/\s+|[^\s]+/g) ?? [];

/** Word-level difference between two texts, for the change card. */
export function diffWords(before: string, after: string): DiffPart[] {
  const a = words(before);
  const b = words(after);
  // Trim the common start and end so long notes stay quick.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const parts: DiffPart[] = [];
  const push = (k: keyof DiffPart, t: string) => {
    if (!t) return;
    const last = parts[parts.length - 1];
    if (last && last[k] !== undefined && Object.keys(last).length === 1) last[k] += t;
    else parts.push({ [k]: t });
  };
  push("same", a.slice(0, start).join(""));
  if (midA.length * midB.length > 250_000) {
    push("del", midA.join(""));
    push("ins", midB.join(""));
  } else {
    // Longest common subsequence over the changed middle.
    const n = midA.length;
    const m = midB.length;
    const L: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = midA[i] === midB[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && midA[i] === midB[j]) {
        push("same", midA[i]);
        i++;
        j++;
      } else if (j < m && (i === n || L[i][j + 1] >= L[i + 1][j])) push("ins", midB[j++]);
      else push("del", midA[i++]);
    }
  }
  push("same", a.slice(endA).join(""));
  return parts;
}

/** How much of the text changed, 0 to 1: long rewrites show the new version instead of track changes. */
export function changedShare(parts: DiffPart[]): number {
  let changed = 0;
  let total = 0;
  for (const p of parts) {
    const t = (p.same ?? "").length + (p.del ?? "").length + (p.ins ?? "").length;
    total += t;
    if (!p.same) changed += t;
  }
  return total ? changed / total : 0;
}
