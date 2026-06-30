// Post-processes the `wasm-pack --target web` output in packages/swls-wasm:
// copies in the hand-authored JS entries (which wasm-pack does not generate)
// and rewrites package.json so the extra entries are exported and published.
//
// Run by build-wasm.sh after every `wasm-pack build`, because that directory
// is regenerated (and git-ignored) on each build.
import { readFileSync, writeFileSync, copyFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const extrasDir = dirname(fileURLToPath(import.meta.url));
const srcDir = join(extrasDir, "src");
const pkgDir = join(extrasDir, "..", "packages", "swls-wasm");

const EXTRA_FILES = [
  "index.js",
  "index.d.ts",
  "pump.js",
  "pump.d.ts",
  "worker.js",
  "client.js",
  "client.d.ts",
  "config.js",
  "config.d.ts",
];

for (const file of EXTRA_FILES) {
  copyFileSync(join(srcDir, file), join(pkgDir, file));
}

// Replace wasm-pack's default template README with our own (npm publishes
// README.md regardless of the `files` list).
copyFileSync(join(srcDir, "README.md"), join(pkgDir, "README.md"));

// wasm-bindgen emits a `swls_wasm_bg.wasm.d.ts` describing the raw wasm
// exports. In the web target nothing imports the .wasm as a typed module, and
// under classic ("node") TS resolution it would shadow consumers that import
// the .wasm as an asset URL — so drop it.
rmSync(join(pkgDir, "swls_wasm_bg.wasm.d.ts"), { force: true });

const pkgPath = join(pkgDir, "package.json");
const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));

pkg.main = "index.js";
pkg.module = "index.js";
pkg.types = "index.d.ts";
pkg.exports = {
  ".": { types: "./index.d.ts", default: "./index.js" },
  "./client": { types: "./client.d.ts", default: "./client.js" },
  "./config": { types: "./config.d.ts", default: "./config.js" },
  "./worker": "./worker.js",
  "./swls_wasm.js": { types: "./swls_wasm.d.ts", default: "./swls_wasm.js" },
  "./swls_wasm_bg.wasm": "./swls_wasm_bg.wasm",
  "./package.json": "./package.json",
};
// worker.js is the only module with top-level side effects; everything else is
// pure exports, so keep them tree-shakeable.
pkg.sideEffects = ["./worker.js"];
pkg.files = [
  "swls_wasm_bg.wasm",
  "swls_wasm.js",
  "swls_wasm.d.ts",
  ...EXTRA_FILES,
];

writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");

console.log(`finalized ${pkgPath} (version ${pkg.version})`);
