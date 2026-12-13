//! Resonate's object port over a dedicated TiDB Filesystem workspace.
use async_trait::async_trait;
use reqwest::{Client, Method, Response, StatusCode, Url};
use resonate_server_blob::store::{Etag, Store, StoreError as Error};
use serde_json::Value;
use std::time::Duration;

pub struct Workspace {
    client: Client,
    root: Url,
    key: String,
    // Drive9 exposes identity on HEAD. In a single-engine workspace,
    // exclude mutations while reading bytes plus their identity, and
    // exclude deletes between checking identity and a revision CAS.
    mutation: tokio::sync::RwLock<()>,
}
fn unavailable(e: impl std::fmt::Display) -> Error {
    Error::Unavailable(e.to_string())
}
fn version(id: &str, revision: &str) -> Result<Etag, Error> {
    if id.is_empty()
        || !id.bytes().all(|b| b.is_ascii_alphanumeric())
        || revision.parse::<u64>().unwrap_or(0) == 0
    {
        return Err(unavailable("missing file identity or revision"));
    }
    Ok(Etag(format!("{id}:{revision}")))
}

fn workspace_url(origin: &str) -> Result<Url, Error> {
    let mut url = Url::parse(origin).map_err(|_| unavailable("invalid filesystem origin"))?;
    let local = matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
    if !(url.scheme() == "https" || (local && url.scheme() == "http"))
        || url.path() != "/"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(unavailable(
            "use an HTTPS filesystem origin, or HTTP on loopback",
        ));
    }
    url.set_path("/v1/fs/");
    Ok(url)
}

impl Workspace {
    pub fn open() -> Result<Self, Error> {
        let (origin, key_path) = match (
            std::env::var_os("TIDB_FS_URL"),
            std::env::var_os("TIDB_FS_KEY_FILE"),
        ) {
            (None, None) => ("http://127.0.0.1:19091".to_owned(), ".state/api-key".into()),
            (Some(url), Some(file)) => (
                url.into_string()
                    .map_err(|_| unavailable("invalid TIDB_FS_URL"))?,
                file,
            ),
            _ => return Err(unavailable("Set TIDB_FS_URL and TIDB_FS_KEY_FILE together")),
        };
        let root = workspace_url(&origin)?;
        let key = std::fs::read_to_string(key_path).map_err(unavailable)?;
        if key.trim().is_empty() {
            return Err(unavailable("empty workspace key file"));
        }
        let client = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(10))
            .build()
            .map_err(unavailable)?;
        Ok(Self {
            client,
            root,
            mutation: tokio::sync::RwLock::new(()),
            key: key.trim().to_owned(),
        })
    }
    fn request(&self, method: Method, key: Option<&str>) -> reqwest::RequestBuilder {
        let mut url = self.root.clone();
        if let Some(k) = key {
            // Flatten logical keys. Prefixing also keeps "." and ".." ordinary names.
            let name = format!("res-{}", k.replace('~', "~0").replace('/', "~1"));
            url.path_segments_mut().unwrap().pop_if_empty().push(&name);
        }
        self.client.request(method, url).bearer_auth(&self.key)
    }
    async fn checked(r: Response) -> Result<Response, Error> {
        if r.status() == StatusCode::CONFLICT {
            let body = r.text().await.map_err(unavailable)?;
            if body.contains("revision conflict") || body.contains("X-Dat9-Expected-Resource") {
                return Err(Error::PreconditionFailed);
            }
            return Err(Error::Conflict);
        }
        if r.status() == StatusCode::PRECONDITION_FAILED {
            return Err(Error::PreconditionFailed);
        }
        r.error_for_status().map_err(unavailable)
    }
    async fn stat(&self, k: &str) -> Result<Option<Etag>, Error> {
        let r = self
            .request(Method::HEAD, Some(k))
            .send()
            .await
            .map_err(unavailable)?;
        if r.status() == StatusCode::NOT_FOUND {
            return Ok(None);
        }
        let r = Self::checked(r).await?;
        let header = |name: &str| {
            r.headers()
                .get(name)
                .and_then(|h| h.to_str().ok())
                .unwrap_or_default()
        };
        let tag = version(header("X-Dat9-Resource-ID"), header("X-Dat9-Revision"))?;
        Ok(Some(tag))
    }
    async fn write(&self, k: &str, b: Vec<u8>, expected: Option<&str>) -> Result<Etag, Error> {
        let _writer = self.mutation.read().await;
        let mut req = self
            .request(Method::PUT, Some(k))
            .header("Content-Type", "application/octet-stream")
            .body(b);
        if let Some(tag) = expected {
            if tag == "0" {
                req = req.header("X-Dat9-Expected-Revision", "0")
            } else {
                // Revision alone would admit an old writer after deletion and recreation.
                if self.stat(k).await?.as_ref().map(|v| v.0.as_str()) != Some(tag) {
                    return Err(Error::PreconditionFailed);
                }
                let (id, revision) = tag.split_once(':').ok_or(Error::PreconditionFailed)?;
                req = req
                    .header("X-Dat9-Expected-Resource", id)
                    .header("X-Dat9-Expected-Revision", revision);
            }
        }
        let r = Self::checked(req.send().await.map_err(unavailable)?).await?;
        let meta: Value = r.json().await.map_err(unavailable)?;
        version(
            meta["resource_id"].as_str().unwrap_or_default(),
            &meta["revision"].to_string(),
        )
    }
}

