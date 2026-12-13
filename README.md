# Resonate on TiDB Filesystem

Run a durable approval workflow, stop the server while a reviewer is deciding, then continue where you left off. [Resonate](https://github.com/resonatehq/resonate) runs the workflow. [Drive9](https://github.com/mem9-ai/drive9) stores workflow state, timers and approval receipts as files backed by TiDB.

![Dashboard showing seven live workflows, including a halted workflow and a pending review](docs/overview.png)

## Run locally

The demo uses two public dependencies in sibling directories. Use fresh clones because the build installs the TypeScript SDK dependencies. You need Go, Rust with Cargo, Node.js with npm, a classic TiDB server binary, a MySQL client, Bash, jq, curl and nc. Tested on Apple silicon with Go 1.27, Rust 1.100.1, Node 26 and TiDB nightly 77d801c in unistore mode.

```sh
git clone https://github.com/siddontang/resonate-tidb-fs.git
git clone https://github.com/resonatehq/resonate.git
git -C resonate checkout 5b1a3701ab736179f8ae8387b5668b3f4fb36f8f
git clone https://github.com/mem9-ai/drive9.git
git -C drive9 checkout 2707d3253466d682791d31666d64f7475fbfc2aa

cd resonate-tidb-fs
./build.sh
TIDB_BIN=/absolute/path/to/tidb-server ./run.sh
```

Open [the dashboard](http://127.0.0.1:19094) once its URL appears. The [Resonate console](http://127.0.0.1:19093/console/) is also available on this machine. The launcher uses loopback ports 14090 and 19091 through 19094. Stop it with Ctrl+C. Keep the private `.state/` directory for restarts. It contains database files, credentials, objects and logs.

## Try a durable approval

1. Click **Invoke Workflow** and enter a request. The worker suspends on a durable promise. Note the ID and file revision.
2. Select **Halt**. Stop the stack, start it again with the same command, then select **Continue** to return to the review step.
3. Select **Approve**. Under **Workflows**, click **View receipt** to read the JSON file from the workspace. Try **Reject** on another workflow. It ends without a receipt.

![Workflow details showing the stored receipt and file revision](docs/receipt.png)

The seven initial workflows run through the SDK. The dashboard reads live promises, tasks and file metadata every five seconds. New approvals expire after seven days. Restarting preserves prior decisions.

## How it works

- [The Rust server](src/main.rs) assembles Resonate’s blob engine, HTTP gateway, web console, poll transport and timer service. [The storage adapter](src/store.rs) implements Resonate’s `Store` trait over Drive9’s HTTP API.
- Each workflow origin has a file. Logical keys use the prefix `res-` and escape `~` as `~0` and `/` as `~1`. Timer records are files too. The engine rebuilds its timer queue at startup.
- Creation requires revision zero. Updates check file identity and use a conditional write against the observed revision. Within one engine, a lock prevents deletion between those steps and keeps metadata and contents consistent on reads. Use a dedicated workspace with no other writers to the engine files.
- [The worker](worker.mjs) runs a generator function using the Resonate TypeScript SDK. Approving creates a deterministic receipt. If the write is retried, the existing bytes must match. The demo sends nothing externally.

This is a single-node demo. Search scans the workspace. Local unistore demonstrates restart persistence. It provides no replication or high availability.

## Verify

Stop the demo, run `./storage.sh` with the same `TIDB_BIN` setting and wait for the filesystem to become ready. In another terminal, from this directory, run

```sh
cargo test --locked
node recovery.mjs
```

The Rust test races creates and updates and tries a stale version after delete and recreate. The Node test uses a separate workspace. It kills its own engine and worker three times and checks waiting, halted and resolved states, duplicate requests, receipt contents and rejection. Stop storage before running the full demo again.

## Optional private viewing

With the local dashboard running, execute `node tailscale.mjs` on a machine signed into Tailscale with Serve enabled. Open the printed HTTPS URL from a device signed in to the same Tailscale account. Only the dashboard is proxied. The helper uses loopback port 19095 and Tailscale HTTPS port 8443. Stop it with Ctrl+C.
