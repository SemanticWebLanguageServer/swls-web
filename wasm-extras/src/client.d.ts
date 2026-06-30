/**
 * Creates a Web Worker running the swls language server (browser/web hosts).
 *
 * The returned worker speaks whole JSON-RPC messages over `postMessage` (no
 * `Content-Length` framing) and emits a `{ method: "swls/ready" }` notification
 * once the wasm has finished initializing.
 *
 * @param options Extra worker options; `type` is always `"module"`.
 */
export function createSwlsWorker(options?: Omit<WorkerOptions, "type">): Worker;
