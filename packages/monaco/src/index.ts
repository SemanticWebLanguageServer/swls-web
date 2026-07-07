import { LogLevel } from "@codingame/monaco-vscode-api";
import {
  BrowserMessageReader,
  BrowserMessageWriter,
} from "vscode-languageclient/browser.js";
import {
  EditorApp,
  type EditorAppConfig,
} from "monaco-languageclient/editorApp";
import {
  LanguageClientWrapper,
  type LanguageClientConfig,
} from "monaco-languageclient/lcwrapper";
import {
  MonacoVscodeApiWrapper,
  type MonacoVscodeApiConfig,
} from "monaco-languageclient/vscodeApiWrapper";
import { ILanguageExtensionPoint } from "@codingame/monaco-vscode-api/vscode/vs/editor/common/languages/language";
import { editor } from "@codingame/monaco-vscode-editor-api";

import * as monaco from "@codingame/monaco-vscode-editor-api";
import { URI } from "@codingame/monaco-vscode-api/vscode/vs/base/common/uri";
import { registerExtension } from "@codingame/monaco-vscode-api/extensions";
import { configureDefaultWorkerFactory } from "monaco-languageclient/workerFactory";
import { createSwlsWorker } from "swls-wasm/client";
import type { SwlsConfig } from "swls-wasm/config";

// The minimal editor-api entry (and the service overrides the wrapper loads)
// never pull in the editor's format contribution, so `editor.formatOnType` /
// `editor.formatOnPaste` are dead options until `FormatOnType` is registered.
// This side-effect import registers it into the shared editor contribution
// registry the editor reads from.
import "@codingame/monaco-vscode-api/vscode/vs/editor/contrib/format/browser/formatActions";

/**
 * Teaches the editor about the semantic-token types swls emits that are not in
 * VSCode's standard set: `langTag` (RDF language tags such as the `en` in
 * `"hi"@en`) and `boolean` (`true` / `false` literals).
 *
 * Monaco colors semantic tokens by resolving each token *type* against the
 * active theme; a type VSCode has never heard of resolves to nothing, so those
 * tokens stay in the default foreground under every theme (unlike the standard
 * types `keyword`, `string`, `namespace`, ... which have built-in scope
 * mappings). Registering a codeless extension fixes that two ways:
 *
 *  - `superType` lets each type inherit a color from themes that define
 *    semantic-token rules by super type.
 *  - `semanticTokenScopes` maps each type to TextMate scopes that every
 *    built-in theme colors — `storage.modifier` (matching CodeMirror's
 *    `langTag -> modifier`) and `constant.language.boolean` are colored in the
 *    classic *and* modern, light *and* dark default themes — so highlighting
 *    works out of the box regardless of the selected theme.
 *
 * The `id`s must match swls' semantic-token legend exactly.
 */
async function registerSwlsSemanticTokenTypes(): Promise<void> {
  const { whenReady } = registerExtension(
    {
      name: "swls-semantic-tokens",
      publisher: "swls",
      version: "1.0.0",
      engines: { vscode: "*" },
      contributes: {
        semanticTokenTypes: [
          {
            id: "langTag",
            superType: "type",
            description: 'RDF language tag, e.g. the `en` in `"hi"@en`.',
          },
          {
            id: "boolean",
            superType: "keyword",
            description: "Boolean literal (`true` / `false`).",
          },
        ],
        semanticTokenScopes: [
          {
            scopes: {
              langTag: ["storage.modifier"],
              boolean: ["constant.language.boolean"],
            },
          },
        ],
      },
    },
    undefined,
    { system: true },
  );
  await whenReady();
}

/**
 * Default way to setup the vscode api, adding turtle, sparql and jsonld extensions.
 */
