use std::{
    collections::HashMap,
    fmt::Display,
    future::Future,
    pin::Pin,
    sync::{
        atomic::{AtomicI64, Ordering},
        Arc, Mutex,
    },
    task::{Context, Poll},
};

use bevy_ecs::resource::Resource;
use futures::{channel::mpsc::UnboundedSender, channel::oneshot, FutureExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use swls_core::{
    client::{Client, ClientSync, Resp},
    lsp_types::{
        self, request::ApplyWorkspaceEdit, request::Request, ApplyWorkspaceEditParams, Diagnostic,
        LogMessageParams, MessageType, PublishDiagnosticsParams, TextEdit, WorkspaceEdit,
    },
    prelude::{File, Fs, FsDirEntry, FsTrait},
};
use tracing::{info, instrument};

use crate::fetch::local_fetch;

#[derive(Serialize, Deserialize)]
struct UrlParams {
    url: lsp_types::Url,
}

#[derive(Serialize, Deserialize)]
#[serde(untagged)]
enum ReadFileResult {
    Success { content: String },
    Failed { error: String },
}
struct ReadFile;

impl Request for ReadFile {
    type Params = UrlParams;
    type Result = ReadFileResult;
    const METHOD: &'static str = "custom/readFile";
}

#[derive(Serialize, Deserialize, Debug)]
struct DirEntry {
    name: String,
    path: String,
    is_dir: bool,
}

#[derive(Serialize, Deserialize)]
struct ReadDirResult(Vec<DirEntry>);

struct ReadDir;
impl Request for ReadDir {
    type Params = UrlParams;
    type Result = ReadDirResult;
    const METHOD: &'static str = "custom/readDir";
}

#[derive(Serialize, Deserialize)]
struct BoolResult(bool);

struct IsFile;
impl Request for IsFile {
    type Params = UrlParams;
    type Result = BoolResult;
    const METHOD: &'static str = "custom/isFile";
}

struct IsDir;
impl Request for IsDir {
    type Params = UrlParams;
    type Result = BoolResult;
    const METHOD: &'static str = "custom/isDir";
}

#[derive(Serialize, Deserialize)]
struct GlobParams {
    url: lsp_types::Url,
    pattern: String,
}

struct Glob;
impl Request for Glob {
    type Params = GlobParams;
    type Result = ReadDirResult;
    const METHOD: &'static str = "custom/glob";
}

#[derive(Debug)]
pub struct WebFs(WebClient);
impl WebFs {
    pub fn new(client: WebClient) -> Fs {
        Fs(Arc::new(Self(client)))
    }
}

#[async_trait::async_trait]
impl FsTrait for WebFs {
    #[instrument(skip(self), fields(url = url))]
    fn virtual_url(&self, url: &str) -> Option<lsp_types::Url> {
        let st = if let Ok(url) = lsp_types::Url::parse(url) {
            format!("virtual://swls/{}", url.path())
        } else {
            format!("virtual://swls/{}", url)
        };
        lsp_types::Url::parse(&st).ok()
    }

    #[instrument(skip(self), fields(url = url.as_str()))]
    async fn read_file(&self, url: &lsp_types::Url) -> Option<String> {
        tracing::info!("Reading {}", url);
        match self
            .0
            .send_request::<ReadFile>(UrlParams { url: url.clone() })
            .await
        {
            Some(ReadFileResult::Success { content }) => {
                tracing::info!("Succes {}", content.len());
                Some(content)
            }
            Some(ReadFileResult::Failed { error }) => {
                tracing::error!("Failed (1) {:?}", error);
                None
            }
            None => {
                tracing::error!("Failed (2) no response");
                None
            }
        }
    }

    #[instrument(skip(self))]
    async fn glob_read(&self, glob: &str) -> Option<Vec<File>> {
        tracing::info!("GLob reading {}", glob);
        Some(vec![])
    }

    #[instrument(skip(self), fields(url = url.as_str()) )]
    async fn write_file(&self, url: &lsp_types::Url, content: &str) -> Option<()> {
        let mut map = HashMap::new();
        map.insert(
            url.clone(),
            vec![TextEdit {
                new_text: content.to_string(),
                ..Default::default()
            }],
        );
        let edit = WorkspaceEdit {
            changes: Some(map),
            ..Default::default()
        };
        info!("Should apply edit, but am not doing that now");
        self.0
            .send_request::<ApplyWorkspaceEdit>(ApplyWorkspaceEditParams { label: None, edit })
            .await?;
        Some(())
    }

    #[instrument(skip(self), fields(path = path.as_str()))]
    async fn read_dir(&self, path: &lsp_types::Url) -> Option<Vec<FsDirEntry>> {
        tracing::info!("Reading dir {}", path);
        let out = match self
            .0
            .send_request::<ReadDir>(UrlParams { url: path.clone() })
            .await
        {
            Some(ReadDirResult(entries)) => Some(
                entries
                    .into_iter()
                    .filter_map(|e| {
                        lsp_types::Url::parse(&e.path).ok().map(|url| FsDirEntry {
                            name: e.name,
                            path: url,
                            is_dir: e.is_dir,
                        })
                    })
                    .collect::<Vec<_>>(),
            ),
            None => None,
        };
        if let Some(ref dir) = out {
            let d: Vec<_> = dir
                .iter()
                .map(|x| (&x.name, x.path.as_ref(), x.is_dir))
                .collect();
            tracing::info!("Result {:?}", d);
        } else {
            tracing::info!("No result");
        }
        out
    }

    #[instrument(skip(self), fields(path = path.as_str()))]
    async fn is_file(&self, path: &lsp_types::Url) -> bool {
        let out = match self
            .0
            .send_request::<IsFile>(UrlParams { url: path.clone() })
            .await
        {
            Some(BoolResult(v)) => v,
            None => !path.as_str().ends_with('/'),
        };
        tracing::info!("Result {}", out);
        out
    }

    #[instrument(skip(self), fields(path = path.as_str()))]
    async fn is_dir(&self, path: &lsp_types::Url) -> bool {
        let out = match self
            .0
            .send_request::<IsDir>(UrlParams { url: path.clone() })
            .await
        {
            Some(BoolResult(v)) => v,
            None => path.as_str().ends_with('/'),
        };
        tracing::info!("Result {}", out);
        out
    }

    #[instrument(skip(self), fields(base = base.as_str()))]
    async fn glob(&self, base: &lsp_types::Url, pattern: &str) -> Option<Vec<FsDirEntry>> {
        match self
            .0
            .send_request::<Glob>(GlobParams {
                url: base.clone(),
                pattern: pattern.to_string(),
            })
            .await
        {
            Some(ReadDirResult(entries)) => {
                tracing::info!("found entries {:?}", entries);
                let first_l = entries.len();
                let e: Vec<_> = entries
                    .into_iter()
                    .filter_map(|e| {
                        lsp_types::Url::parse(&e.path).ok().map(|url| FsDirEntry {
                            name: e.name,
                            path: url,
                            is_dir: e.is_dir,
                        })
                    })
                    .collect();
                tracing::info!("found {} == {}", first_l, e.len());
                Some(e)
            }
            None => {
                tracing::info!("Failed: no response");
                None
            }
        }
    }
}

/// Transport-agnostic client backing the WASM LSP.
///
/// Holds only `Send + Sync` state so the `Client` trait's (async_trait) `Send`
/// futures are satisfiable. The actual `postMessage` JS callback lives in the
/// single `spawn_local` task draining `to_js`; here we only push JSON strings.
#[derive(Resource, Clone)]
pub struct WebClient {
    to_js: UnboundedSender<String>,
    pending: Arc<Mutex<HashMap<i64, oneshot::Sender<Value>>>>,
    next_id: Arc<AtomicI64>,
}

impl std::fmt::Debug for WebClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("WebClient").finish_non_exhaustive()
    }
}

