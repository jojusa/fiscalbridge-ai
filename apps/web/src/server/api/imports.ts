import "server-only";

import {
  AccountScopeIdSchema,
  ImportProfileSchema,
  ImportRecordSchema,
  ImportResultSchema,
  MovementSourceSchema,
  encodeContract,
  type ImportProfile,
  type ImportResult,
  type MovementSource,
  type ValidationIssue,
} from "@fiscalbridge/financial-contracts";
import { readMultipartForm } from "../http/body";
import { errorResponse, validationErrorResponse } from "../http/errors";
import { viewJson, type ApiContext, type ApiHandler } from "../http/handler";
import { proposeForCsv } from "./csv-profile";
import { DelimiterSchema, ImportPathSchema, ImportProposalFormSchema, ImportUploadFormSchema, formTextFields } from "./openapi/schemas";
import { internalError, parseWith, useCaseError, type Parsed } from "./request";

/*
 * Import endpoints (Requirements 5.2, 5.11, 17.2, 17.3, 17.7; design §9).
 *
 *   POST /api/imports          multipart/form-data
 *        file            the CSV (required; text/csv, application/csv,
 *                        text/plain, application/vnd.ms-excel,
 *                        application/octet-stream or no type)
 *        source          "bank" | "ledger" (required)
 *        profile         Import_Profile as JSON text (optional; default: the
 *                        profile proposed from the file header, as returned by
 *                        POST /api/imports/propose)
 *        accountScopeId  Account_Scope_ID (optional; default: the profile's
 *                        defaultAccountScopeId)
 *      → 201 { importId, created: true, importResult }  (new import)
 *      → 200 { importId, created: false, importResult } (same file, profile
 *        and Account_Scope_ID already imported in this session, Requirement 5.11)
 *
 *   POST /api/imports/propose  multipart/form-data: file, source, delimiter?
 *      → 200 { source, delimiter, header, dataRowCount, profile, mapping }
 *        Nothing is stored. Without `delimiter` the most frequent of `,` `;`
 *        and tab in the header line is used.
 *
 *   GET /api/imports/:importId → 200 { importId, createdAt, profileFingerprint, importResult }
 *
 * Files are read into memory only (the body is capped at 2 MB + 64 KB before
 * parsing, and the importer rejects files above 2 MB with FILE_TOO_LARGE); no
 * file system path is derived from the request (Requirement 17.7). Contract
 * values are encoded with their schemas (Minor_Units as base-10 strings).
 */

/** Accepted media types of the uploaded file part ("" = the client sent none). */
const CSV_MEDIA_TYPES: ReadonlySet<string> = new Set([
  "",
  "text/csv",
  "application/csv",
  "text/plain",
  "application/vnd.ms-excel",
  "application/octet-stream",
]);

interface UploadForm {
  readonly fields: ReadonlyMap<string, string>;
  readonly bytes: Uint8Array;
}

function fileMediaType(file: File): string {
  return (file.type.split(";", 1)[0] ?? "").trim().toLowerCase();
}

/** Reads the multipart body: exactly one `file` part plus single-valued text fields from `allowed`. */
async function readUpload(request: Request, allowed: readonly string[]): Promise<Parsed<UploadForm>> {
  const form = await readMultipartForm(request);
  if (!form.ok) return { ok: false, response: errorResponse(form.error) };

  const issues: ValidationIssue[] = [];
  const fields = new Map<string, string>();
  let file: File | undefined;
  for (const key of new Set(form.value.keys())) {
    const values = form.value.getAll(key);
    if (key !== "file" && !allowed.includes(key)) {
      issues.push({ path: `body.${key}`, code: "UNRECOGNIZED_KEY", message: "Unknown form field" });
      continue;
    }
    if (values.length !== 1) {
      issues.push({ path: `body.${key}`, code: "FIELD_REPEATED", message: "The form field must appear once" });
      continue;
    }
    const value = values[0];
    if (key === "file") {
      if (typeof value === "string" || value === undefined) {
        issues.push({ path: "body.file", code: "FILE_REQUIRED", message: "The file field must be a file upload" });
      } else {
        file = value;
      }
    } else if (typeof value === "string") {
      fields.set(key, value);
    } else {
      issues.push({ path: `body.${key}`, code: "INVALID_TYPE", message: "The form field must be text" });
    }
  }
  if (file === undefined && !issues.some((issue) => issue.path === "body.file")) {
    issues.push({ path: "body.file", code: "REQUIRED", message: "Required value is missing" });
  }
  if (issues.length > 0 || file === undefined) return { ok: false, response: validationErrorResponse(issues) };
  if (!CSV_MEDIA_TYPES.has(fileMediaType(file))) return { ok: false, response: errorResponse("UNSUPPORTED_MEDIA_TYPE") };
  return { ok: true, value: { fields, bytes: new Uint8Array(await file.arrayBuffer()) } };
}

