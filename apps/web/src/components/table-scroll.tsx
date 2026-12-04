// Horizontal scroll container of a table (Requirement 11.12). A scrollable
// region must be reachable with the keyboard, so it is focusable, has the
// `region` role and an accessible name. The page itself never scrolls
// horizontally: wide tables scroll inside this container.

import type { ReactNode } from "react";
import { t } from "../i18n/t";
import { ui } from "./ui";

export interface TableScrollProps {
  /** Name of the table, announced as "{label} (scrollable)". */
  readonly label: string;
  readonly children: ReactNode;
  /** Extra classes, for example a maximum height with vertical scrolling. */
  readonly className?: string;
}

export function TableScroll({ label, children, className }: TableScrollProps) {
  return (
    <div className={`${ui.tableWrap} ${className ?? ""}`} role="region" aria-label={t("table.scrollRegion", { caption: label })} tabIndex={0}>
      {children}
    </div>
  );
}
