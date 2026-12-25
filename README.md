# Raft Consensus Visualizer

[![CI](https://github.com/maneesh-bijjula/raft-consensus-visualizer/actions/workflows/ci.yml/badge.svg)](https://github.com/maneesh-bijjula/raft-consensus-visualizer/actions/workflows/ci.yml)
[![Live Demo](https://img.shields.io/badge/demo-live%20on%20GitHub%20Pages-10b981)](https://maneesh-bijjula.github.io/raft-consensus-visualizer/)
[![License: MIT](https://img.shields.io/badge/License-MIT-emerald.svg)](LICENSE)

An interactive **3 / 5 / 7-node Raft distributed consensus simulator and network-partition lab** built with **TypeScript, React, SVG, and Tailwind CSS**.

Watch **leader elections, split votes, log replication, snapshot compaction (`InstallSnapshot`), linearizable reads (`ReadIndex`), asymmetric link partitions, and time-travel recovery** live — backed by a deterministic protocol engine and continuous safety-invariant checking.

**[Launch Live Visualizer →](https://maneesh-bijjula.github.io/raft-consensus-visualizer/)**

![Raft Consensus Visualizer showing a healed split-brain recovery with converged replicated logs and live safety invariants](docs/screenshots/cluster.png)

## Key Features

- **Faithful Raft State Machine (`src/engine/raft.ts`):** Implements `Follower`, `Candidate`, and `Leader` transitions, persistent terms and votes (preserving `votedFor` on same-term step-downs), log up-to-dateness election checks, `prevLogIndex`/`prevLogTerm` consistency, conflicting-suffix truncation, optional leader `NOOP` entries on election (etcd/TiKV pattern), and Raft §5.4.2 current-term commit rules.
- **Log Compaction & `InstallSnapshot` (`SNAP`):** Compact committed leader logs into snapshots; lagging or restarted followers automatically catch up via animated purple `InstallSnapshot` RPCs.
- **Linearizable Reads (`ReadIndex`):** Send `GET <key>` to any node — reads confirm quorum heartbeats before serving from the leader, or time out and block stale reads when isolated in a minority partition.
- **Asymmetric Network Chaos:** Click **any individual link** to sever/heal just that edge, trigger a full **Partition `[minority | majority]`**, or tune live **Packet Drop `%`** and **RPC Latency**.
- **Time-Travel Flight Recorder:** Scrub backwards and forwards through up to 80 captured cluster snapshots to inspect exact elections, split votes, and log convergence, then jump straight back to `LIVE`.
- **Configurable Cluster Size (`3N` / `5N` / `7N`) & 4 Built-In Scenarios:** *Normal Replication*, *Leader Crash & Failover*, *Split-Brain Partition*, and *Split Vote (Tied Election)*.
- **Live Safety Invariant Verifier:** Continuously checks **Election Safety**, **Log Matching** (including full prefixes), and **State Machine Safety** across every tick and multi-seed Vitest chaos runs.
- **Keyboard Accessible:** SVG cluster nodes support `Tab` navigation, visible focus rings, `aria-label`, and `Enter`/`Space` selection.

## Architecture

```mermaid
flowchart LR
    UI["Interactive SVG Canvas + Timeline Scrubber"] --> Actions["Writes, ReadIndex GET, Snapshots & Link Chaos"]
    Actions --> Engine["Deterministic Raft Engine (src/engine/raft.ts)"]
    Engine --> Checks["Safety Invariant Verifier (Election / Log Prefix / SM)"]
    Checks --> UI
```

All simulation runs client-side with a seeded Mulberry32 PRNG for $0 static hosting and reproducible protocol tests.

## Local Development

```bash
git clone https://github.com/maneesh-bijjula/raft-consensus-visualizer.git
cd raft-consensus-visualizer
npm install
npm run dev
```

### Verification Commands

```bash
npm run typecheck   # Strict TypeScript checking
npm test            # Vitest Raft protocol, snapshot, ReadIndex & invariant tests
npm run build       # Production build (dist/)
```

## License

Released under the [MIT License](LICENSE).