#[async_trait]
impl Store for Workspace {
    async fn get(&self, k: &str) -> Result<Option<(Vec<u8>, Etag)>, Error> {
        let _snapshot = self.mutation.write().await;
        let Some(tag) = self.stat(k).await? else {
            return Ok(None);
        };
        let r = self
            .request(Method::GET, Some(k))
            .send()
            .await
            .map_err(unavailable)?;
        let bytes = Self::checked(r).await?.bytes().await.map_err(unavailable)?;
        Ok(Some((bytes.to_vec(), tag)))
    }
    async fn put_if_match(&self, k: &str, b: Vec<u8>, e: &Etag) -> Result<Etag, Error> {
        self.write(k, b, Some(&e.0)).await
    }
    async fn put_if_none_match(&self, k: &str, b: Vec<u8>) -> Result<Etag, Error> {
        self.write(k, b, Some("0")).await
    }
    async fn put(&self, k: &str, b: Vec<u8>) -> Result<Etag, Error> {
        self.write(k, b, None).await
    }
    async fn delete(&self, k: &str) -> Result<(), Error> {
        let _exclusive = self.mutation.write().await;
        let r = self
            .request(Method::DELETE, Some(k))
            .send()
            .await
            .map_err(unavailable)?;
        if r.status() != StatusCode::NOT_FOUND {
            Self::checked(r).await?;
        }
        Ok(())
    }
    async fn list(&self, prefix: &str, max_keys: usize) -> Result<Vec<String>, Error> {
        let mut out = Vec::new();
        let mut after = String::new();
        loop {
            let r = self
                .request(Method::GET, None)
                .query(&[("list", ""), ("limit", "256"), ("after", &after)])
                .send()
                .await
                .map_err(unavailable)?;
            let page: Value = Self::checked(r).await?.json().await.map_err(unavailable)?;
            for entry in page["entries"]
                .as_array()
                .ok_or_else(|| unavailable("invalid directory page"))?
            {
                if let Some(name) = entry["name"].as_str().and_then(|s| s.strip_prefix("res-")) {
                    let k = name.replace("~1", "/").replace("~0", "~");
                    if k.starts_with(prefix) {
                        out.push(k)
                    }
                }
            }
            let Some(next) = page["next"].as_str().filter(|s| !s.is_empty()) else {
                break;
            };
            if next == after {
                return Err(unavailable("stuck pagination cursor"));
            }
            after = next.to_owned();
        }
        out.sort();
        out.truncate(max_keys);
        Ok(out)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn filesystem_origin() {
        assert_eq!(
            workspace_url("https://fs.example.org/").unwrap().as_str(),
            "https://fs.example.org/v1/fs/"
        );
        assert!(workspace_url("http://127.0.0.1:19091").is_ok());
        for bad in [
            "http://example.org",
            "https://user@fs.example.org",
            "https://fs.example.org/api",
            "https://fs.example.org/?x=1",
        ] {
            assert!(workspace_url(bad).is_err());
        }
    }
    #[tokio::test]
    async fn live_workspace() {
        assert!(
            std::env::var_os("TIDB_FS_URL").is_none(),
            "use only a local test workspace"
        );
        let fs = Workspace::open().unwrap();
        let k = format!("test/{}/a~1%#?", std::process::id());
        let (a, b) = tokio::join!(
            fs.put_if_none_match(&k, vec![1]),
            fs.put_if_none_match(&k, vec![2])
        );
        let tag = match (a, b) {
            (Ok(t), Err(Error::PreconditionFailed)) | (Err(Error::PreconditionFailed), Ok(t)) => t,
            p => panic!("{p:?}"),
        };
        let (a, b) = tokio::join!(
            fs.put_if_match(&k, vec![3], &tag),
            fs.put_if_match(&k, vec![4], &tag)
        );
        assert!(matches!(
            (a, b),
            (Ok(_), Err(Error::PreconditionFailed)) | (Err(Error::PreconditionFailed), Ok(_))
        ));
        assert!(matches!(
            fs.get(&k).await.unwrap().unwrap().0.as_slice(),
            [3] | [4]
        ));
        fs.delete(&k).await.unwrap();
        fs.put(&k, vec![]).await.unwrap();
        assert_eq!(
            fs.put_if_match(&k, vec![5], &tag).await,
            Err(Error::PreconditionFailed)
        );
        assert_eq!(fs.list(&k, 1).await.unwrap(), vec![k.clone()]);
        fs.delete(&k).await.unwrap();
        fs.delete(&k).await.unwrap();
        assert!(fs.get(&k).await.unwrap().is_none());
    }
}
