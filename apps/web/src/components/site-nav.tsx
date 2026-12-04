"use client";

// Header navigation to every screen of Requirement 11.1 (match detail is
// reached from the match lists). The current screen carries
// `aria-current="page"`. Links wrap on narrow viewports, so the header never
// scrolls horizontally (Requirement 11.12).

import Link from "next/link";
import { usePathname } from "next/navigation";
import { t, type MessageKey } from "../i18n/t";

export interface NavItem {
  readonly href: string;
  readonly labelKey: MessageKey;
}

export const NAV_ITEMS: readonly NavItem[] = Object.freeze([
  { href: "/", labelKey: "nav.home" },
  { href: "/import/bank", labelKey: "nav.importBank" },
  { href: "/import/ledger", labelKey: "nav.importLedger" },
  { href: "/configure", labelKey: "nav.configure" },
  { href: "/dashboard", labelKey: "nav.dashboard" },
  { href: "/reconciled", labelKey: "nav.reconciled" },
  { href: "/pending", labelKey: "nav.pending" },
  { href: "/anomalies", labelKey: "nav.anomalies" },
  { href: "/review", labelKey: "nav.review" },
  { href: "/export", labelKey: "nav.export" },
]);

/** True when `pathname` is the item's screen or one of its sub-routes. */
export function isCurrent(href: string, pathname: string): boolean {
  return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
}

export function SiteNav() {
  const pathname = usePathname();
  return (
    <nav aria-label={t("nav.label")}>
      <ul className="flex flex-wrap gap-x-1 gap-y-1 text-sm">
        {NAV_ITEMS.map((item) => {
          const current = isCurrent(item.href, pathname);
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                prefetch={false}
                aria-current={current ? "page" : undefined}
                className={`block rounded-fb-sm px-2 py-1 ${current ? "bg-fb-on-ink font-semibold text-fb-ink" : "text-fb-on-ink-muted hover:bg-white/10 hover:text-fb-on-ink"}`}
              >
                {t(item.labelKey)}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
