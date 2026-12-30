import type { TradingRule } from "./types";
import { updateTradingRule } from "./api";

type Identity = Pick<TradingRule, "id" | "createdAt">;
type Draft = Pick<TradingRule, "body" | "title">;
export type SaveState = "idle" | "pending" | "saving" | "saved" | "failed" | "recovered";
type Entry = {
  doc: Identity;
  draft?: Draft;
  timer?: ReturnType<typeof setTimeout>;
  running?: Promise<void>;
  state: SaveState;
};

const keyFor = (doc: Identity) => `stock-sim.note-draft.${doc.id}.${doc.createdAt}`;

// One writer per document, shared across editor mounts and route changes.
export function createDocSaves(write: typeof updateTradingRule) {
  const entries = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach(listener => listener());

  function restore(doc: TradingRule): TradingRule {
    if (doc.nodeType !== "doc") return doc;
    const key = keyFor(doc);
    let entry = entries.get(key);
    if (!entry) {
      try {
        const draft = JSON.parse(localStorage.getItem(key) ?? "null");
        if (typeof draft?.body === "string" && typeof draft.title === "string") {
          if (draft.body === doc.body && draft.title === doc.title) localStorage.removeItem(key);
          else {
            entry = { doc: { id: doc.id, createdAt: doc.createdAt }, draft, state: "recovered" };
            entries.set(key, entry);
          }
        }
      } catch { /* Storage may be unavailable. */ }
    }
    return entry?.draft ? { ...doc, ...entry.draft } : doc;
  }

  function flush(doc: Identity) {
    const key = keyFor(doc);
    const entry = entries.get(key);
    if (!entry?.draft || entry.state === "recovered" || entry.state === "failed") return;
    clearTimeout(entry.timer);
    entry.timer = undefined;
    if (entry.running) return entry.running;
    const draft = entry.draft;
    entry.state = "saving";
    entry.running = write(doc.id, draft).then(() => {
      if (entry.draft !== draft) return;
      entry.draft = undefined;
      entry.state = "saved";
      try {
        if (localStorage.getItem(key) === JSON.stringify(draft)) localStorage.removeItem(key);
      } catch { /* The server has acknowledged this version. */ }
    }).catch(() => {
      if (entry.draft === draft) entry.state = "failed";
    }).finally(() => {
      entry.running = undefined;
      if (entry.state === "pending" && !entry.timer) void flush(doc);
      notify();
    });
    notify();
    return entry.running;
  }

  function schedule(doc: TradingRule, draft: Draft, immediate = false) {
    const key = keyFor(doc);
    const entry: Entry = entries.get(key) ?? { doc: { id: doc.id, createdAt: doc.createdAt }, state: "idle" };
    entries.set(key, entry);
    clearTimeout(entry.timer);
    entry.draft = draft;
    entry.state = "pending";
    try {
      localStorage.setItem(key, JSON.stringify(draft));
    } catch {
      immediate = true;
    }
    if (immediate) void flush(doc);
    else entry.timer = setTimeout(() => flush(doc), 600);
    notify();
  }

  function forget(doc: TradingRule) {
    const key = keyFor(doc);
    clearTimeout(entries.get(key)?.timer);
    entries.delete(key);
    try { localStorage.removeItem(key); } catch { /* No local storage. */ }
  }

  return {
    schedule, restore, flush, forget,
    async drain() {
      await Promise.all([...entries.values()].map(async entry => {
        while (entries.get(keyFor(entry.doc)) === entry && (entry.running || entry.state === "pending")) {
          await flush(entry.doc);
        }
      }));
    },
    state: (doc: TradingRule | null) => doc ? entries.get(keyFor(doc))?.state ?? "idle" : "idle",
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export const docSaves = createDocSaves(updateTradingRule);
