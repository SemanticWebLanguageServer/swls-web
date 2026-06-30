/**
 * Creates a Web Worker running the swls language server (browser/web hosts).
 *
 * The returned worker speaks whole JSON-RPC messages over `postMessage` (no
 * `Content-Length` framing) and emits a `{ method: "swls/ready" }` notification
 * once the wasm has finished initializing.
 *
 * Kept in its own entry (`swls-wasm/client`) rather than the package root so
 * that Node/bundler consumers importing `swls-wasm` never pull in a nested
 * `Worker`/wasm chunk they don't use.
 *
 * @param {WorkerOptions} [options] Extra worker options; `type` is always
 *   `"module"`. (Kept after the spread so bundlers can statically read `type`.)
 * @returns {Worker}
 */
export function createSwlsWorker(options) {
  return new Worker(new URL("./worker.js", import.meta.url), {
    ...options,
    type: "module",
  });
}
