import importMetaUrlPlugin from "@codingame/esbuild-import-meta-url-plugin";
import wasm from "vite-plugin-wasm";
import topLevelAwait from "vite-plugin-top-level-await";

export default {
  worker: {
    format: "es",
  },
  plugins: [wasm(), topLevelAwait(), importMetaUrlPlugin],
  optimizeDeps: {
    // The monaco-vscode-api extensions (e.g. the built-in themes) load their
    // resources via `new URL("./resources/...", import.meta.url)`. During dev,
    // Vite pre-bundles those deps with esbuild, which rewrites `import.meta.url`
    // and breaks the resource paths (theme JSONs 404). Running the plugin here
    // too keeps those URLs pointing at served assets.
    esbuildOptions: {
      plugins: [importMetaUrlPlugin],
    },
  },
  build: {
    target: "esnext",
  },
  resolve: {
    dedupe: ["vscode"],
  },
};
