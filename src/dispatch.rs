//! Minimal hand-rolled JSON-RPC dispatcher.
//!
//! Routes incoming client -> server requests and notifications to the inherent
//! async methods on the transport-agnostic [`Backend`]. Responses to
//! server-initiated requests are *not* handled here; they are resolved inline by
//! [`crate::client::WebClient::resolve_response`] to avoid deadlocking the single
//! ordered consumer (see `crate::WasmLsp`).

use std::rc::Rc;

use futures::channel::mpsc::UnboundedSender;
use serde_json::{json, Value};
use swls_core::backend::{Backend, ServerError};
use swls_core::lsp_types::request::GotoTypeDefinitionParams;
use swls_core::lsp_types::*;

use crate::client::WebClient;

const METHOD_NOT_FOUND: i64 = -32601;
const INVALID_PARAMS: i64 = -32602;

/// Collapse the uninhabited [`ServerError`]: no handler ever fails.
fn infallible<T>(res: Result<T, ServerError>) -> T {
    match res {
        Ok(v) => v,
        Err(e) => match e {},
    }
}

/// Handle a single inbound JSON-RPC message that carries a `method`
/// (request if it has an `id`, otherwise a notification).
pub async fn handle(backend: Rc<Backend<WebClient>>, to_js: UnboundedSender<String>, value: Value) {
    let Some(method) = value.get("method").and_then(|m| m.as_str()).map(str::to_string) else {
        return;
    };
    let params = value.get("params").cloned().unwrap_or(Value::Null);

    match value.get("id").cloned() {
        Some(id) => {
            let msg = match handle_request(&backend, &method, params).await {
                Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
                Err((code, message)) => {
                    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
                }
            };
            let _ = to_js.unbounded_send(msg.to_string());
        }
        None => handle_notification(&backend, &method, params).await,
    }
}

async fn handle_request(
    backend: &Backend<WebClient>,
    method: &str,
    params: Value,
) -> Result<Value, (i64, String)> {
    macro_rules! call {
        ($ty:ty, $m:ident) => {{
            let p: $ty =
                serde_json::from_value(params).map_err(|e| (INVALID_PARAMS, e.to_string()))?;
            let res = infallible(backend.$m(p).await);
            Ok(serde_json::to_value(res).unwrap_or(Value::Null))
        }};
    }

    match method {
        "initialize" => call!(InitializeParams, initialize),
        "shutdown" => {
            let res = infallible(backend.shutdown().await);
            Ok(serde_json::to_value(res).unwrap_or(Value::Null))
        }
        "textDocument/completion" => call!(CompletionParams, completion),
        "textDocument/hover" => call!(HoverParams, hover),
        "textDocument/definition" => call!(GotoDefinitionParams, goto_definition),
        "textDocument/typeDefinition" => call!(GotoTypeDefinitionParams, goto_type_definition),
        "textDocument/references" => call!(ReferenceParams, references),
        "textDocument/rename" => call!(RenameParams, rename),
        "textDocument/prepareRename" => call!(TextDocumentPositionParams, prepare_rename),
        "textDocument/formatting" => call!(DocumentFormattingParams, formatting),
        "textDocument/onTypeFormatting" => {
            call!(DocumentOnTypeFormattingParams, on_type_formatting)
        }
        "textDocument/semanticTokens/full" => call!(SemanticTokensParams, semantic_tokens_full),
        "textDocument/inlayHint" => call!(InlayHintParams, inlay_hint),
        "textDocument/codeAction" => call!(CodeActionParams, code_action),
        "workspace/executeCommand" => call!(ExecuteCommandParams, execute_command),
        other => Err((METHOD_NOT_FOUND, format!("method not found: {}", other))),
    }
}

async fn handle_notification(backend: &Backend<WebClient>, method: &str, params: Value) {
    macro_rules! call {
        ($ty:ty, $m:ident) => {{
            match serde_json::from_value::<$ty>(params) {
                Ok(p) => backend.$m(p).await,
                Err(e) => tracing::warn!("Bad params for {}: {}", method, e),
            }
        }};
    }

    match method {
        "initialized" => call!(InitializedParams, initialized),
        "textDocument/didOpen" => call!(DidOpenTextDocumentParams, did_open),
        "textDocument/didChange" => call!(DidChangeTextDocumentParams, did_change),
        "textDocument/didSave" => call!(DidSaveTextDocumentParams, did_save),
        "workspace/didChangeWorkspaceFolders" => {
            call!(DidChangeWorkspaceFoldersParams, did_change_workspace_folders)
        }
        "exit" => {}
        other => tracing::debug!("Ignoring notification {}", other),
    }
}
