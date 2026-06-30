#![doc(
    html_logo_url = "https://ajuvercr.github.io/semantic-web-lsp/assets/icons/favicon.png",
    html_favicon_url = "https://ajuvercr.github.io/semantic-web-lsp/assets/icons/favicon.ico"
)]

mod client;
mod dispatch;
mod fetch;

use std::{cell::RefCell, io::Write, rc::Rc};

use bevy_ecs::world::World;
use client::{WebClient, WebFs};
use futures::{
    channel::mpsc::{unbounded, UnboundedSender},
    StreamExt,
};
use serde_json::Value;
use swls_core::lsp_types::SemanticTokenType;
use swls_core::prelude::*;
use tracing::level_filters::LevelFilter;
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::spawn_local;

type LogSink = dyn Fn(String);
thread_local! {
    static LOG_SINK: Rc<RefCell<Box<LogSink>>> =
        Rc::new(RefCell::new(Box::new(|msg| {
            web_sys::console::log_1(&msg.into());
        })));
}

struct LogItWriter;
impl LogItWriter {
    fn new() -> Self {
        LogItWriter
    }
}

impl Write for LogItWriter {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        match std::str::from_utf8(buf) {
            Ok(st) => {
                LOG_SINK.with(|sink| {
                    (sink.borrow())(st.to_string());
                });
            }
            Err(e) => web_sys::console::log_1(&format!("Invalid string logged {:?}", e).into()),
        }

        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn setup_global_subscriber() {
    use tracing_subscriber::prelude::*;

    let fmt_layer = tracing_subscriber::fmt::layer()
        .json()
        .with_ansi(false)
        .without_time() // std::time is not available in browsers
        .with_writer(std::sync::Mutex::new(LogItWriter::new()))
        .with_filter(LevelFilter::DEBUG);

    tracing_subscriber::registry().with(fmt_layer).init();
}

fn setup_world(client: WebClient) -> (CommandSender, Vec<SemanticTokenType>) {
    let mut world = World::new();

    setup_schedule_labels::<WebClient>(&mut world);

    let (publisher, mut rx) = DiagnosticPublisher::new();
    world.insert_resource(publisher);

    let c = client.clone();
    client.spawn(async move {
        while let Some(x) = rx.next().await {
            c.publish_diagnostics(x.uri, x.diagnostics, x.version).await;
        }
    });

    swls_lang_turtle::setup_world::<WebClient>(&mut world);
    swls_lang_trig::setup_world::<WebClient>(&mut world);
    swls_lang_n3::setup_world::<WebClient>(&mut world);
    swls_lang_jsonld::setup_world::<WebClient>(&mut world);
    swls_lang_sparql::setup_world(&mut world);

    let (tx, mut rx) = unbounded();
    let sender = CommandSender(tx);
    world.insert_resource(sender.clone());
    world.insert_resource(client.clone());
    world.insert_resource(WebFs::new(client.clone()));

    let r = world.resource::<SemanticTokensDict>();
    let mut semantic_tokens: Vec<_> = (0..r.0.len()).map(|_| SemanticTokenType::KEYWORD).collect();
    r.0.iter()
        .for_each(|(k, v)| semantic_tokens[*v] = k.clone());

    client.spawn(async move {
        while let Some(mut x) = rx.next().await {
            world.commands().append(&mut x);
            world.flush();
        }
    });

    (sender, semantic_tokens)
}

#[wasm_bindgen(start)]
pub async fn start_wasm_lsp() {
    console_error_panic_hook::set_once();
    web_sys::console::log_1(&"🚀 swls WASM ready".into());
    setup_global_subscriber()
}

/// A self-contained WASM LSP instance that JS can create.
///
/// Both directions exchange whole JSON-RPC messages (no `Content-Length` framing):
/// JS calls [`WasmLsp::send`] with a raw message string, and the `post_message_cb`
/// receives raw message strings. Inbound requests/notifications are processed in
/// order by a single consumer task; responses to server-initiated requests are
/// resolved inline so they never queue behind an in-flight handler.
#[wasm_bindgen]
pub struct WasmLsp {
    client: WebClient,
    inbound_tx: UnboundedSender<Value>,
}

#[wasm_bindgen]
impl WasmLsp {
    /// JS must pass a callback for receiving messages from Rust/WASM.
    #[wasm_bindgen(constructor)]
    pub fn new(post_message_cb: js_sys::Function, debug_cb: Option<js_sys::Function>) -> WasmLsp {
        if let Some(debug_cb) = debug_cb {
            LOG_SINK.with(move |sink| {
                *sink.borrow_mut() = Box::new(move |st| {
                    let _ = debug_cb.call1(&JsValue::NULL, &JsValue::from_str(&st));
                });
            });
        }

        // Outbound (server -> client): a single task drains whole JSON messages to JS.
        let (to_js_tx, mut to_js_rx) = unbounded::<String>();
        spawn_local(async move {
            while let Some(message) = to_js_rx.next().await {
                let _ = post_message_cb.call1(&JsValue::NULL, &JsValue::from_str(&message));
            }
        });

        let client = WebClient::new(to_js_tx.clone());
        let (sender, tokens) = setup_world(client.clone());
        let backend = Rc::new(Backend::new(sender, client.clone(), tokens));

        // Inbound (client -> server): a single consumer preserves message ordering.
        let (inbound_tx, mut inbound_rx) = unbounded::<Value>();
        {
            let backend = backend.clone();
            let to_js = to_js_tx;
            spawn_local(async move {
                while let Some(value) = inbound_rx.next().await {
                    dispatch::handle(backend.clone(), to_js.clone(), value).await;
                }
            });
        }

        tracing::info!("Hello new world!");
        WasmLsp { client, inbound_tx }
    }

    /// Send a message from JS → LSP. `msg` is a raw JSON-RPC message.
    #[wasm_bindgen]
    pub fn send(&self, msg: &str) {
        let value: Value = match serde_json::from_str(msg) {
            Ok(v) => v,
            Err(e) => {
                tracing::warn!("Invalid JSON from client: {}", e);
                return;
            }
        };

        // A response to a server-initiated request has an `id` but no `method`.
        // Resolve it inline (synchronously) so it never queues behind an in-flight
        // request/notification handler that may be awaiting this very response.
        if value.get("method").is_none() && value.get("id").is_some() {
            self.client.resolve_response(value);
            return;
        }

        let _ = self.inbound_tx.unbounded_send(value);
    }
}