function parseSource(fields: ReadonlyMap<string, string>): Parsed<MovementSource> {
  return parseWith(MovementSourceSchema, fields.get("source"), "body.source");
}

/** The `profile` field: JSON text holding an Import_Profile. */
function parseProfile(text: string): Parsed<ImportProfile> {
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch {
    return {
      ok: false,
      response: validationErrorResponse([{ path: "body.profile", code: "JSON_INVALID", message: "The profile must be JSON text" }]),
    };
  }
  return parseWith(ImportProfileSchema, input, "body.profile");
}

/** The JSON form of an Import_Result, or a 500 response when it breaks its schema (a server bug). */
function encodedImportResult(context: ApiContext<unknown>, importResult: ImportResult): unknown {
  const encoded = encodeContract(ImportResultSchema, importResult);
  return encoded.ok ? encoded.value : internalError(context, "IMPORT_RESULT_UNENCODABLE");
}

export const postImport: ApiHandler<Record<string, never>> = async (context) => {
  const upload = await readUpload(context.request, formTextFields(ImportUploadFormSchema));
  if (!upload.ok) return upload.response;
  const { fields, bytes } = upload.value;

  const source = parseSource(fields);
  if (!source.ok) return source.response;
  const scopeText = fields.get("accountScopeId");
  const scope = scopeText === undefined ? undefined : parseWith(AccountScopeIdSchema, scopeText, "body.accountScopeId");
  if (scope !== undefined && !scope.ok) return scope.response;

  let profile: ImportProfile;
  const profileText = fields.get("profile");
  if (profileText === undefined) {
    const proposal = proposeForCsv(bytes, source.value);
    if (!proposal.ok) return useCaseError(context, proposal.error);
    profile = proposal.value.profile;
  } else {
    const parsed = parseProfile(profileText);
    if (!parsed.ok) return parsed.response;
    profile = parsed.value;
  }

  const imported = await context.useCases.importMovements({
    sessionId: context.sessionId,
    source: source.value,
    bytes,
    profile,
    accountScopeId: scope?.value ?? profile.defaultAccountScopeId,
  });
  if (!imported.ok) return useCaseError(context, imported.error);
  const importResult = encodedImportResult(context, imported.value.importResult);
  if (importResult instanceof Response) return importResult;
  const { importId, created } = imported.value;
  return viewJson(
    { importId, created, importResult },
    { status: created ? 201 : 200, headers: { Location: `/api/imports/${encodeURIComponent(importId)}` } },
  );
};

export const postImportProposal: ApiHandler<Record<string, never>> = async (context) => {
  const upload = await readUpload(context.request, formTextFields(ImportProposalFormSchema));
  if (!upload.ok) return upload.response;
  const { fields, bytes } = upload.value;
  const source = parseSource(fields);
  if (!source.ok) return source.response;
  const delimiterText = fields.get("delimiter");
  const delimiter = delimiterText === undefined ? undefined : parseWith(DelimiterSchema, delimiterText, "body.delimiter");
  if (delimiter !== undefined && !delimiter.ok) return delimiter.response;

  const proposal = proposeForCsv(bytes, source.value, delimiter?.value);
  if (!proposal.ok) return useCaseError(context, proposal.error);
  const profile = encodeContract(ImportProfileSchema, proposal.value.profile);
  if (!profile.ok) return internalError(context, "IMPORT_PROFILE_UNENCODABLE");
  const { header, dataRowCount, mapping } = proposal.value;
  return viewJson({ source: source.value, delimiter: proposal.value.delimiter, header, dataRowCount, profile: profile.value, mapping });
};

export const getImport: ApiHandler<{ importId: string }> = async (context) => {
  const params = parseWith(ImportPathSchema, context.params, "path");
  if (!params.ok) return params.response;
  const found = await context.useCases.getImport({ sessionId: context.sessionId, importId: params.value.importId });
  if (!found.ok) return useCaseError(context, found.error);
  const encoded = encodeContract(ImportRecordSchema, found.value);
  if (!encoded.ok) return internalError(context, "IMPORT_RECORD_UNENCODABLE");
  return viewJson(encoded.value);
};
