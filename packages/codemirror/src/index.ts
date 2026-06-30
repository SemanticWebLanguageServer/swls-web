import { EditorState, Extension, Compartment, Text } from "@codemirror/state";
import {
  EditorView,
  ViewPlugin,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  drawSelection,
  dropCursor,
  rectangularSelection,
  crosshairCursor,
} from "@codemirror/view";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from "@codemirror/commands";
import {
  defaultHighlightStyle,
  syntaxHighlighting,
  indentOnInput,
  bracketMatching,
  foldGutter,
  foldKeymap,
} from "@codemirror/language";
import {
  autocompletion,
  completionKeymap,
  closeBrackets,
  closeBracketsKeymap,
  snippet,
  insertCompletionText,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  type CompletionSource,
} from "@codemirror/autocomplete";
import { lintKeymap, setDiagnostics, type Diagnostic } from "@codemirror/lint";
import {
  LSPClient,
  LSPPlugin,
  type LSPClientConfig,
  type LSPClientExtension,
  type Transport,
  hoverTooltips,
  signatureHelp,
  formatKeymap,
  renameKeymap,
  jumpToDefinitionKeymap,
  findReferencesKeymap,
  signatureKeymap,
} from "@codemirror/lsp-client";
import type * as lsp from "vscode-languageserver-protocol";

import { semanticTokens } from "./semantic-tokens.js";
import type { SwlsConfig } from "swls-wasm/config";
import { createSwlsWorker } from "swls-wasm/client";

export { semanticTokens, defaultTokenTypeTags } from "./semantic-tokens.js";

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
export type SwlsOptions = SwlsConfig;

export {
  LSPClient,
  formatDocument,
  formatKeymap,
  renameSymbol,
  renameKeymap,
  jumpToDefinition,
  jumpToDeclaration,
  jumpToTypeDefinition,
  jumpToImplementation,
  jumpToDefinitionKeymap,
  findReferences,
  findReferencesKeymap,
  showSignatureHelp,
  signatureKeymap,
} from "@codemirror/lsp-client";

/**
 * A semantic-web language understood by the language server.
 */
export interface SwlsLanguage {
  /** Identifier sent to the LSP (matches the server `languageId`). */
  id: string;
  /** File extensions associated with this language. */
  extensions: string[];
  /** MIME types associated with this language. */
  mimetypes: string[];
}

export const turtle: SwlsLanguage = {
  id: "turtle",
  extensions: [".ttl", ".owl", ".nt"],
  mimetypes: ["text/turtle"],
};

export const jsonLd: SwlsLanguage = {
  id: "jsonld",
  extensions: [".jsonld"],
  mimetypes: ["application/ld+json"],
};

export const sparql: SwlsLanguage = {
  id: "sparql",
  extensions: [".sq", ".rq", ".ru", ".sparql"],
  mimetypes: [
    "application/sparql-query",
    "application/sparql",
    "application/sparql-update",
  ],
};

export const trig: SwlsLanguage = {
  id: "trig",
  extensions: [".trig"],
  mimetypes: ["application/trig"],
};

export const n3: SwlsLanguage = {
  id: "n3",
  extensions: [".n3"],
  mimetypes: ["text/n3", "text/rdf+n3"],
};

/**
 * Resolves external resources the language server asks for through its
 * `custom/readFile` request (ontologies, SHACL shapes, prefix definitions, ...).
 *
 * The default implementation fetches `http(s)` URLs. Override it to serve
 * locally-generated files or apply custom resolution.
 */
export interface SwlsFileSystem {
  readFile(uri: string): Promise<string | null> | string | null;
}

async function defaultReadFile(uri: string): Promise<string | null> {
  if (/^https?:/i.test(uri)) {
    try {
      const res = await fetch(uri);
      return res.ok ? await res.text() : null;
    } catch {
      return null;
    }
  }
  return null;
}

function offsetAt(doc: Text, pos: lsp.Position): number {
  const line = doc.line(Math.min(Math.max(pos.line + 1, 1), doc.lines));
  return Math.min(line.from + pos.character, line.to);
}

