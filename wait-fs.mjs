import { filesystem } from "./filesystem.mjs";
import { setTimeout as sleep } from "node:timers/promises";
const file = filesystem(process.argv[2]);
for (let i = 0; i < 120; i++) {
  const r = await file("?list&limit=1");
  if (r.ok) process.exit(0);
  if (![429, 502, 503].includes(r.status))
    throw Error("Workspace refused request: " + r.status);
  await sleep(250);
}
throw Error("Workspace did not become ready");