impl WebClient {
    pub fn new(to_js: UnboundedSender<String>) -> Self {
        Self {
            to_js,
            pending: Arc::new(Mutex::new(HashMap::new())),
            next_id: Arc::new(AtomicI64::new(0)),
        }
    }

    /// Push a raw JSON-RPC message string to the outbound (server -> client) channel.
    fn outgoing(&self, msg: Value) {
        let _ = self.to_js.unbounded_send(msg.to_string());
    }

    /// Resolve a server-initiated request: a JSON-RPC response message (it has an
    /// `id` but no `method`). Called synchronously from the inbound `send` path so
    /// it never queues behind a long-running request/notification handler.
    pub fn resolve_response(&self, value: Value) {
        let Some(id) = value.get("id").and_then(|v| v.as_i64()) else {
            return;
        };
        let tx = self.pending.lock().unwrap().remove(&id);
        if let Some(tx) = tx {
            if let Some(err) = value.get("error") {
                tracing::warn!("Request {} returned error: {}", id, err);
            }
            let result = value.get("result").cloned().unwrap_or(Value::Null);
            let _ = tx.send(result);
        }
    }
}

struct Sendable<T>(pub T);

// Safety: WebAssembly will only ever run in a single-threaded context.
unsafe impl<T> Send for Sendable<T> {}
impl<O, T> Future for Sendable<T>
where
    T: Future<Output = O>,
{
    type Output = O;

    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        // Safely access the inner future
        let inner = unsafe { self.map_unchecked_mut(|s| &mut s.0) };
        inner.poll(cx)
    }
}

