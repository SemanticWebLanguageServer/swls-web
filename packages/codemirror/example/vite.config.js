// The `web`-target swls-wasm build fetches its `.wasm` via
// `new URL(..., import.meta.url)` and the worker is created the same way, both
// of which Vite handles natively — so no vite-plugin-wasm / top-level-await.
export default {
  worker: {
    format: "es",
  },
  build: {
    target: "esnext",
  },
};
