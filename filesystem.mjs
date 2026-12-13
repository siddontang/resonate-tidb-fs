import { readFileSync } from "node:fs";
export function filesystem(keyFile) {
  const { TIDB_FS_URL: remote, TIDB_FS_KEY_FILE: path } = process.env;
  if ((remote === undefined) !== (path === undefined))
    throw Error("Set both TIDB_FS_URL and TIDB_FS_KEY_FILE");
  let url;
  try {
    url = new URL(remote ?? "http://127.0.0.1:19091");
  } catch {
    throw Error("Invalid filesystem origin");
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    !(url.protocol === "https:" || (local && url.protocol === "http:")) ||
    url.username ||
    url.password ||
    url.href !== url.origin + "/"
  )
    throw Error("Use an HTTPS filesystem origin, or HTTP on loopback");
  if (keyFile && remote !== undefined)
    throw Error("Run recovery tests on local storage only");
  const key = readFileSync(keyFile ?? path ?? ".state/api-key", "utf8").trim();
  if (!key) throw Error("Empty workspace key file");
  return (name, options = {}) =>
    fetch(url.origin + "/v1/fs/" + name, {
      ...options,
      headers: { ...options.headers, Authorization: "Bearer " + key },
      signal: AbortSignal.timeout(10000),
      redirect: "error",
    });
}
