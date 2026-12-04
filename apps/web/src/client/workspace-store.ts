import { ImportIdSchema, MovementSourceSchema, type MovementSource } from "@fiscalbridge/financial-contracts";
import { z } from "zod";
import { RuleConfigDraftSchema, type RuleConfigDraft } from "../forms/rule-config-draft";

/*
 * Browser-side workspace of the import → configure → run flow, kept in
 * `sessionStorage` (one tab, cleared when the tab closes).
 *
 * The server stays authoritative: imports and runs live in the Demo_Session on
 * the server. The browser only remembers which import IDs the user chose and
 * the Rule_Config form draft, because no use case lists a session's imports
 * and a Rule_Config is stored server-side only as part of a run. The run
 * action on /configure validates the draft (POST /api/config/validate) and
 * sends the resulting Rule_Config with the two import IDs to POST /api/runs.
 * Every value read back is validated; anything malformed is ignored. If the
 * server no longer knows an import (session expired or "Delete my data"),
 * POST /api/runs answers the uniform 404 and the screen asks for a new import.
 *
 * Stored values hold no secrets, no file content and no amounts as numbers
 * (draft amounts are decimal strings).
 */

const KEYS = {
  import: (source: MovementSource) => `fiscalbridge.import.${source}.v1`,
  draft: "fiscalbridge.ruleConfigDraft.v1",
} as const;

/** Event dispatched on `window` after every write, so mounted components can re-read. */
export const WORKSPACE_EVENT = "fiscalbridge:workspace";

export const ImportRefSchema = z.strictObject({
  importId: ImportIdSchema,
  source: MovementSourceSchema,
  fileName: z.string().max(260).optional(),
  accountScopeId: z.string().max(64).optional(),
  totalRows: z.int().min(0).optional(),
  acceptedRows: z.int().min(0).optional(),
  rejectedRows: z.int().min(0).optional(),
});
/** The import chosen for one source. */
export type ImportRef = z.infer<typeof ImportRefSchema>;

/** Minimal Storage surface (tests pass a Map-backed stand-in). */
export type KeyValueStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function defaultStore(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.sessionStorage;
  } catch {
    // Storage disabled by the browser.
    return undefined;
  }
}

function readJson(store: KeyValueStore | undefined, key: string): unknown {
  if (store === undefined) return undefined;
  try {
    const text = store.getItem(key);
    return text === null ? undefined : (JSON.parse(text) as unknown);
  } catch {
    return undefined;
  }
}

function notify(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(WORKSPACE_EVENT));
}

function writeJson(store: KeyValueStore | undefined, key: string, value: unknown): void {
  if (store === undefined) return;
  try {
    store.setItem(key, JSON.stringify(value));
  } catch {
    // Quota or disabled storage: the flow still works within the page.
  }
  notify();
}

export function loadImportRef(source: MovementSource, store: KeyValueStore | undefined = defaultStore()): ImportRef | undefined {
  const parsed = ImportRefSchema.safeParse(readJson(store, KEYS.import(source)));
  return parsed.success && parsed.data.source === source ? parsed.data : undefined;
}

export function saveImportRef(ref: ImportRef, store: KeyValueStore | undefined = defaultStore()): void {
  writeJson(store, KEYS.import(ref.source), ref);
}

export function loadRuleConfigDraft(store: KeyValueStore | undefined = defaultStore()): RuleConfigDraft | undefined {
  const parsed = RuleConfigDraftSchema.safeParse(readJson(store, KEYS.draft));
  return parsed.success ? parsed.data : undefined;
}

/** Saves the form draft (it may still be invalid: every run validates it again on the server). */
export function saveRuleConfigDraft(draft: RuleConfigDraft, store: KeyValueStore | undefined = defaultStore()): void {
  writeJson(store, KEYS.draft, draft);
}

/** Prefix of every key this app writes to `sessionStorage`. */
export const WORKSPACE_KEY_PREFIX = "fiscalbridge.";

/** Storage surface needed to enumerate keys. */
export type EnumerableStore = Pick<Storage, "length" | "key" | "removeItem">;

/**
 * Removes every `fiscalbridge.*` key ("Delete my data", Requirement 14.6), so
 * the browser no longer points at imports of the erased Demo_Session. Other
 * keys of the origin are left alone. Returns the number of keys removed.
 */
export function clearWorkspace(store: EnumerableStore | undefined = defaultStore()): number {
  if (store === undefined) return 0;
  let removed = 0;
  try {
    const keys: string[] = [];
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index);
      if (key !== null && key.startsWith(WORKSPACE_KEY_PREFIX)) keys.push(key);
    }
    for (const key of keys) {
      store.removeItem(key);
      removed += 1;
    }
  } catch {
    // Disabled storage: nothing to clear.
  }
  notify();
  return removed;
}

/** Forgets the stored draft (back to the default Rule_Config). */
export function clearRuleConfigDraft(store: KeyValueStore | undefined = defaultStore()): void {
  try {
    store?.removeItem(KEYS.draft);
  } catch {
    // Ignore disabled storage.
  }
  notify();
}
