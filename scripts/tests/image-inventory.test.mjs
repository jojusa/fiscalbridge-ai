// Focused tests for the Docker image inventory (FB-RELEASE-PREP-01): the classification of image paths.
import { describe, expect, it } from "vitest";
import { forbiddenMatches } from "../image-inventory.mjs";

describe("image inventory classification", () => {
  it.each([
    ["/app/node_modules/sharp/package.json", "sharp"],
    ["/app/apps/web/node_modules/sharp/lib/index.js", "sharp"],
    ["/app/node_modules/@img/sharp-libvips-linux-x64/lib/libvips-cpp.so.8", "@img (sharp binaries, libvips)"],
    ["/usr/local/lib/libvips-cpp.so.42", "libvips"],
    ["/app/node_modules/@img/sharp-linux-x64/lib/sharp-linux-x64.node", "sharp native add-on"],
    ["/app/node_modules/lightningcss-linux-x64-gnu/lightningcss.linux-x64-gnu.node", "lightningcss"],
    ["/app/node_modules/axe-core/axe.js", "axe-core"],
    ["/app/node_modules/@playwright/test/index.js", "playwright"],
    ["/app/node_modules/typescript/lib/tsc.js", "typescript"],
  ])("flags %s", (path, name) => {
    expect(forbiddenMatches(path)).toContain(name);
  });

  it.each([
    "/app/node_modules/next/package.json",
    "/app/node_modules/react/index.js",
    "/app/node_modules/@next/env/package.json",
    "/app/node_modules/@swc/helpers/package.json",
    "/app/node_modules/detect-libc/package.json",
    "/app/apps/web/public/third-party-licenses/zod-MIT.txt",
    "/usr/lib/x86_64-linux-gnu/libc.so.6",
    "/usr/local/bin/node",
  ])("accepts %s", (path) => {
    expect(forbiddenMatches(path)).toEqual([]);
  });
});