/** Applies a set of LSP text edits to a plain string and returns the result. */
function applyLspEdits(content: string, edits: lsp.TextEdit[]): string {
  let doc = Text.of(content.split("\n"));
  const changes = edits
    .map((edit) => ({
      from: offsetAt(doc, edit.range.start),
      to: offsetAt(doc, edit.range.end),
      insert: edit.newText,
    }))
    .sort((a, b) => b.from - a.from);
  for (const change of changes) {
    doc = doc.replace(
      change.from,
      change.to,
      Text.of(change.insert.split("\n")),
    );
  }
  return doc.toString();
}

/**
 * Wraps a {@link Worker} (running the swls-wasm language server, e.g. one
 * created with `createSwlsWorker` from `swls-wasm/client`) in a {@link Transport} that
 * the {@link LSPClient} can talk to.
 *
 * Besides translating between the worker's parsed JSON objects and the client's
 * serialized strings, this transport also answers the server→client requests
 * swls relies on (`custom/readFile`, `workspace/applyEdit`, ...). The generic
 * client rejects all of these with `MethodNotFound`, which would prevent the
 * server from loading ontologies/prefixes and from emitting diagnostics.
 */
export function workerTransport(
  worker: Worker,
  initializationOptions?: SwlsConfig,
  fs: SwlsFileSystem = { readFile: defaultReadFile },
  onSemanticTokensRefresh?: () => void,
): Transport {
  const handlers = new Set<(value: string) => void>();
  // Files the server writes through `workspace/applyEdit`, served back to it on
  // subsequent `custom/readFile` requests (e.g. `virtual://swls/...`).
  const virtualFiles = new Map<string, string>();

  // The worker imports wasm at the top level and signals `swls/ready` once it
  // has finished initializing. Until then, buffer outgoing messages.
  let ready = false;
  const outbox: string[] = [];
  const dispatch = (message: string) => {
    if (ready) worker.postMessage(message);
    else outbox.push(message);
  };
  const flush = () => {
    ready = true;
    for (const message of outbox) worker.postMessage(message);
    outbox.length = 0;
  };

  const post = (message: unknown) =>
    worker.postMessage(JSON.stringify(message));
  const respond = (id: number | string, result: unknown) =>
    post({ jsonrpc: "2.0", id, result });

  const handleServerRequest = async (msg: any): Promise<void> => {
    const { id, method, params } = msg;
    switch (method) {
      case "custom/readFile": {
        const uri: string = params.url;
        if (virtualFiles.has(uri)) {
          respond(id, { content: virtualFiles.get(uri) });
          return;
        }
        const content = await fs.readFile(uri);
        respond(id, content != null ? { content } : { error: "not found" });
        return;
      }
      case "workspace/applyEdit": {
        const edit = params.edit ?? {};
        if (edit.changes) {
          for (const [uri, edits] of Object.entries(edit.changes)) {
            virtualFiles.set(
              uri,
              applyLspEdits(
                virtualFiles.get(uri) ?? "",
                edits as lsp.TextEdit[],
              ),
            );
          }
        }
        if (Array.isArray(edit.documentChanges)) {
          for (const change of edit.documentChanges) {
            const uri = change.textDocument?.uri;
            if (uri && change.edits) {
              virtualFiles.set(
                uri,
                applyLspEdits(virtualFiles.get(uri) ?? "", change.edits),
              );
            }
          }
        }
        respond(id, { applied: true });
        return;
      }
      case "custom/readDir":
      case "custom/glob":
        respond(id, []);
        return;
      case "custom/isFile":
      case "custom/isDir":
        respond(id, false);
        return;
      case "workspace/semanticTokens/refresh":
        respond(id, null);
        onSemanticTokensRefresh?.();
        return;
      default:
        post({
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: "Method not implemented" },
        });
        return;
    }
  };

  worker.onmessage = ({ data }) => {
    const msg = typeof data === "string" ? JSON.parse(data) : data;
    // The worker signals readiness once wasm has been instantiated; release
    // any buffered messages then.
    if (msg && msg.method === "swls/ready") {
      flush();
      return;
    }
    // A server→client request has both an `id` and a `method`. Handle those
    // here instead of forwarding them to the client (which only knows how to
    // reject them).
    if (msg && "id" in msg && "method" in msg) {
      void handleServerRequest(msg);
      return;
    }
    const message = typeof data === "string" ? data : JSON.stringify(data);
    for (const handler of handlers) handler(message);
  };

  return {
    send(message: string) {
      if (initializationOptions) {
        try {
          const parsed = JSON.parse(message);
          if (parsed.method === "initialize") {
            parsed.params = { ...parsed.params, initializationOptions };
            message = JSON.stringify(parsed);
          }
        } catch {
          // Not JSON we care about; forward verbatim.
        }
      }
      dispatch(message);
    },
    subscribe(handler) {
      handlers.add(handler);
    },
    unsubscribe(handler) {
      handlers.delete(handler);
    },
  };
}

