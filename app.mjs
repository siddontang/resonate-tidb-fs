import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { file, invoke, snapshot, decide, rpc, worker } from "./worker.mjs";
const host = "127.0.0.1:19094";
const assets = new Map([
  ["/", ["index.html", "text/html"]],
  ["/style.css", ["style.css", "text/css"]],
  ["/ui.js", ["ui.js", "text/javascript"]],
]);
const locks = new Set();
const app = createServer(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  );
  res.setHeader("X-Content-Type-Options", "nosniff");
  function json(code, payload) {
    res.writeHead(code, { "Content-Type": "application/json" });
    res.end(JSON.stringify(payload));
  }
  let lock;
  try {
    if (req.headers.host !== host) return json(403, "Open http://" + host);
    if (req.method === "GET") {
      if (assets.has(req.url)) {
        const [name, type] = assets.get(req.url);
        res.setHeader("Content-Type", type + "; charset=utf-8");
        return res.end(readFileSync(new URL("./web/" + name, import.meta.url)));
      }
      if (req.url === "/api/workflows") return json(200, await snapshot());
      if (/^\/api\/receipt-[a-z0-9-]{1,60}\.json$/.test(req.url)) {
        const r = await file(req.url.slice(5));
        return r.ok
          ? json(200, await r.json())
          : json(404, "Receipt unavailable");
      }
      return json(404, "Not found");
    }
    if (
      req.method !== "POST" ||
      req.url !== "/api/action" ||
      req.headers.origin !== "http://" + host ||
      req.headers["content-type"] !== "application/json"
    )
      return json(403, "Invalid request");
    let data = "";
    for await (const part of req) {
      data += part;
      if (data.length > 2048) return json(413, "Request too large");
    }
    const { id, action, title } = JSON.parse(data);
    if (typeof id !== "string" || !/^[a-z0-9][a-z0-9-]{0,59}$/.test(id))
      return json(400, "Use lowercase letters, digits and dashes for the ID.");
    if (locks.has(id)) return json(409, "This workflow is being updated.");
    locks.add(id);
    lock = id;
    const row = (await snapshot()).find((w) => w.id === id);
    if (action === "invoke") {
      if (row) return json(409, "This workflow ID already exists.");
      if (typeof title !== "string" || !title.trim() || title.length > 100)
        return json(400, "Enter an approval request.");
      await invoke(id, title.trim());
    } else if (action === "continue" && row?.state === "halted")
      await rpc("task.continue", { id });
    else if (action === "halt" && row?.state === "waiting")
      await rpc("task.halt", { id });
    else if (["approve", "reject"].includes(action) && row?.state === "waiting")
      await decide(id, action);
    else
      return json(
        409,
        "Workflow changed. Refresh and check its current state.",
      );
    json(200, { id });
  } catch (e) {
    console.error(e.name, e.code || "request failed");
    json(
      503,
      "Could not reach the workflow engine or workspace. Refresh to check the result.",
    );
  } finally {
    if (lock) locks.delete(lock);
  }
});
app.listen(19094, "127.0.0.1", () => console.log("http://" + host));
for (const sig of ["SIGINT", "SIGTERM"])
  process.on(sig, async () => {
    app.close();
    await worker.stop();
  });
