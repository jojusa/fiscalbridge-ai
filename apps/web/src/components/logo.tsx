// FiscalBridge AI logo: two ledger columns joined by a bridge arc (original
// artwork, no third-party marks). The same drawing is in src/app/icon.svg.

import { t } from "../i18n/t";

export interface LogoProps {
  readonly className?: string;
  /** Decorative when the logo sits next to the visible product name. */
  readonly decorative?: boolean;
}

export function LogoMark({ className, decorative = false }: LogoProps) {
  return (
    <svg
      viewBox="0 0 32 32"
      width="32"
      height="32"
      className={className}
      role={decorative ? undefined : "img"}
      aria-hidden={decorative ? "true" : undefined}
      aria-label={decorative ? undefined : t("a11y.logo")}
      focusable="false"
    >
      <rect width="32" height="32" rx="8" fill="#1E2A4A" />
      <path d="M6 22a10 10 0 0 1 20 0" fill="none" stroke="#0FB5A6" strokeWidth="3" strokeLinecap="round" />
      <path d="M9 24V14M23 24V14" stroke="#FFFFFF" strokeWidth="2.5" strokeLinecap="round" />
      <path d="M6 26h20" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}