impl ClientSync for WebClient {
    fn spawn<F: std::future::Future<Output = ()> + 'static>(&self, fut: F) {
        let _ = wasm_bindgen_futures::future_to_promise(async {
            fut.await;
            Ok("Good".into())
        });
    }

    fn spawn_local<F, Fut>(&self, fut: F)
    where
        F: FnOnce() -> Fut + Send + 'static,
        Fut: std::future::Future<Output = ()> + 'static,
    {
        wasm_bindgen_futures::spawn_local(fut());
    }

    fn fetch(
        &self,
        url: &str,
        headers: &HashMap<String, String>,
    ) -> Pin<Box<dyn Send + std::future::Future<Output = Result<Resp, String>>>> {
        tracing::info!("Fetching {}", url);
        let (tx, rx) = futures::channel::oneshot::channel();
        let url = url.to_string();
        let headers = headers.clone();
        let fut = async move {
            let _ = local_fetch(url, headers, tx).await;
        };
        self.spawn(Sendable(fut));
        async move {
            match rx.await {
                Ok(x) => x,
                Err(_) => Err(String::from("Canceled")),
            }
        }
        .boxed()
    }
}

#[async_trait::async_trait]
impl Client for WebClient {
    async fn log_message<M: Display + Sync + Send + 'static>(&self, ty: MessageType, msg: M) -> () {
        let params = LogMessageParams {
            typ: ty,
            message: msg.to_string(),
        };
        self.outgoing(json!({
            "jsonrpc": "2.0",
            "method": "window/logMessage",
            "params": serde_json::to_value(params).unwrap_or(Value::Null),
        }));
    }

    async fn publish_diagnostics(
        &self,
        uri: lsp_types::Url,
        diags: Vec<Diagnostic>,
        version: Option<i32>,
    ) -> () {
        info!(
            "Publishing {} diagnostics {} (version {:?})",
            diags.len(),
            uri,
            version
        );
        let params = PublishDiagnosticsParams {
            uri,
            diagnostics: diags,
            version,
        };
        self.outgoing(json!({
            "jsonrpc": "2.0",
            "method": "textDocument/publishDiagnostics",
            "params": serde_json::to_value(params).unwrap_or(Value::Null),
        }));
    }

    async fn send_request<R: Request + Sync + Send + 'static>(
        &self,
        params: R::Params,
    ) -> Option<R::Result>
    where
        R::Params: Sync + Send + 'static,
        R::Result: Sync + Send + 'static,
    {
        let params = serde_json::to_value(params).ok()?;
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();

        // Scope the lock so the guard is dropped before the await below
        // (a held MutexGuard across `.await` would make this future non-Send).
        self.pending.lock().unwrap().insert(id, tx);

        let msg = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": R::METHOD,
            "params": params,
        });
        if self.to_js.unbounded_send(msg.to_string()).is_err() {
            self.pending.lock().unwrap().remove(&id);
            return None;
        }

        let result = rx.await.ok()?;
        serde_json::from_value(result).ok()
    }
}
