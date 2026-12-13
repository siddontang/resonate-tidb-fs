// Run with only storage.sh running. Use a separate tenant for destructive process tests.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { resolve } from "node:path";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
assert.ok(
  !("TIDB_FS_URL" in process.env || "TIDB_FS_KEY_FILE" in process.env),
  "Use recovery.mjs only with local test storage",
);
const cwd = resolve(".state/recovery"),
  url = "http://127.0.0.1:19094";
mkdirSync(cwd + "/.state", { recursive: true, mode: 0o700 });
if (!existsSync(cwd + "/.state/api-key")) {
  const r = await fetch("http://127.0.0.1:19091/v1/provision", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  assert.ok(r.ok);
  const { api_key } = await r.json();
  writeFileSync(cwd + "/.state/api-key", api_key, { mode: 0o600 });
}
execFileSync(process.execPath, ["wait-fs.mjs", cwd + "/.state/api-key"]);
let children = [];
async function waitFor(fn) {
  for (let i = 0; i < 120; i++) {
    const r = await fn();
    if (r) return r;
    await sleep(200);
  }
  throw Error("Timed out: " + fn);
}
async function start() {
  const run = (path, args = []) => {
    const child = spawn(path, args, { cwd, stdio: "inherit" });
    children.push(child);
    return child;
  };
  const ready = async (u) => {
    assert.ok(children.every((c) => c.exitCode === null));
    return fetch(u).then(
      (r) => r.ok,
      () => false,
    );
  };
  run(resolve("target/debug/resonate-server-tidbfs"));
  await waitFor(() => ready("http://127.0.0.1:19093/console/"));
  run(process.execPath, [resolve("app.mjs")]);
  await waitFor(() => ready(url + "/api/workflows"));
}
async function crash() {
  await Promise.all(
    children.map(async (c) => {
      if (c.exitCode !== null || c.signalCode) return;
      const ended = once(c, "exit");
      c.kill("SIGKILL");
      await ended;
    }),
  );
  children = [];
}
const id = "test-" + Date.now();
async function action(action, idOverride = id) {
  const r = await fetch(url + "/api/action", {
    method: "POST",
    headers: { "content-type": "application/json", origin: url },
    body: JSON.stringify({ action, id: idOverride, title: "Test release" }),
  });
  return r.status;
}
async function state(state, idOverride = id) {
  return waitFor(async () =>
    (await (await fetch(url + "/api/workflows")).json()).find(
      (r) => r.id === idOverride && r.state === state,
    ),
  );
}
try {
  await start();
  assert.equal(await action("invoke"), 200);
  const pending = await state("waiting");
  assert.ok(pending.revision);
  await crash();
  await start();
  assert.deepEqual(await state("waiting"), pending);
  assert.equal(await action("halt"), 200);
  const halted = await state("halted");
  await crash();
  await start();
  assert.deepEqual(await state("halted"), halted);
  assert.equal(await action("continue"), 200);
  await state("waiting");
  assert.equal(await action("approve"), 200);
  const resolved = await state("resolved");
  assert.ok(resolved.receipt);
  assert.equal(await action("reject"), 409);
  assert.equal(await action("invoke"), 409);
  await crash();
  await start();
  assert.deepEqual(await state("resolved"), resolved);
  assert.deepEqual(
    await (await fetch(url + "/api/" + resolved.receipt)).json(),
    { id, title: "Test release", decision: "approved" },
  );
  const other = id + "-reject";
  assert.equal(await action("invoke", other), 200);
  await state("waiting", other);
  assert.equal(await action("reject", other), 200);
  assert.equal((await state("rejected", other)).receipt, undefined);
  console.log(
    "PASS: three SIGKILL restarts, halt, resume, approve, duplicate, receipt and rejection",
  );
} finally {
  await crash();
}
