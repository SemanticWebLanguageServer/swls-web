import init, { WasmLsp } from "./swls_wasm.js";

/**
 * Boots the swls wasm LSP and wires it to a host transport.
 *
 * Host-agnostic: the caller decides how outgoing messages are delivered
 * (`post`) and feeds incoming messages into the returned function. Both
 * directions exchange whole JSON-RPC messages with no `Content-Length`
 * framing — `post` receives already-parsed objects, and the returned feed
 * accepts either a parsed object or a raw JSON string.
 *
 * Used directly by non-DOM hosts (e.g. a VS Code `worker_threads` server or
 * the web-extension host); browser consumers get this wrapped in a Worker via
 * {@link createSwlsWorker} (see `swls-wasm/client`).
 *
 * @param {(message: unknown) => void} post
 *   Called with each outgoing JSON-RPC message (already parsed).
 * @param {{
 *   debug?: (message: string) => void,
 *   wasm?: string | URL | Request | BufferSource | WebAssembly.Module,
 * }} [options]
 *   `debug` is the server's debug-log sink. `wasm` overrides the module/URL
 *   forwarded to the wasm `init()` (defaults to the sibling
 *   `swls_wasm_bg.wasm`); pass it when the host cannot fetch that sibling
 *   itself (e.g. Node, which can't `fetch` a `file://` URL).
 * @returns {Promise<(data: unknown) => void>}
 *   Resolves once wasm is initialized to a function that feeds one incoming
 *   message (object or string) to the server.
 */
export async function createSwlsServer(post, options = {}) {
  const { debug, wasm } = options;
  await init(wasm === undefined ? undefined : { module_or_path: wasm });
  const lsp = new WasmLsp((message) => post(JSON.parse(message)), debug);
  return (data) =>
    lsp.send(typeof data === "string" ? data : JSON.stringify(data));
}
