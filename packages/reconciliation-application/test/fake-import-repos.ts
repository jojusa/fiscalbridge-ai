import {
  err,
  ok,
  type AuditRecord,
  type DemoSessionId,
  type ImportDedupeKey,
  type ImportId,
  type ImportRecord,
  type Result,
} from "@fiscalbridge/financial-contracts";
import type {
  AuditAppendErrorCode,
  AuditLogRepo,
  ImportInsertErrorCode,
  ImportInsertOptions,
  ImportInsertOutcome,
  ImportResultRepo,
} from "../src/ports.js";

/**
 * Minimal in-test ImportResultRepo and AuditLogRepo that follow the Port TSDoc.
 * They cannot be the In_Memory_Adapter because reconciliation-application must
 * not import reconciliation-persistence. Both share one set of existing session
 * IDs, so tests can model a missing or erased session.
 */

function dedupeKeyOf(key: ImportDedupeKey): string {
  return JSON.stringify([key.source, key.fileContentHash, key.profileFingerprint, key.accountScopeId]);
}

function dedupeKeyOfRecord(record: ImportRecord): string {
  return dedupeKeyOf({
    source: record.importResult.profile.source,
    fileContentHash: record.importResult.fileContentHash,
    profileFingerprint: record.profileFingerprint,
    accountScopeId: record.importResult.accountScopeId,
  });
}

export class FakeImportRepo implements ImportResultRepo {
  readonly records = new Map<DemoSessionId, ImportRecord[]>();
  #storedMovements = 0;

  /** `maxStoredMovements` models the process-wide Max_Stored_Movements capacity limit. */
  constructor(
    private readonly sessions: ReadonlySet<DemoSessionId>,
    private readonly maxStoredMovements = 500_000,
    private readonly audit?: FakeAuditLogRepo,
  ) {}

  insert(
    sessionId: DemoSessionId,
    record: ImportRecord,
    options: ImportInsertOptions,
  ): Promise<Result<ImportInsertOutcome, ImportInsertErrorCode>> {
    if (!this.sessions.has(sessionId)) return Promise.resolve(err("SESSION_NOT_FOUND"));
    const stored = this.records.get(sessionId) ?? [];
    const key = dedupeKeyOfRecord(record);
    const existing = stored.find((candidate) => dedupeKeyOfRecord(candidate) === key);
    if (existing !== undefined) return Promise.resolve(ok({ record: structuredClone(existing), created: false }));
    if (stored.some((candidate) => candidate.importId === record.importId)) return Promise.resolve(err("IMPORT_ID_EXISTS"));
    if (stored.length >= options.maxImportsPerSession) return Promise.resolve(err("SESSION_LIMIT_EXCEEDED"));
    const movements = record.importResult.movements.length;
    if (this.#storedMovements + movements > this.maxStoredMovements) return Promise.resolve(err("CAPACITY_EXCEEDED"));
    this.records.set(sessionId, [...stored, structuredClone(record)]);
    this.#storedMovements += movements;
    for (const auditRecord of options.auditRecords ?? []) void this.audit?.append(sessionId, auditRecord);
    return Promise.resolve(ok({ record: structuredClone(record), created: true }));
  }

  get(sessionId: DemoSessionId, importId: ImportId): Promise<ImportRecord | undefined> {
    const found = this.records.get(sessionId)?.find((record) => record.importId === importId);
    return Promise.resolve(found === undefined ? undefined : structuredClone(found));
  }

  findByDedupeKey(sessionId: DemoSessionId, key: ImportDedupeKey): Promise<ImportRecord | undefined> {
    const wanted = dedupeKeyOf(key);
    const found = this.records.get(sessionId)?.find((record) => dedupeKeyOfRecord(record) === wanted);
    return Promise.resolve(found === undefined ? undefined : structuredClone(found));
  }

  count(sessionId: DemoSessionId): Promise<number> {
    return Promise.resolve(this.records.get(sessionId)?.length ?? 0);
  }
}

export class FakeAuditLogRepo implements AuditLogRepo {
  readonly records = new Map<DemoSessionId, AuditRecord[]>();

  constructor(private readonly sessions: ReadonlySet<DemoSessionId>) {}

  append(sessionId: DemoSessionId, record: AuditRecord): Promise<Result<void, AuditAppendErrorCode>> {
    if (!this.sessions.has(sessionId)) return Promise.resolve(err("SESSION_NOT_FOUND"));
    this.records.set(sessionId, [...(this.records.get(sessionId) ?? []), structuredClone(record)]);
    return Promise.resolve(ok(undefined));
  }

  canAppend(sessionId: DemoSessionId): Promise<Result<void, AuditAppendErrorCode>> {
    return Promise.resolve(this.sessions.has(sessionId) ? ok(undefined) : err("SESSION_NOT_FOUND"));
  }
  list(sessionId: DemoSessionId): Promise<readonly AuditRecord[]> {
    return Promise.resolve(structuredClone(this.records.get(sessionId) ?? []));
  }
}
