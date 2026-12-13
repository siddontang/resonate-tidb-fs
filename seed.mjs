import { invoke, rpc, snapshot, decide, worker } from "./worker.mjs";
import { setTimeout as sleep } from "node:timers/promises";
const examples = [
  ["demo-approval-1", "Publish the launch brief", "waiting"],
  ["demo-halted-1", "Release the new pricing page", "halted"],
  ["demo-rejected-1", "Approve the travel budget", "rejected"],
  ["demo-resolved-1", "Renew hosting", "resolved"],
  ["demo-resolved-2", "Publish the changelog", "resolved"],
  ["demo-resolved-3", "Send the monthly report", "resolved"],
  ["demo-resolved-4", "Approve the design review", "resolved"],
];
async function until(id, state) {
  for (let i = 0; i < 80; i++) {
    const item = (await snapshot()).find((w) => w.id === id);
    if (item?.state === state) return;
    await sleep(150);
  }
  throw Error(id + " did not reach " + state);
}
try {
  const existing = new Set((await snapshot()).map((w) => w.id));
  for (const [id, title, state] of examples) {
    if (existing.has(id)) continue;
    await invoke(id, title);
    await until(id, "waiting");
    if (state === "halted") await rpc("task.halt", { id });
    else if (state !== "waiting")
      await decide(id, state === "resolved" ? "approve" : "reject");
    await until(id, state);
  }
  console.table(
    (await snapshot()).map(({ id, state, revision, receipt }) => ({
      id,
      state,
      revision,
      receipt,
    })),
  );
} finally {
  await worker.stop();
}
