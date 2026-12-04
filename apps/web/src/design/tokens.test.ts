import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { COLORS, CONTRAST_PAIRINGS, FONTS, SPACING_BASE, TONES } from "./tokens";

const globalsCss = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");

/** Value of a CSS custom property declared in globals.css, or undefined. */
function cssVariable(name: string): string | undefined {
  const escaped = name.replace(/[-]/g, "\\-");
  const match = new RegExp(`${escaped}:\\s*([^;]+);`).exec(globalsCss);
  return match?.[1]?.trim();
}

// WCAG 2.2 relative luminance and contrast ratio (sRGB).
function channel(value: number): number {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
function luminance(hex: string): number {
  const rgb = [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16));
  const [r = 0, g = 0, b = 0] = rgb.map(channel);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrastRatio(a: string, b: string): number {
  const [lighter, darker] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (lighter + 0.05) / (darker + 0.05);
}

describe("design tokens", () => {
  it("globals.css declares every color token with the value of tokens.ts", () => {
    const mismatches = Object.entries(COLORS)
      .filter(([key, hex]) => cssVariable(`--color-fb-${key}`)?.toUpperCase() !== hex.toUpperCase())
      .map(([key]) => key);
    expect(mismatches).toEqual([]);
  });

  it("globals.css declares every badge tone with the value of tokens.ts", () => {
    const mismatches = Object.entries(TONES).flatMap(([tone, parts]) =>
      Object.entries(parts)
        .filter(([part, hex]) => cssVariable(`--color-tone-${tone}-${part}`)?.toUpperCase() !== hex.toUpperCase())
        .map(([part]) => `${tone}-${part}`),
    );
    expect(mismatches).toEqual([]);
  });

  it("globals.css uses the documented font stacks and 4 px spacing base", () => {
    expect(cssVariable("--font-display")).toBe(FONTS.display);
    expect(cssVariable("--font-body")).toBe(FONTS.body);
    expect(cssVariable("--font-mono")).toBe(FONTS.mono);
    expect(cssVariable("--spacing")).toBe(SPACING_BASE);
  });

  it.each(CONTRAST_PAIRINGS.map((pairing) => [pairing.name, pairing] as const))(
    "%s meets its WCAG contrast minimum",
    (_name, pairing) => {
      expect(contrastRatio(pairing.foreground, pairing.background)).toBeGreaterThanOrEqual(pairing.minimum);
    },
  );
});
