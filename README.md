# Raft Consensus Visualizer

[![CI](https://github.com/maneesh-bijjula/raft-consensus-visualizer/actions/workflows/ci.yml/badge.svg)](https://github.com/maneesh-bijjula/raft-consensus-visualizer/actions/workflows/ci.yml)
[![Live Demo](https://img.shields.io/badge/demo-live%20on%20GitHub%20Pages-10b981)](https://maneesh-bijjula.github.io/raft-consensus-visualizer/)
[![License: MIT](https://img.shields.io/badge/License-MIT-emerald.svg)](LICENSE)

An interactive **5-node Raft distributed consensus simulator and network-partition lab** built with **TypeScript, React, SVG, and Tailwind CSS**.

Watch **leader elections, log replication, randomized timeouts, split-brain network partitions, stale-leader step-downs, and divergent log healing** happen live — with a deterministic protocol engine and continuous safety-invariant checking.

**[Launch Live Visualizer →](https://maneesh-bijjula.github.io/raft-consensus-visualizer/)**

## Key Features

- **Faithful Raft State Machine (`src/engine/raft.ts`):** Implements `Follower`, `Candidate`, and `Leader` transitions, persistent terms and votes, log up-to-dateness checks during elections, `prevLogIndex`/`prevLogTerm` consistency checks, conflict suffix truncation, and Raft §5.4.2 current-term commit rules.
- **Animated RPC Packets:** Color-coded `RequestVote`, `VoteGranted`, `AppendEntries`, `ACK`, `Heartbeat`, and dropped partition packets fly between nodes with radial election-timeout countdown rings.
- **Chaos & Split-Brain Lab:**
  - **Partition `[2 | 3]` / Heal:** Isolate `[N1, N2]` (minority) from `[N3, N4, N5]` (majority), submit writes to both sides, and watch the minority stall while the majority commits — then heal to watch stale-leader fencing and log convergence.
  - **Kill / Restart Any Node** or one-click **Kill Current Leader**.
  - **Target Specific Nodes:** Send client writes to `Auto (Active Leader)`, a follower (rejected), or an isolated minority leader (uncommitted divergence).
- **Replicated Log Matrix & KV State Machine:** Side-by-side color-coded log view distinguishing committed vs. uncommitted entries, plus per-node applied key-value state and a live cluster event feed.
- **Live Safety Invariant Verifier:** Continuously checks **Election Safety**, **Log Matching**, and **State Machine Safety** on every simulation tick and across randomized multi-seed chaos tests in Vitest.

## Built-In Scenarios

| Scenario | What It Demonstrates |
| --- | --- |
| **Normal Replication** | Healthy 5-node cluster committing `SET` commands across a `3/5` majority |
| **Leader Crash & Failover** | `N1` crashes; surviving followers time out, bump term, and elect a new leader |
| **Split-Brain Partition `[2 \| 3]`** | Isolated old leader holds an uncommitted write (`SET stale=99`) while the majority elects a new leader and safely overwrites it after healing |

## Architecture

```mermaid
flowchart LR
    UI["React + Interactive SVG Canvas"] --> Actions["Client Writes, Crash/Restart & Partitions"]
    Actions --> Engine["Deterministic Raft Engine (src/engine/raft.ts)"]
    Engine --> Checks["Safety Invariant Verifier (Election / Log / SM)"]
    Checks --> UI
```

All simulation runs client-side with a seeded Mulberry32 PRNG, enabling instant $0 static hosting and reproducible unit/chaos tests.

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
npm test            # Vitest Raft protocol & safety-invariant chaos tests
npm run build       # Production build (dist/)
```

## License

Released under the [MIT License](LICENSE).
