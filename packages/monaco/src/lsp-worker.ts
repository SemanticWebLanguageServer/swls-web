/**
 * swls-wasm semantic-web language server running as a Web Worker.
 *
 * Both ends speak whole JSON-RPC messages: the language client talks to us over
 * `postMessage` (no framing), and `swls-wasm` now handles the `Content-Length`
 * wire framing internally. So this worker is just a thin pipe between the two.
 */
import type { WasmLsp } from "swls-wasm";

let lsp: Promise<WasmLsp> | undefined;
const getLsp = () =>
  (lsp ??= import("swls-wasm").then(
    (mod) =>
      new mod.WasmLsp(
        (message: string) => postMessage(JSON.parse(message)),
        console.log,
      ),
  ));

onmessage = async ({ data }) => {
  const server = await getLsp();
  server.send(typeof data === "string" ? data : JSON.stringify(data));
};
