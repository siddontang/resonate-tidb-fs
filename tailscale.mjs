// Optional private HTTPS front end. Tailscale Serve sets the identity header.
// Bind to loopback so it cannot be supplied by another machine directly.
import { createServer, request } from "node:http";
import { execFileSync, spawn } from "node:child_process";

function status(args) {
  return JSON.parse(
    execFileSync("tailscale", [...args, "--json"], { encoding: "utf8" }),
  );
}
const state = status(["status"]);
const owner = state.User[state.Self.UserID]?.LoginName;
if (!owner || !state.Self.Online)
  throw Error("Sign in to Tailscale on this Mac first.");
if (status(["serve", "status"]).TCP?.["8443"])
  throw Error("Tailscale port 8443 is already in use.");
const remote = state.Self.DNSName.replace(/\.$/, "") + ":8443";
const dashboard = "127.0.0.1:19094";
const app = createServer((req, res) => {
  const post = req.method === "POST";
  if (
    req.headers.host !== remote ||
    req.headers["tailscale-user-login"] !== owner ||
    (post &&
      (req.headers.origin !== "https://" + remote ||
        req.headers["content-type"] !== "application/json")) ||
    (!post && req.method !== "GET")
  ) {
    res.writeHead(403, { "Content-Type": "text/plain" });
    return res.end("Use the Tailscale account that owns this Mac.");
  }
  const upstream = request(
    {
      hostname: "127.0.0.1",
      port: 19094,
      method: req.method,
      path: req.url,
      headers: post
        ? {
            host: dashboard,
            origin: "http://" + dashboard,
            "content-type": "application/json",
          }
        : { host: dashboard },
      timeout: 15000,
    },
    (reply) => {
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
    },
  );
  upstream.on("timeout", () => upstream.destroy());
  upstream.on("error", () => {
    if (!res.headersSent) res.writeHead(502);
    res.end("Dashboard unavailable");
  });
  req.pipe(upstream);
});
app.listen(19095, "127.0.0.1", () => {
  const serve = spawn(
    "tailscale",
    ["serve", "--https=8443", "--yes", "http://127.0.0.1:19095"],
    { stdio: "inherit" },
  );
  serve.on("exit", (code) => {
    app.close();
    process.exitCode = code || 0;
  });
  for (const signal of ["SIGINT", "SIGTERM"])
    process.on(signal, () => serve.kill("SIGINT"));
});