export interface SwlsClientOptions extends SwlsConfig {
  /** Resolver for `custom/readFile` requests. Defaults to fetching URLs. */
  fs?: SwlsFileSystem;
  /** Extra config forwarded to the underlying {@link LSPClient}. */
  config?: LSPClientConfig;
}

function toSeverity(severity?: number): Diagnostic["severity"] {
  switch (severity) {
    case 2:
      return "warning";
    case 3:
      return "info";
    case 4:
      return "hint";
    default:
      return "error";
  }
}

/**
 * Debounced syncing of local edits to the server (replicates the private
 * `autoSync` plugin that ships with `@codemirror/lsp-client`), so the server
 * re-validates after the user types.
 */
const swlsAutoSync = ViewPlugin.fromClass(
  class {
    private pending = -1;
    update(update: { docChanged: boolean; view: EditorView }) {
      if (update.docChanged) {
        if (this.pending > -1) clearTimeout(this.pending);
        this.pending = window.setTimeout(() => {
          this.pending = -1;
          LSPPlugin.get(update.view)?.client.sync();
        }, 500);
      }
    }
    destroy() {
      if (this.pending > -1) clearTimeout(this.pending);
    }
  },
);

/**
 * Diagnostics handler for swls.
 *
 * `@codemirror/lsp-client`'s built-in `serverDiagnostics()` drops any
 * `publishDiagnostics` whose `version` differs from the editor's document
 * version. swls always reports `version: 0`, while CodeMirror's workspace
 * increments the version on every edit, so the built-in handler would discard
 * every diagnostic after the first change. This handler skips that version
 * check while keeping the same (synced-doc relative) position mapping.
 */
export function swlsDiagnostics(): LSPClientExtension {
  return {
    clientCapabilities: {
      textDocument: { publishDiagnostics: {} },
    },
    notificationHandlers: {
      "textDocument/publishDiagnostics": (client, params) => {
        const file = client.workspace.getFile(params.uri);
        const view = file?.getView();
        const plugin = view ? LSPPlugin.get(view) : null;
        if (!view || !plugin) return false;
        view.dispatch(
          setDiagnostics(
            view.state,
            params.diagnostics.map((item: lsp.Diagnostic) => ({
              from: plugin.unsyncedChanges.mapPos(
                plugin.fromPosition(item.range.start, plugin.syncedDoc),
              ),
              to: plugin.unsyncedChanges.mapPos(
                plugin.fromPosition(item.range.end, plugin.syncedDoc),
              ),
              severity: toSeverity(item.severity),
              message: item.message,
            })),
          ),
        );
        return true;
      },
    },
    editorExtension: swlsAutoSync,
  };
}

/**
 * Listeners notified when the server requests a semantic-tokens refresh
 * (`workspace/semanticTokens/refresh`), keyed by the client they belong to.
 */
const refreshListeners = new WeakMap<LSPClient, Set<() => void>>();

/**
 * Registers a callback invoked whenever the server asks for a semantic-tokens
 * refresh. Returns a disposer.
 */
export function onSemanticTokensRefresh(
  client: LSPClient,
  listener: () => void,
): () => void {
  let set = refreshListeners.get(client);
  if (!set) {
    set = new Set();
    refreshListeners.set(client, set);
  }
  set.add(listener);
  return () => set!.delete(listener);
}

/**
 * Creates an {@link LSPClient} connected to the swls language server running in
 * the given worker, and starts the initialization handshake.
 *
 * {@link swlsDiagnostics} is registered here so the client installs the
 * `textDocument/publishDiagnostics` handler (diagnostics are not part of
 * {@link swls}).
 */
