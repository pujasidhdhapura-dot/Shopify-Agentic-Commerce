/**
 * Builds the storefront chat widget: widget/agent-chat.js (readable source)
 * -> extensions/agent-chat/assets/agent-chat.js (minified, what Shopify
 * serves). Theme app extensions aren't bundled by Shopify, and Theme Check
 * limits app block JavaScript to 10 KB, so the asset is minified here.
 *
 *   npm run build:widget          write the asset
 *   npm run build:widget -- --check   fail if the asset is out of date
 */
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { transformWithEsbuild } from "vite";

const root = new URL("..", import.meta.url);
const source = fileURLToPath(new URL("widget/agent-chat.js", root));
const target = fileURLToPath(
  new URL("extensions/agent-chat/assets/agent-chat.js", root),
);
const MAX_BYTES = 10_000;

export async function buildWidget() {
  const code = await readFile(source, "utf8");
  const result = await transformWithEsbuild(code, source, {
    loader: "js",
    minify: true,
    target: "es2017",
    legalComments: "none",
  });
  return `/* Built from widget/agent-chat.js by scripts/build-widget.mjs. Do not edit. */\n/* eslint-disable */\n${result.code}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const built = await buildWidget();
  const bytes = Buffer.byteLength(built);
  if (bytes > MAX_BYTES) {
    console.error(`agent-chat.js is ${bytes} B, over the ${MAX_BYTES} B limit`);
    process.exit(1);
  }
  if (process.argv.includes("--check")) {
    const current = await readFile(target, "utf8").catch(() => "");
    if (current !== built) {
      console.error(
        "extensions/agent-chat/assets/agent-chat.js is out of date: run npm run build:widget",
      );
      process.exit(1);
    }
    console.log(`agent-chat.js is up to date (${bytes} B)`);
  } else {
    await writeFile(target, built);
    console.log(
      `Wrote extensions/agent-chat/assets/agent-chat.js (${bytes} B)`,
    );
  }
}
