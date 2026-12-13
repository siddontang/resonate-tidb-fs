const $ = (s) => document.querySelector(s);
const modal = $("#modal"),
  panel = $("#panel");
const labels = {
  halted: "Halted",
  rejected: "Rejected",
  timedout: "Timed out",
  waiting: "Waiting",
  running: "Running",
  resolved: "Resolved",
};
const escape = (s) =>
  String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
let rows = [],
  page = "Overview",
  filter = "all",
  busy = false;
const groups = [
  ["all", "Total Workflows", "All workflow states", () => true],
  ["halted", "Halted", "Paused by operator", (r) => r.state === "halted"],
  [
    "rejected",
    "Failed / Timed Out",
    "Rejected or expired",
    (r) => ["rejected", "timedout"].includes(r.state),
  ],
  [
    "waiting",
    "Pending / Waiting",
    "Active or awaiting input",
    (r) => ["waiting", "running"].includes(r.state),
  ],
  [
    "resolved",
    "Resolved",
    "Completed successfully",
    (r) => r.state === "resolved",
  ],
];
const action = (id, a, text, primary = false) =>
  `<button class="${primary ? "primary" : ""}" data-action="${a}" data-id="${escape(id)}">${text}</button>`;
function controls(r) {
  const btn = (...args) => action(r.id, ...args);
  if (r.state === "halted") return btn("continue", "Continue", true);
  if (r.state === "waiting")
    return (
      btn("halt", "Halt") +
      btn("reject", "Reject") +
      btn("approve", "Approve", true)
    );
  return btn("details", r.receipt ? "View receipt" : "Details");
}
function table(list) {
  return `<table><thead><tr><th>Workflow ID</th><th>Function</th><th>State</th><th>File revision</th><th>Created</th><th>Actions</th></tr></thead><tbody>${
    list
      .map(
        (r) => `
    <tr><td><button class="link" data-action="details" data-id="${escape(r.id)}">${escape(r.id)}</button></td>
    <td><code>approval</code></td><td><span class="pill ${r.state}">${labels[r.state] || escape(r.state)}</span></td>
    <td><code>${r.revision ? "v" + r.revision : "—"}</code></td><td>${new Date(r.created).toLocaleTimeString("en-US")}</td>
    <td><div class="actions">${controls(r)}</div></td></tr>`,
      )
      .join("") || '<tr><td colspan="6">No workflows in this state.</td></tr>'
  }</tbody></table>`;
}
function render() {
  $("#page").textContent = page;
  document
    .querySelectorAll("nav button")
    .forEach((b) => b.classList.toggle("active", b.dataset.page === page));
  let html =
    "<h1>" + (page === "Overview" ? "Cluster Overview" : page) + "</h1>";
  if (page === "Overview") {
    html +=
      '<p>Workflows that need attention across the cluster.</p><div class="cards">' +
      groups
        .map(
          ([k, name, hint, test]) =>
            `<button class="${k}" data-filter="${k}">${name}<strong>${rows.filter(test).length}</strong><small>${hint}</small></button>`,
        )
        .join("") +
      "</div>";
    for (const [k, name, , test] of groups.slice(1, 4)) {
      const list = rows.filter(test);
      if (list.length)
        html += `<section><div><h2>${name}</h2><span class="count ${k}">${list.length}</span><button data-filter="${k}">View all →</button></div>${table(list.slice(0, 4))}</section>`;
    }
    if (rows.every((r) => r.state === "resolved"))
      html += "<section><div>No workflows need attention.</div></section>";
  } else if (page === "Workflows") {
    const list = rows.filter(groups.find((g) => g[0] === filter)[3]);
    html +=
      '<p>Select a workflow ID to inspect its file and decision.</p><section><div><h2>Workflow history</h2><span class="count">' +
      list.length +
      '</span><select aria-label="Filter by state">' +
      groups
        .map(
          ([k, name]) =>
            `<option value="${k}" ${k === filter ? "selected" : ""}>${k === "all" ? "All states" : name}</option>`,
        )
        .join("") +
      "</select></div>" +
      table(list) +
      "</section>";
  } else {
    html +=
      "<p>Registered durable functions in this worker.</p><section><div><h2>approval</h2><button data-new>Invoke →</button></div><div>Wait for a reviewer, then save an approval receipt in TiDB Filesystem. A rejection ends the workflow without a receipt.</div><div><code>approval(id, title)</code></div></section>";
  }
  $("#content").innerHTML = html;
}
async function request(url, body) {
  const r = await fetch(
    url,
    body
      ? {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }
      : {},
  );
  const data = await r.json();
  if (!r.ok) throw Error(data);
  return data;
}
async function refresh() {
  const next = await request("/api/workflows");
  $("#connection").textContent = "TiDB Filesystem online";
  $("#connection").className = "live";
  if (
    JSON.stringify(next) !== JSON.stringify(rows) ||
    !$("#content").children.length
  ) {
    rows = next;
    render();
  }
}
function invoke() {
  panel.innerHTML = `<h2>Invoke Workflow</h2><p>Start an approval in Resonate.</p><form>
    <label>Workflow ID<input required name="id" pattern="[a-z0-9][a-z0-9\\-]{0,59}" maxlength="60" value="approval-${crypto.randomUUID().slice(0, 8)}"></label>
    <label>Approval request<input required name="title" maxlength="100" placeholder="Publish the release notes"></label>
    <button class="primary">Invoke Workflow</button></form>`;
  modal.showModal();
  $("input[name=title]").focus();
}
async function details(id) {
  const r = rows.find((w) => w.id === id);
  panel.innerHTML = `<h2>${escape(id)}</h2><p>${escape(r.title)}</p><dl>
   <dt>State</dt><dd>${labels[r.state] || escape(r.state)}</dd><dt>Task</dt><dd>${escape(r.task)}</dd>
   <dt>Workflow file</dt><dd><code>/res-wf~1${escape(id)}</code></dd><dt>Revision</dt><dd>${r.revision} · ${r.size} bytes</dd>
   <dt>Decision</dt><dd>${escape(r.decision || "Awaiting review")}</dd></dl>
   ${r.receipt ? "<code>/" + escape(r.receipt) + "</code><pre>Loading…</pre>" : ""}
   <div class="actions">${["waiting", "halted"].includes(r.state) ? controls(r) : ""}</div>`;
  modal.showModal();
  if (r.receipt)
    $("pre").textContent = JSON.stringify(
      await request("/api/" + r.receipt),
      null,
      2,
    );
}
async function operate(fn) {
  if (busy) return;
  busy = true;
  $("#error").hidden = true;
  $(".warn")?.remove();
  try {
    await fn();
  } catch (e) {
    if (modal.open) {
      const warn = document.createElement("p");
      warn.className = "warn";
      warn.textContent = e.message;
      panel.append(warn);
    } else {
      $("#error").hidden = false;
      $("#error").textContent = e.message;
    }
    $("#connection").className = "";
    $("#connection").textContent = "Refresh to verify";
  } finally {
    busy = false;
  }
}
async function send(data) {
  await request("/api/action", data);
  modal.close();
  await refresh();
  if (data.action === "invoke") {
    filter = "all";
    page = "Workflows";
    render();
  }
  setTimeout(() => operate(refresh), 500);
}
document.addEventListener("submit", (e) => {
  e.preventDefault();
  operate(() =>
    send({ action: "invoke", ...Object.fromEntries(new FormData(e.target)) }),
  );
});
document.addEventListener("change", (e) => {
  if (e.target.matches("select")) {
    filter = e.target.value;
    render();
  }
});
document.addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  const { action, id } = b.dataset;
  if (b.matches(".close")) modal.close();
  else if (b.id === "invoke" || b.hasAttribute("data-new")) invoke();
  else if (b.id === "refresh")
    operate(async () => {
      await refresh();
      render();
    });
  else if (action === "details") operate(() => details(id));
  else if (action) operate(() => send({ action, id }));
  else {
    page = b.dataset.page || "Workflows";
    filter = b.dataset.filter || "all";
    render();
  }
});
operate(refresh);
setInterval(() => {
  if (!document.hidden && !modal.open) operate(refresh);
}, 5000);

// The upstream console runs on the host machine only.
if (location.hostname !== "127.0.0.1")
  document.querySelector("footer a").hidden = true;
