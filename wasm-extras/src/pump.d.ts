/**
 * Boots the swls wasm LSP and wires it to a host transport.
 *
 * Host-agnostic: the caller decides how outgoing messages are delivered
 * (`post`) and feeds incoming messages into the returned function. Both
 * directions exchange whole JSON-RPC messages with no `Content-Length`
 * framing — `post` receives already-parsed objects, and the returned feed
 * accepts either a parsed object or a raw JSON string.
 *
 * @param post Called with each outgoing JSON-RPC message (already parsed).
 * @param options.debug The server's debug-log sink.
 * @param options.wasm Overrides the module/URL forwarded to the wasm `init()`
 *   (defaults to the sibling `swls_wasm_bg.wasm`); pass it when the host cannot
 *   fetch that sibling itself (e.g. Node, which can't `fetch` a `file://` URL).
 * @returns Resolves once wasm is initialized to a function that feeds one
 *   incoming message (object or string) to the server.
 */
export function createSwlsServer(
  post: (message: unknown) => void,
  options?: {
    debug?: (message: string) => void;
    wasm?: string | URL | Request | BufferSource | WebAssembly.Module;
  },
): Promise<(data: unknown) => void>;