export function createSwlsClient(
  worker?: Worker,
  options: SwlsClientOptions = {},
): LSPClient {
  const { fs, config, ...initializationOptions } = options;
  const client = new LSPClient({
    ...config,
    extensions: [swlsDiagnostics(), ...(config?.extensions ?? [])],
  });
  client.connect(
    workerTransport(
      worker ?? createSwlsWorker(),
      initializationOptions,
      fs,
      () => refreshListeners.get(client)?.forEach((listener) => listener()),
    ),
  );
  return client;
}

const kindToType: Record<number, string> = {
  1: "text",
  2: "method",
  3: "function",
  4: "class",
  5: "property",
  6: "variable",
  7: "class",
  8: "interface",
  9: "namespace",
  10: "property",
  11: "keyword",
  12: "constant",
  13: "constant",
  14: "keyword",
  16: "constant",
  20: "constant",
  21: "constant",
  22: "class",
  25: "type",
};

function lspToSnippet(text: string): string {
  return text.replace(
    /\\([$}\\])|\$(\d+)/g,
    (_m, esc, field) => esc || `\${${field}}`,
  );
}

function positionInDoc(doc: Text, pos: lsp.Position): number | null {
  if (pos.line < 0 || pos.line >= doc.lines) return null;
  const line = doc.line(pos.line + 1);
  if (pos.character < 0 || pos.character > line.length) return null;
  return line.from + pos.character;
}

function completionRange(
  context: CompletionContext,
  items: lsp.CompletionItem[],
  defaults: lsp.CompletionList["itemDefaults"],
): { from: number; to: number } {
  const item0 = items[0];
  const range = defaults?.editRange
    ? "insert" in defaults.editRange
      ? defaults.editRange.insert
      : defaults.editRange
    : item0.textEdit
      ? "range" in item0.textEdit
        ? item0.textEdit.range
        : item0.textEdit.insert
      : null;
  if (!range) {
    return (
      context.state.wordAt(context.pos) ?? {
        from: context.pos,
        to: context.pos,
      }
    );
  }
  const line = context.state.doc.lineAt(context.pos);
  return {
    from: line.from + range.start.character,
    to: line.from + range.end.character,
  };
}

/**
 * A completion source that queries the swls language server.
 *
 * Unlike `@codemirror/lsp-client`'s built-in source, it applies an item's
 * `additionalTextEdits` (e.g. the `@prefix` line that must be inserted at the
 * top of the document) even when the completion is a snippet.
 */
