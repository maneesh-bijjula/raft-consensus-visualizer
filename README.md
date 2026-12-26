# Raft Consensus Visualizer

An interactive 3 / 5 / 7-node Raft distributed consensus simulator and network-partition lab built with TypeScript, React, SVG, and Tailwind CSS. Inspect leader elections, split votes, log replication, snapshot compaction (`InstallSnapshot`), linearizable reads (`ReadIndex`), asymmetric link partitions, and time-travel recovery backed by a deterministic protocol engine and continuous safety-invariant checking.

**[Open Live Demo →](https://maneesh-bijjula.github.io/raft-consensus-visualizer/)**

![Raft Consensus Visualizer showing a 5-node cluster, replicated logs, state machine, timeline scrubber, and live safety invariants](docs/screenshots/cluster.png)

## Key Features

- **Faithful Raft State Machine:** Implements `Follower`, `Candidate`, and `Leader` transitions, persistent terms and votes (preserving `votedFor` on same-term step-downs), log up-to-dateness election checks, `prevLogIndex`/`prevLogTerm` consistency, conflicting-suffix truncation, optional leader `NOOP` entries, and Raft §5.4.2 current-term commit rules.
- **Log Compaction & `InstallSnapshot`:** Compact committed leader logs into snapshots; lagging or restarted followers catch up automatically via animated `InstallSnapshot` RPCs.
- **Linearizable Reads (`ReadIndex`):** Send `GET <key>` to any node to confirm quorum heartbeats before serving, blocking stale reads from isolated minority partitions.
- **Asymmetric Network Chaos:** Sever or heal individual links, trigger full `[minority | majority]` partitions, and tune live packet drop rate and RPC latency.
- **Time-Travel Flight Recorder:** Scrub backwards and forwards across up to 80 captured cluster snapshots to inspect elections, split votes, and log convergence before jumping back to `LIVE`.
- **Cluster Sizing & Scenarios:** Switch between `3N`, `5N`, and `7N` clusters with 4 built-in scenarios: *Normal Replication*, *Leader Crash & Failover*, *Split-Brain Partition*, and *Split Vote*.
- **Live Safety Invariant Verifier:** Continuously checks Election Safety, Log Matching across full prefixes and snapshot boundaries, and State Machine Safety across every tick and multi-seed Vitest chaos runs.
- **Keyboard Accessibility:** SVG cluster nodes and chaos link controls support `Tab` navigation, focus rings, `aria-label` descriptions, and `Enter`/`Space` activation.

## Architecture

```mermaid
flowchart TD
    UI["Interactive SVG Canvas + Timeline Scrubber"] --> Actions["Writes, ReadIndex GET, Snapshots & Link Chaos"]
    Actions --> Engine["Deterministic Raft Engine"]
    Engine --> Checks["Safety Invariant Verifier · Election / Log Prefix / SM"]
    Checks --> UI
```

All simulation runs client-side with a seeded Mulberry32 PRNG for reproducible protocol behavior and automated invariant tests.

## Run Locally

```bash
git clone https://github.com/maneesh-bijjula/raft-consensus-visualizer.git
cd raft-consensus-visualizer
npm install
npm run dev
```

```bash
npm run typecheck && npm test && npm run build
```

## License

MIT — see [LICENSE](LICENSE).
