/**
 * swls-wasm semantic-web language server as a Web Worker.
 *
 * This is the worker entry {@link createSwlsWorker} (see `swls-wasm/client`)
 * points a `new Worker(...)` at. It wires the host-agnostic
 * {@link createSwlsServer} pump to the worker's `postMessage`/`onmessage`
 * globals: both ends speak whole JSON-RPC messages (no `Content-Length`
 * framing). Incoming messages that arrive before wasm finishes initializing
 * are queued; once ready, the worker announces itself with a `swls/ready`
 * notification (clients buffer outgoing traffic until they see it).
 */
import { createSwlsServer } from "./pump.js";

let feed = null;
const queue = [];

createSwlsServer((message) => postMessage(message), {
  debug: (message) => console.log(message),
}).then((send) => {
  feed = send;
  for (const data of queue) send(data);
  queue.length = 0;
  postMessage({ jsonrpc: "2.0", method: "swls/ready" });
});

onmessage = ({ data }) => {
  if (feed) feed(data);
  else queue.push(data);
};
