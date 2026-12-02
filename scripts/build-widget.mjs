/**
 * Builds the storefront chat widget: widget/*.js (readable source) ->
 * extensions/agent-chat/assets/*.js (minified, what Shopify serves). Theme
 * app extensions aren't bundled by Shopify, and Theme Check limits app block
 * JavaScript to 10 KB, so each file is minified and kept under that size:
 *   - agent-chat.js      the chat bubble (the block's script)
 *   - agent-checkout.js  the checkout step, loaded only when needed
 *
 *   npm run build:widget          write the asset
 *   npm run build:widget -- --check   fail if the asset is out of date
 */
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { transformWithEsbuild } from "vite";

const root = new URL("..", import.meta.url);
const FILES = ["agent-chat.js", "agent-checkout.js"];
const MAX_BYTES = 10_000;

const sourceOf = (name) => fileURLToPath(new URL(`widget/${name}`, root));
const targetOf = (name) =>
  fileURLToPath(new URL(`extensions/agent-chat/assets/${name}`, root));

export async function buildWidget(name) {
  const source = sourceOf(name);
  const code = await readFile(source, "utf8");
  const result = await transformWithEsbuild(code, source, {
    loader: "js",
    minify: true,
    target: "es2017",
    legalComments: "none",
  });
  return `/* Built from widget/${name} by scripts/build-widget.mjs. Do not edit. */\n/* eslint-disable */\n${result.code}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let failed = false;
  for (const name of FILES) {
    const built = await buildWidget(name);
    const bytes = Buffer.byteLength(built);
    if (bytes > MAX_BYTES) {
      console.error(`${name} is ${bytes} B, over the ${MAX_BYTES} B limit`);
      failed = true;
      continue;
    }
    if (process.argv.includes("--check")) {
      const current = await readFile(targetOf(name), "utf8").catch(() => "");
      if (current !== built) {
        console.error(
          `extensions/agent-chat/assets/${name} is out of date: run npm run build:widget`,
        );
        failed = true;
        continue;
      }
      console.log(`${name} is up to date (${bytes} B)`);
    } else {
      await writeFile(targetOf(name), built);
      console.log(`Wrote extensions/agent-chat/assets/${name} (${bytes} B)`);
    }
  }
  if (failed) process.exit(1);
}
