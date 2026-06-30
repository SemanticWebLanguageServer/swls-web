import {
  StateField,
  StateEffect,
  RangeSetBuilder,
  type Extension,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";
import { highlightingFor } from "@codemirror/language";
import { tags, type Tag } from "@lezer/highlight";
import { LSPPlugin, type LSPClient } from "@codemirror/lsp-client";
import type * as lsp from "vscode-languageserver-protocol";

import { onSemanticTokensRefresh } from "./index.js";

/**
 * Maps the semantic-token type names advertised by swls to `@lezer/highlight`
 * tags, so the colors come from whichever highlight style the editor uses.
 *
 * swls legend (token types):
 * `boolean`, `langTag`, `comment`, `enumMember`, `enum`, `keyword`,
 * `namespace`, `number`, `property`, `string`, `variable`.
 */
export const defaultTokenTypeTags: Record<string, Tag | readonly Tag[]> = {
  boolean: tags.bool,
  langTag: tags.modifier,
  comment: tags.comment,
  enumMember: tags.constant(tags.variableName),
  enum: tags.className,
  keyword: tags.keyword,
  namespace: tags.namespace,
  number: tags.number,
  property: tags.propertyName,
  string: tags.string,
  variable: tags.variableName,
};

const setSemanticTokens = StateEffect.define<DecorationSet>();

const semanticTokensField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(value, tr) {
    value = value.map(tr.changes);
    for (const effect of tr.effects) {
      if (effect.is(setSemanticTokens)) value = effect.value;
    }
    return value;
  },
  provide: (field) => EditorView.decorations.from(field),
});

function decodeTokens(
  view: EditorView,
  legend: lsp.SemanticTokensLegend,
  data: number[],
  tokenTypeTags: Record<string, Tag | readonly Tag[]>,
): DecorationSet {
  const doc = view.state.doc;
  const ranges: { from: number; to: number; cls: string }[] = [];

  let line = 0;
  let char = 0;
  for (let i = 0; i + 5 <= data.length; i += 5) {
    const deltaLine = data[i];
    const deltaChar = data[i + 1];
    const length = data[i + 2];
    const typeIndex = data[i + 3];

    if (deltaLine === 0) {
      char += deltaChar;
    } else {
      line += deltaLine;
      char = deltaChar;
    }

    if (line < 0 || line >= doc.lines || length <= 0) continue;
    const typeName = legend.tokenTypes[typeIndex];
    const tag = typeName ? tokenTypeTags[typeName] : undefined;
    if (!tag) continue;
    const cls = highlightingFor(view.state, Array.isArray(tag) ? tag : [tag]);
    if (!cls) continue;

    const docLine = doc.line(line + 1);
    const from = Math.min(docLine.from + char, docLine.to);
    const to = Math.min(from + length, docLine.to);
    if (to <= from) continue;
    ranges.push({ from, to, cls });
  }

  ranges.sort((a, b) => a.from - b.from || a.to - b.to);
  const builder = new RangeSetBuilder<Decoration>();
  for (const range of ranges) {
    builder.add(range.from, range.to, Decoration.mark({ class: range.cls }));
  }
  return builder.finish();
}

interface SemanticTokensConfig {
  /** Debounce (ms) before re-requesting tokens after an edit. Default 300. */
  debounce?: number;
  /** Override the token type → highlight tag mapping. */
  tokenTypeTags?: Record<string, Tag | readonly Tag[]>;
}

const semanticTokensPlugin = (config: SemanticTokensConfig = {}) =>
  ViewPlugin.fromClass(
    class {
      private pending = -1;
      private generation = 0;
      private unsubscribe: (() => void) | undefined;
      private readonly debounce = config.debounce ?? 300;
      private readonly tokenTypeTags =
        config.tokenTypeTags ?? defaultTokenTypeTags;

      constructor(private readonly view: EditorView) {
        const client = LSPPlugin.get(view)?.client;
        if (client) {
          this.unsubscribe = onSemanticTokensRefresh(client, () =>
            this.request(),
          );
        }
        this.request();
      }

      update(update: ViewUpdate) {
        if (update.docChanged) this.schedule();
      }

      schedule() {
        if (this.pending > -1) clearTimeout(this.pending);
        this.pending = window.setTimeout(() => {
          this.pending = -1;
          this.request();
        }, this.debounce);
      }

      request() {
        const plugin = LSPPlugin.get(this.view);
        const provider =
          plugin?.client.serverCapabilities?.semanticTokensProvider;
        if (!plugin || !provider) return;
        const legend = (provider as lsp.SemanticTokensOptions).legend;
        if (!legend) return;

        const generation = ++this.generation;
        plugin.client.sync();
        plugin.client
          .request<lsp.SemanticTokensParams, lsp.SemanticTokens | null>(
            "textDocument/semanticTokens/full",
            { textDocument: { uri: plugin.uri } },
          )
          .then((result) => {
            // Drop stale responses superseded by a newer request.
            if (!result || generation !== this.generation) return;
            this.view.dispatch({
              effects: setSemanticTokens.of(
                decodeTokens(this.view, legend, result.data, this.tokenTypeTags),
              ),
            });
          })
          .catch((err) => {
            // Best-effort: the first request often times out while the server
            // is still loading ontologies. A `semanticTokens/refresh` (or the
            // next edit) re-requests, so this is not surfaced to the user.
            if (typeof console !== "undefined")
              console.debug("swls: semantic tokens request failed", err);
          });
      }

      destroy() {
        if (this.pending > -1) clearTimeout(this.pending);
        this.unsubscribe?.();
      }
    },
  );

/**
 * CodeMirror extension that highlights the document using the swls language
 * server's semantic tokens (`textDocument/semanticTokens/full`). Tokens are
 * re-requested after edits and whenever the server asks for a refresh.
 */
export function semanticTokens(config: SemanticTokensConfig = {}): Extension {
  return [semanticTokensField, semanticTokensPlugin(config)];
}
