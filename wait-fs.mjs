import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
const key = readFileSync(process.argv[2] || ".state/api-key", "utf8").trim();
for (let i = 0; i < 120; i++) {
  const r = await fetch("http://127.0.0.1:19091/v1/fs/?list&limit=1", {
    headers: { Authorization: "Bearer " + key },
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  if (r.ok) process.exit(0);
  if (![429, 502, 503].includes(r.status))
    throw Error("Workspace refused request: " + r.status);
  await sleep(250);
}
throw Error("Workspace did not become ready");
