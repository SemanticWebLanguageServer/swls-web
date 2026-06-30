// Shared configuration types describing the swls language server's
// `initialize.initializationOptions` (the server deserializes them into its
// Rust `Config` / `LocalConfig`). Consumed by the editor integration packages
// (`swls-codemirror`, `swls-monaco`) so the accepted options stay in one place.
//
// This is a type-only module; see `config.js` for the (empty) runtime entry.

/**
 * Per-language toggles for `textDocument/formatting`. Formatting is enabled by
 * default for Turtle only; every other language is off unless enabled here.
 */
export interface SwlsFormatOptions {
  /** Enable Turtle formatting (default: `true`). */
  turtle?: boolean;
  /** Enable TriG formatting (default: `false`). */
  trig?: boolean;
  /** Enable N3 formatting (default: `false`). */
  n3?: boolean;
  /** Enable JSON-LD formatting (default: `false`). */
  jsonld?: boolean;
}

/**
 * Editor features and diagnostics that can be switched off individually through
 * the {@link SwlsConfig.disabled} list. Mirrors the server's `Disabled` enum.
 */
export type SwlsDisabledFeature =
  /** SHACL shape validation. */
  | "shapes"
  // --- diagnostics ---
  /** Predicate/object IRIs that use an undeclared prefix. */
  | "undefined_prefix"
  /** Prefixes that are declared but never used. */
  | "unused_prefix"
  /** Properties under a `closed_namespaces` namespace that are unknown to the
   * ontology and not in `allowed_properties`. */
  | "namespace_properties"
  /** Syntax/parse errors. */
  | "syntax_diagnostics"
  // --- completion ---
  /** Master switch for `textDocument/completion`. */
  | "completion"
  /** Keyword completion (e.g. `@prefix`, `@context`). */
  | "completion_keyword"
  /** RDF class-name completion (e.g. after `a `/`rdf:type`). */
  | "completion_class"
  /** RDF property/predicate-name completion. */
  | "completion_property"
  /** Prefix-name completion sourced from bundled LOV / prefix.cc data. */
  | "completion_prefix"
  /** Subject-IRI completion reusing subjects already in the document (Turtle). */
  | "completion_subject"
  // --- hover ---
  /** Master switch for `textDocument/hover`. */
  | "hover"
  /** Hover showing the inferred RDF type(s) of the term under the cursor. */
  | "hover_type"
  /** Hover showing ontology documentation for an RDF class IRI. */
  | "hover_class"
  /** Hover showing ontology documentation for a property/predicate IRI. */
  | "hover_property"
  /** Hover explaining a property accepted via the `allowed_properties` list. */
  | "hover_excluded_property"
  // --- navigation / editing ---
  /** Master switch for `textDocument/definition`. */
  | "goto_definition"
  /** Components.js-specific goto-definition for component/module/parameter IRIs. */
  | "goto_definition_components_js"
  /** `textDocument/typeDefinition`. */
  | "goto_type_definition"
  /** `textDocument/references`. */
  | "references"
  /** `textDocument/rename`. */
  | "rename"
  /** Semantic tokens. */
  | "semantic_tokens"
  /** `textDocument/formatting`. */
  | "format"
  /** Auto-insert of a missing prefix/context declaration while typing `prefix:`. */
  | "prefix_auto_insert"
  /** Master switch for `textDocument/codeAction`. */
  | "code_action"
  /** "Organize Imports" quick-fix that sorts `@prefix` declarations (Turtle). */
  | "code_action_organize_imports"
  /** "Extract blank node" / "Inline named blank node" quick-fixes. */
  | "code_action_blank_node_refactor"
  /** Inlay hints. */
  | "inlay_hint";

/**
 * Controls how property completion filters candidates by domain.
 *
 * - `"loose"` / `"none"`: suggest any property, ignoring the subject's type.
 * - `"strict"`: only suggest properties whose domain matches the subject's
 *   type (or any property when the type cannot be determined).
 * - `{ loose: [...] }`: strict overall, but loose for properties whose IRI
 *   starts with one of the listed namespaces.
 * - `{ strict: [...] }`: loose overall, but strict for properties whose IRI
 *   starts with one of the listed namespaces.
 */
export type SwlsCompletionConfig =
  | "none"
  | "loose"
  | "strict"
  | { loose?: string[] }
  | { strict?: string[] };

/**
 * How Turtle/TriG prefix declarations are written when the editor inserts them.
 *
 * - `"turtle"`: `@prefix ex: <...> .`
 * - `"sparql"`: `PREFIX ex: <...>`
 */
export type SwlsPrefixFormat = "turtle" | "sparql";

/**
 * Options forwarded to the swls language server as
 * `initialize.initializationOptions`.
 */
export interface SwlsConfig {
  /** Server log level (default: `"debug"`). */
  log?: string;
  /** Enable Turtle support. */
  turtle?: boolean;
  /** Enable TriG support. */
  trig?: boolean;
  /** Enable N3 support (opt-in: off unless explicitly set to `true`). */
  n3?: boolean;
  /** Enable JSON-LD support. */
  jsonld?: boolean;
  /** Enable SPARQL support. */
  sparql?: boolean;
  /** Per-language formatting toggles forwarded to the server. */
  format?: SwlsFormatOptions;
  /** Extra ontologies to import (URLs resolved through the file system). */
  ontologies?: string[];
  /** Extra SHACL shapes to import. */
  shapes?: string[];
  /** Editor features / diagnostics to disable. */
  disabled?: SwlsDisabledFeature[];
  /** Prefixes from the bundled prefix.cc data to hide from prefix completion. */
  prefix_disabled?: string[];
  /** Configure property-completion behavior. */
  completion?: SwlsCompletionConfig;
  /** Preferred form for inserted Turtle/TriG prefix declarations. */
  prefix_format?: SwlsPrefixFormat;
  /**
   * Namespaces whose property (predicate) IRIs must be known to an ontology.
   * Predicate IRIs under one of these namespaces that are neither known nor in
   * {@link SwlsConfig.allowed_properties} are flagged with a warning.
   */
  closed_namespaces?: string[];
  /** Property IRIs explicitly allowed despite the `closed_namespaces` check. */
  allowed_properties?: string[];
}
