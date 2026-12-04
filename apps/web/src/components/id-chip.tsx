// Identifier chip (FB-UX-01): the short form of a long ID with the full value
// kept reachable. The full ID is in the `title` attribute, in a visually hidden
// copy for assistive technology (when the visible text is a shortened hash) and
// on the clipboard through the copy button. It is also shown whole on the match
// detail screen. Display only: links, API calls and exports always use the full
// ID, never the short form.

import { abbreviateId } from "../format/identifier";
import { t } from "../i18n/t";
import { CopyIdButton } from "./copy-id-button";

export type IdKind = "movement" | "match" | "anomaly" | "run";

export interface IdChipProps {
  readonly id: string;
  readonly kind: IdKind;
  /**
   * Text to show instead of the shortened ID, for example the External_ID of a
   * movement. The full ID stays in `title` and on the clipboard.
   */
  readonly display?: string;
  /** Hides the copy button (for dense lists that offer the ID elsewhere). */
  readonly copy?: boolean;
  /** Shows the whole ID (wrapping if needed) with a copy button, for detail screens. */
  readonly full?: boolean;
}

export function IdChip({ id, kind, display, copy = true, full = false }: IdChipProps) {
  const short = abbreviateId(id);
  const kindLabel = t(`id.kind.${kind}`);
  if (full) {
    return (
      <span className="inline-flex max-w-full items-start gap-1" data-id-kind={kind}>
        <code className="min-w-0 font-mono text-sm break-all text-fb-text">{id}</code>
        {copy ? <CopyIdButton value={id} label={t("id.copyAria", { kind: kindLabel, id: short })} /> : null}
      </span>
    );
  }
  return (
    <span className="inline-flex max-w-full items-center gap-1 align-middle" data-id-kind={kind}>
      <code className="min-w-0 truncate font-mono text-xs text-fb-text" title={id}>
        {display === undefined ? (
          <>
            <span aria-hidden="true">{short}</span>
            <span className="sr-only">{id}</span>
          </>
        ) : (
          display
        )}
      </code>
      {copy ? <CopyIdButton value={id} label={t("id.copyAria", { kind: kindLabel, id: display ?? short })} /> : null}
    </span>
  );
}
