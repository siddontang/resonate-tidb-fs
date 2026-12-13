import {
  Resonate,
  Codec,
  Never,
} from "../resonate/impl/sdk/ts/dist/src/index.js";
import { readFileSync } from "node:fs";
const url = "http://127.0.0.1:19093";
const key = readFileSync(".state/api-key", "utf8").trim();
const codec = new Codec();
export const worker = new Resonate({ url });
export async function file(path, options = {}) {
  return fetch("http://127.0.0.1:19091/v1/fs/" + path, {
    ...options,
    headers: { Authorization: "Bearer " + key, ...options.headers },
    signal: AbortSignal.timeout(8000),
    redirect: "error",
  });
}
export async function rpc(kind, data = {}) {
  const r = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      kind,
      head: { version: "2026-04-01", corrId: crypto.randomUUID() },
      data,
    }),
    signal: AbortSignal.timeout(8000),
  });
  const message = await r.json();
  if (!r.ok || message.head.status >= 300)
    throw Error(kind + " failed (" + message.head.status + ")");
  return message.data;
}
async function saveReceipt(_, id, title) {
  const path = "receipt-" + id + ".json";
  const body = JSON.stringify({ id, title, decision: "approved" }, null, 2);
  const r = await file(path, {
    method: "PUT",
    body,
    headers: { "X-Dat9-Expected-Revision": "0" },
  });
  if (!r.ok) {
    if (r.status !== 409) throw Error("Could not write receipt");
    const existing = await file(path);
    if (!existing.ok || (await existing.text()) !== body)
      throw Error("Receipt conflict");
  }
  return path;
}
function* approval(ctx, id, title) {
  const decision = yield* ctx.promise({ timeout: 7 * 86400000 });
  const answer = yield* decision;
  if (answer !== "approve") throw Error("Declined by reviewer");
  return yield* ctx.run(saveReceipt, id, title);
}
worker.register("approval", approval);
export async function invoke(id, title) {
  await worker.beginRun(
    id,
    approval,
    id,
    title,
    worker.options({ retryPolicy: new Never(), timeout: 7 * 86400000 }),
  );
}
export async function decide(id, action) {
  await worker.promises.resolve(id + ":0", codec.encode(action));
}
async function search(type) {
  let rows = [],
    cursor;
  do {
    const page = await rpc(type + ".search", { limit: 100, cursor });
    rows.push(...page[type + "s"]);
    cursor = page.cursor;
  } while (cursor);
  return rows;
}
export async function snapshot() {
  const promises = await search("promise");
  const tasks = new Map((await search("task")).map((t) => [t.id, t]));
  const files = await file("?list");
  if (!files.ok) throw Error("Workspace offline");
  const entries = (await files.json()).entries;
  const byName = new Map(entries.map((e) => [e.name, e]));
  const byId = new Map(promises.map((p) => [p.id, p]));
  return promises
    .filter(
      (p) =>
        p.id === p.tags?.["resonate:origin"] &&
        codec.decode(p.param)?.func === "approval",
    )
    .map((p) => {
      const id = p.id,
        task = tasks.get(id),
        decision = byId.get(id + ":0"),
        doc = byName.get("res-wf~1" + id);
      const state =
        p.state === "rejected_timedout"
          ? "timedout"
          : p.state === "rejected_canceled"
            ? "rejected"
            : p.state !== "pending"
              ? p.state
              : task?.state === "halted"
                ? "halted"
                : decision?.state === "pending"
                  ? "waiting"
                  : "running";
      const receipt = byName.get("receipt-" + id + ".json");
      return {
        id,
        title: codec.decode(p.param).args[1],
        state,
        created: p.createdAt,
        completed: p.settledAt,
        task: task?.state,
        revision: doc?.revision,
        size: doc?.size,
        decision: codec.decode(decision?.value),
        receipt: receipt?.name,
      };
    })
    .sort((a, b) => b.created - a.created);
}
