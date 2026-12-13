mod store;
use async_trait::async_trait;
use resonate_core::{
    types::{RequestEnvelope, ResponseEnvelope},
    ResonateServer, Unavailable,
};
use resonate_plugin::{ConfigError, ServerDependencies, ServerPlugin, Settings};
use resonate_server_blob::server::{Server, ServerCfg};
use std::sync::{Arc, Mutex};
use tokio::{sync::watch, task::JoinHandle};

static PLUGIN: ServerPlugin = ServerPlugin::new("resonate-server-tidbfs", configure);
struct Backend {
    engine: Arc<Server>,
    shutdown: watch::Sender<bool>,
    timer: Mutex<Option<JoinHandle<()>>>,
}
fn configure(
    s: &Settings<'_>,
    deps: ServerDependencies,
) -> Result<Arc<dyn ResonateServer>, ConfigError> {
    let workspace = store::Workspace::open().map_err(|e| s.reject("workspace", e.to_string()))?;
    let mut cfg = ServerCfg {
        search: true,
        server_url: "http://127.0.0.1:19093".into(),
        ..Default::default()
    };
    cfg.applier.kernel.retry_timeout = 3000;
    Ok(Arc::new(Backend {
        engine: Server::build(Arc::new(workspace), deps.router, cfg),
        shutdown: watch::channel(false).0,
        timer: Mutex::new(None),
    }))
}
#[async_trait]
impl ResonateServer for Backend {
    async fn init(&self, _: bool) -> Result<(), Unavailable> {
        if !self.engine.ready().await {
            return Err(Unavailable::new("TiDB Filesystem unreachable"));
        }
        *self.timer.lock().unwrap() = Some(
            self.engine
                .timerd()
                .clone()
                .spawn(self.shutdown.subscribe()),
        );
        Ok(())
    }
    async fn stop(&self) -> Result<(), Unavailable> {
        let _ = self.shutdown.send(true);
        let handle = self.timer.lock().unwrap().take();
        if let Some(t) = handle {
            let _ = t.await;
        }
        Ok(())
    }
    async fn ready(&self) -> bool {
        self.engine.ready().await
    }
    async fn process(&self, r: &RequestEnvelope) -> Result<ResponseEnvelope, Unavailable> {
        self.engine.process(r).await
    }
}
#[tokio::main]
async fn main() -> std::process::ExitCode {
    resonate_base::main(
        resonate_base::Registry::new()
            .server(&PLUGIN)
            .worker(&resonate_transport_http_poll::PLUGIN)
            .gateway(&resonate_gateway_http::PLUGIN)
            .gateway(&resonate_gateway_web::PLUGIN),
        resonate_base::Options::default()
            .set("level", "warn")
            .set("gateways.gateway_http.bind", "127.0.0.1:19093"),
    )
    .await
}