export async function setupVscodeApi() {
  // Setup the default VSCode API wrapper
  const vscodeApiConfig: MonacoVscodeApiConfig = {
    // "extended" loads the TextMate + theme service overrides (and the built-in
    // themes). Both are required here: the theme services provide the "Modern"
    // color themes, and the TextMate service registers the semantic-token-type
    // extension point that `registerSwlsSemanticTokenTypes` relies on. The
    // previous `"default"` value is not a valid OverallConfigType ('extended' |
    // 'classic'); it silently fell through to the classic monarch path, leaving
    // the Modern themes and the swls token-type contribution inactive.
    $type: "extended",
    // Register the standard Monaco worker loaders (TextEditorWorker,
    // TextMateWorker). Without this the wrapper installs a factory with no
    // loaders, so every worker request throws "Unimplemented worker" and Monaco
    // runs the worker code on the main thread ("Could not create web worker(s)"),
    // which can freeze the UI.
    monacoWorkerFactory: configureDefaultWorkerFactory,
    viewsConfig: {
      $type: "EditorService",
    },
    logLevel: LogLevel.Info,
    userConfiguration: {
      json: JSON.stringify({
        // "editor.experimental.asyncTokenization": true,
        "editor.semanticHighlighting.enabled": true,
        // swls advertises an on-type formatting provider; enable it client-side.
        "editor.formatOnType": true,
        // The classic "Visual Studio" themes leave most semantic-token scopes
        // (namespace, property, enum, variable, ...) at the default foreground,
        // so RDF prefixes/classes/predicates render uncolored. The "Modern"
        // themes assign colors to those scopes, giving full highlighting.
        "workbench.colorTheme": "Default Light Modern",
      }),
    },
    advanced: {
      loadThemes: true,
      enforceSemanticHighlighting: true,
    },
  };
  const apiWrapper = new MonacoVscodeApiWrapper(vscodeApiConfig);
  await apiWrapper.start();

  await registerSwlsSemanticTokenTypes();

  monaco.languages.register(turtleExtension);
  monaco.languages.register(sparqlLdExtension);
  monaco.languages.register(jsonLdExtension);
  monaco.languages.register(trigExtension);
  monaco.languages.register(n3Extension);
}

// Configuration types forwarded to the server as
// `initialize.initializationOptions`. Defined once in `swls-wasm` and
// re-exported here so the editor packages agree on the accepted shape.
export type {
  SwlsConfig,
  SwlsFormatOptions,
  SwlsDisabledFeature,
  SwlsCompletionConfig,
  SwlsPrefixFormat,
} from "swls-wasm/config";

/**
 * Options forwarded to the swls language server as
 * `initialize.initializationOptions`.
 *
 * @deprecated Use {@link SwlsConfig} instead; kept as an alias for
 * backwards compatibility.
 */
export type LspOptions = SwlsConfig;

/**
 * Sets up the semantic web language server that can handle the provided language ids.
 *
 * Spins up the swls-wasm language server in a dedicated Web Worker internally.
 */
export async function setupLsp(
  options: SwlsConfig,
  ...languageIds: string[]
): Promise<LanguageClientWrapper> {
  const worker = createSwlsWorker();

  await new Promise<void>((res) => {
    const f = (m: MessageEvent) => {
      if (m.data.method == "swls/ready") {
        res();
        worker.removeEventListener("message", f);
      }
    };
    worker.addEventListener("message", f);
  });

  const reader = new BrowserMessageReader(worker);
  const writer = new BrowserMessageWriter(worker);

  const languageClientConfig: LanguageClientConfig = {
    languageId: "swls",
    clientOptions: {
      documentSelector: languageIds,
      initializationOptions: options,
    },
    connection: {
      options: {
        $type: "WorkerDirect",
        worker,
      },
      messageTransports: { reader, writer },
    },
  };

  // Start language client wrapper
  const languageClientWrapper = new LanguageClientWrapper(languageClientConfig);
  await languageClientWrapper.start();
  return languageClientWrapper;
}

export const turtleExtension: ILanguageExtensionPoint = {
  id: "turtle",
  extensions: [".ttl", ".owl", ".nt"],
  aliases: ["Turtle", "turtle"],
  mimetypes: ["text/turtle"],
};
export const jsonLdExtension: ILanguageExtensionPoint = {
  id: "jsonld",
  extensions: [".jsonld"],
  aliases: ["JSON-LD", "turtle"],
  mimetypes: ["application/ld+json"],
};

export const sparqlLdExtension: ILanguageExtensionPoint = {
  id: "sparql",
  extensions: [".sq", ".rq", ".ru", ".sparql"],
  aliases: ["SPARQL"],
  mimetypes: [
    "application/sparql-query",
    "application/sparql",
    "application/sparql-update",
  ],
};

export const trigExtension: ILanguageExtensionPoint = {
  id: "trig",
  extensions: [".trig"],
  aliases: ["TriG", "trig"],
  mimetypes: ["application/trig"],
};

export const n3Extension: ILanguageExtensionPoint = {
  id: "n3",
  extensions: [".n3"],
  aliases: ["N3", "Notation3"],
  mimetypes: ["text/n3", "text/rdf+n3"],
};

/**
 * Adds an editor to the html element
 */
export async function addEditor(
  uri: string,
  code: string,
  extension: ILanguageExtensionPoint,
  container: HTMLElement,
): Promise<EditorApp> {
  const editorAppConfig: EditorAppConfig = {
    codeResources: {},
    editorOptions: {
      "semanticHighlighting.enabled": true,
      inlayHints: { enabled: "on" },
      formatOnType: true,
    },
  };

  const editorApp = new EditorApp(editorAppConfig);

  await editorApp.start(container);

  const model = editor.createModel(code, extension.id, URI.parse(uri));
  editorApp.getEditor()!.setModel(model);
  return editorApp;
}
