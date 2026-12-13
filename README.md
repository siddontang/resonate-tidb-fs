# Resonate on TiDB Filesystem

Run a durable approval workflow, stop the server while a reviewer is deciding, then continue where you left off. [Resonate](https://github.com/resonatehq/resonate) runs the workflow. TiDB Filesystem stores workflow state, timers and approval receipts. Connect to an existing workspace or run the full stack locally with [Drive9](https://github.com/mem9-ai/drive9).

![Dashboard showing seven live workflows, including a halted workflow and a pending review](docs/overview.png)

## Run directly on TiDB Filesystem

Use this path if you already have a TiDB Filesystem workspace. Resonate, its worker and the dashboard run on your machine. The workflow state, timers and receipts live in your workspace. You can skip installing Go, TiDB and Drive9.

### 1. Build the demo

Install Git, Rust with Cargo, Node.js 22.12 or newer, npm 10 or newer, Bash, curl and nc. Clone both repositories into the same parent directory. Use a fresh Resonate checkout because the build installs its SDK dependencies.

```sh
git clone https://github.com/siddontang/resonate-tidb-fs.git
git clone https://github.com/resonatehq/resonate.git
git -C resonate checkout 5b1a3701ab736179f8ae8387b5668b3f4fb36f8f
cd resonate-tidb-fs
./build.sh --direct
```

### 2. Connect a workspace

Choose a dedicated workspace and get its filesystem API endpoint and workspace key. Use only one Resonate server per workspace. The key must allow listing, reading, inspecting file metadata, conditional writes and deletes.

Replace the example URL below with the service origin. The client adds `/v1/fs/` itself. Use HTTPS for remote services. For a filesystem already running on this machine, you can use a loopback URL such as `http://127.0.0.1:19091`.

```sh
export TIDB_FS_URL='https://fs.example.com'
export TIDB_FS_KEY_FILE="$PWD/.state/workspace.key"
bash -c 'umask 077; read -rs -p "Workspace API key: " key && echo && printf "%s\n" "$key" > "$TIDB_FS_KEY_FILE"'
```

Paste the raw key at the hidden prompt. The build created the private, Git-ignored `.state/` directory. If you already have a file containing only the key, set `TIDB_FS_KEY_FILE` to its absolute path and skip the prompt.

### 3. Start Resonate

```sh
./run.sh --direct --seed
```

Open the [dashboard](http://127.0.0.1:19094) and [Resonate console](http://127.0.0.1:19093/console/). The optional `--seed` adds seven examples, skipping IDs that already exist. Omit it to start with your workspace as it is. Direct mode checks access before starting the engine and never provisions a workspace.

### 4. Verify persistence

Open **Workflows**, find `demo-resolved-1` and click **View receipt**. Stop the demo with Ctrl+C. In the same terminal, read the receipt straight from TiDB Filesystem while Resonate is stopped.

```sh
node --input-type=module <<'JS'
import { filesystem } from "./filesystem.mjs";
const response = await filesystem()("receipt-demo-resolved-1.json");
if (!response.ok) throw Error("HTTP " + response.status);
console.log(await response.json());
JS
```

Expect `decision: 'approved'`. Restart with the same workspace to see the saved workflows. In a new terminal, repeat the two `export` commands from step 2 first.

```sh
./run.sh --direct
```

If startup reports HTTP 401 or 403, check that the key belongs to the endpoint and can access the workspace. For HTTP 404, check that the URL points to the API origin and contains no path. We tested direct mode against an existing TiDB Filesystem server on loopback.

## Run the full stack locally

If you do not have a workspace, this option starts TiDB and Drive9 and provisions a local workspace. Use a fresh terminal or run `unset TIDB_FS_URL TIDB_FS_KEY_FILE` before switching to this mode.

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

The seven example workflows run through the SDK. The dashboard reads live promises, tasks and file metadata every five seconds. New approvals expire after seven days. Restarting preserves prior decisions.

## How it works

- [The Rust server](src/main.rs) assembles Resonate’s blob engine, HTTP gateway, web console, poll transport and timer service. [The storage adapter](src/store.rs) implements Resonate’s `Store` trait over Drive9’s HTTP API.
- Each workflow origin has a file. Logical keys use the prefix `res-` and escape `~` as `~0` and `/` as `~1`. Timer records are files too. The engine rebuilds its timer queue at startup.
- Creation requires revision zero. Updates check file identity and use a conditional write against the observed revision. Within one engine, a lock prevents deletion between those steps and keeps metadata and contents consistent on reads. Use a dedicated workspace with no other writers to the engine files.
- [The worker](worker.mjs) runs a generator function using the Resonate TypeScript SDK. Approving creates a deterministic receipt. If the write is retried, the existing bytes must match. Approvals do not trigger any real-world action.

This is a single-node demo. Search scans the workspace. Local unistore demonstrates restart persistence. It provides no replication or high availability.

## Test the local stack

Stop the demo, run `./storage.sh` with the same `TIDB_BIN` setting and wait for the filesystem to become ready. In another terminal, from this directory, run

```sh
cargo test --locked
node recovery.mjs
```

The Rust test races creates and updates and tries a stale version after delete and recreate. The Node test uses a separate workspace. It kills its own engine and worker three times and checks waiting, halted and resolved states, duplicate requests, receipt contents and rejection. Stop storage before running the full demo again.

## Optional private viewing

With the local dashboard running, execute `node tailscale.mjs` on a machine signed into Tailscale with Serve enabled. Open the printed HTTPS URL from a device signed in to the same Tailscale account. Only the dashboard is proxied. The helper uses loopback port 19095 and Tailscale HTTPS port 8443. Stop it with Ctrl+C.