export const swlsCompletionSource: CompletionSource = (context) => {
  const plugin = context.view ? LSPPlugin.get(context.view) : null;
  if (!plugin) return null;

  const triggers =
    plugin.client.serverCapabilities?.completionProvider?.triggerCharacters ??
    [];
  const triggerChar = context.state.sliceDoc(context.pos - 1, context.pos);
  let completionContext: lsp.CompletionContext;
  if (context.explicit) {
    completionContext = { triggerKind: 1 };
  } else if (triggers.includes(triggerChar)) {
    completionContext = { triggerKind: 2, triggerCharacter: triggerChar };
  } else if (/[\w]/.test(triggerChar)) {
    completionContext = { triggerKind: 1 };
  } else {
    return null;
  }

  plugin.client.sync();
  const params: lsp.CompletionParams = {
    textDocument: { uri: plugin.uri },
    position: plugin.toPosition(context.pos),
    context: completionContext,
  };

  return plugin.client
    .request<
      lsp.CompletionParams,
      lsp.CompletionList | lsp.CompletionItem[] | null
    >("textDocument/completion", params)
    .then((result): CompletionResult | null => {
      if (!result) return null;
      const items = Array.isArray(result) ? result : result.items;
      if (!items.length) return null;
      const defaults = Array.isArray(result) ? undefined : result.itemDefaults;
      const { from, to } = completionRange(context, items, defaults);

      const options = items.map((item): Completion => {
        const text =
          item.textEdit?.newText ??
          item.textEditText ??
          item.insertText ??
          item.label;
        const insertTextFormat =
          item.insertTextFormat ?? defaults?.insertTextFormat;
        const isSnippet = insertTextFormat === 2;

        const extraEdits: { from: number; to: number; insert: string }[] = [];
        for (const edit of item.additionalTextEdits ?? []) {
          const editFrom = positionInDoc(context.state.doc, edit.range.start);
          const editTo = positionInDoc(context.state.doc, edit.range.end);
          if (editFrom != null && editTo != null)
            extraEdits.push({
              from: editFrom,
              to: editTo,
              insert: edit.newText,
            });
        }

        const option: Completion = {
          label: item.filterText || item.label,
          displayLabel: item.label,
          type: item.kind ? kindToType[item.kind] : undefined,
          detail: item.detail || item.labelDetails?.description,
          apply: (view, completion, applyFrom, applyTo) => {
            if (isSnippet) {
              snippet(lspToSnippet(text))(view, completion, applyFrom, applyTo);
              // The extra edits (prefix insertion) sit before the cursor, so a
              // follow-up transaction keeps their positions valid.
              if (extraEdits.length) view.dispatch({ changes: extraEdits });
            } else {
              const base = insertCompletionText(
                view.state,
                text,
                applyFrom,
                applyTo,
              );
              view.dispatch(
                base,
                extraEdits.length ? { changes: extraEdits } : {},
              );
            }
          },
        };
        if (item.documentation) {
          option.info = () => {
            const dom = document.createElement("div");
            dom.classList.add("cm-lsp-documentation");
            dom.innerHTML = plugin.docToHTML(item.documentation!);
            return dom;
          };
        }
        return option;
      });

      return {
        from,
        to,
        options,
        validFor: /^[\w:.\-#/]*$/,
      };
    });
};

/**
 * The set of CodeMirror editor extensions that wire an editor to the swls
 * language server: completion (with prefix insertion), diagnostics, hover and
 * signature help.
 */
export function swls(
  client: LSPClient,
  uri: string,
  language: SwlsLanguage,
): Extension {
  return [
    client.plugin(uri, language.id),
    autocompletion(),
    EditorState.languageData.of(() => [{ autocomplete: swlsCompletionSource }]),
    hoverTooltips(),
    signatureHelp(),
    semanticTokens(),
  ];
}

/**
 * Keymap binding the swls language-server commands (format, rename, jump to
 * definition, find references, signature help).
 */
export function swlsKeymap(): Extension {
  return keymap.of([
    ...formatKeymap,
    ...renameKeymap,
    ...jumpToDefinitionKeymap,
    ...findReferencesKeymap,
    ...signatureKeymap,
  ]);
}

/**
 * A reasonable default set of CodeMirror 6 extensions, mirroring
 * `basic-setup` but assembled from the individual modules so the
 * dependency surface stays explicit.
 */
export function basicSetup(): Extension {
  return [
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    history(),
    foldGutter(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
    bracketMatching(),
    closeBrackets(),
    rectangularSelection(),
    crosshairCursor(),
    highlightActiveLine(),
    keymap.of([
      ...closeBracketsKeymap,
      ...defaultKeymap,
      ...historyKeymap,
      ...foldKeymap,
      ...completionKeymap,
      ...lintKeymap,
      indentWithTab,
    ]),
  ];
}

export interface EditorOptions {
  /** Initial document contents. */
  doc?: string;
  /** DOM element the editor is mounted into. */
  parent: HTMLElement;
  /** URI identifying this document to the language server. */
  uri: string;
  /** Language this document is written in. */
  language: SwlsLanguage;
  /** A connected swls client (see {@link createSwlsClient}). */
  client: LSPClient;
  /** Extra extensions appended after the swls extensions. */
  extensions?: Extension[];
}

/** Compartment used to swap the swls extension at runtime. */
export const swlsCompartment = new Compartment();

/**
 * Creates a CodeMirror 6 editor configured for a semantic-web language and
 * connected to the swls language server.
 */
export function createEditor(options: EditorOptions): EditorView {
  const state = EditorState.create({
    doc: options.doc ?? "",
    extensions: [
      basicSetup(),
      swlsCompartment.of(swls(options.client, options.uri, options.language)),
      swlsKeymap(),
      ...(options.extensions ?? []),
    ],
  });

  return new EditorView({
    state,
    parent: options.parent,
  });
}
