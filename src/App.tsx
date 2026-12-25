import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  Github,
  History,
  Layers,
  Pause,
  Play,
  RotateCcw,
  Search,
  Send,
  ShieldCheck,
  Skull,
  Split,
  StepForward,
  XCircle,
} from 'lucide-react';
import { ClusterCanvas } from './components/ClusterCanvas';
import { LogPanel } from './components/LogPanel';
import {
  compactLeaderLog,
  createInitialCluster,
  setNetworkPartition,
  stepCluster,
  submitClientWrite,
  submitLinearizableRead,
  toggleLink,
  toggleNodeAlive,
} from './engine/raft';
import type { ClusterSize, ClusterState, ScenarioId } from './engine/types';

const SCENARIOS: { id: ScenarioId; label: string }[] = [
  { id: 'normal', label: 'Normal Replication' },
  { id: 'leader-crash', label: 'Leader Crash & Failover' },
  { id: 'split-brain', label: 'Split-Brain Partition [2 | 3]' },
  { id: 'split-vote', label: 'Split Vote (Tied Election)' },
];

const SAMPLE_KEYS = ['x', 'y', 'z', 'count', 'user', 'rate', 'mode'];
const MAX_HISTORY = 80;

export default function App() {
  const [clusterSize, setClusterSize] = useState<ClusterSize>(5);
  const [scenario, setScenario] = useState<ScenarioId>('normal');
  const [liveCluster, setLiveCluster] = useState<ClusterState>(() =>
    createInitialCluster('normal', 1337, 5),
  );
  // Flight-recorder snapshots for time-travel scrubbing.
  const [history, setHistory] = useState<ClusterState[]>(() => [liveCluster]);
  const [scrubIndex, setScrubIndex] = useState<number | null>(null); // null = LIVE
  const tickCounterRef = useRef(0);

  const [selectedNodeId, setSelectedNodeId] = useState('N1');
  const [running, setRunning] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [cmdInput, setCmdInput] = useState('SET x=42');
  const [readKey, setReadKey] = useState('a');
  const [targetId, setTargetId] = useState<string>('auto');
  const [writeSeq, setWriteSeq] = useState(1);
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null);

  const showToast = useCallback((ok: boolean, text: string) => {
    setToast({ ok, text });
    window.setTimeout(() => {
      setToast((cur) => (cur?.text === text ? null : cur));
    }, 2800);
  }, []);

  const recordState = useCallback((next: ClusterState, force = false) => {
    setLiveCluster(next);
    if (force || tickCounterRef.current % 6 === 0) {
      setHistory((prev) => [...prev.slice(-(MAX_HISTORY - 1)), next]);
    }
  }, []);

  useEffect(() => {
    if (!running || scrubIndex !== null) return;
    const tickMs = 50;
    const interval = window.setInterval(() => {
      tickCounterRef.current += 1;
      setLiveCluster((prev) => {
        const next = stepCluster(prev, tickMs * speed);
        if (tickCounterRef.current % 6 === 0) {
          setHistory((h) => [...h.slice(-(MAX_HISTORY - 1)), next]);
        }
        return next;
      });
    }, tickMs);
    return () => window.clearInterval(interval);
  }, [running, speed, scrubIndex]);

  const displayedCluster =
    scrubIndex !== null ? (history[scrubIndex] ?? liveCluster) : liveCluster;

  const isScrubbing = scrubIndex !== null;

  const loadScenario = (id: ScenarioId, size: ClusterSize = clusterSize) => {
    const fresh = createInitialCluster(id, 1337 + Math.floor(Math.random() * 1000), size, {
      autoNoOp: liveCluster.autoNoOp,
      packetDropPct: liveCluster.packetDropPct,
      rpcLatencyMs: liveCluster.rpcLatencyMs,
    });
    setScenario(id);
    setClusterSize(size);
    setLiveCluster(fresh);
    setHistory([fresh]);
    setScrubIndex(null);
    tickCounterRef.current = 0;
    setSelectedNodeId('N1');
    setTargetId('auto');
    setRunning(true);
  };

  const ensureLive = () => {
    if (scrubIndex !== null) setScrubIndex(null);
  };

  const handleWrite = (e?: React.FormEvent) => {
    e?.preventDefault();
    const cmd = cmdInput.trim();
    if (!cmd) return;
    ensureLive();
    const res = submitClientWrite(liveCluster, cmd, targetId === 'auto' ? undefined : targetId);
    recordState(res.state, true);
    showToast(res.ok, res.message);
    if (res.ok) {
      const nextKey = SAMPLE_KEYS[writeSeq % SAMPLE_KEYS.length];
      setWriteSeq((s) => s + 1);
      setCmdInput(`SET ${nextKey}=${(writeSeq + 1) * 10}`);
    }
  };

  const handleRead = () => {
    ensureLive();
    const res = submitLinearizableRead(
      liveCluster,
      readKey,
      targetId === 'auto' ? undefined : targetId,
    );
    recordState(res.state, true);
    showToast(res.ok, res.message);
  };

  const handleCompact = () => {
    ensureLive();
    const res = compactLeaderLog(
      liveCluster,
      targetId === 'auto' ? undefined : targetId,
    );
    recordState(res.state, true);
    showToast(res.ok, res.message);
  };

  const handleKillLeader = () => {
    ensureLive();
    const leader = liveCluster.nodes.find((n) => n.alive && n.role === 'leader');
    if (!leader) {
      showToast(false, 'No alive leader to kill.');
      return;
    }
    recordState(toggleNodeAlive(liveCluster, leader.id), true);
    showToast(true, `Crashed leader ${leader.id}`);
  };

  const handleToggleLink = (a: string, b: string) => {
    ensureLive();
    recordState(toggleLink(liveCluster, a, b), true);
    const severed = !liveCluster.severedLinks.includes(a < b ? `${a}|${b}` : `${b}|${a}`);
    showToast(true, severed ? `Severed link ${a} ✕ ${b}` : `Healed link ${a} ↔ ${b}`);
  };

  const selectedNode =
    displayedCluster.nodes.find((n) => n.id === selectedNodeId) ?? displayedCluster.nodes[0];
  const allInvariantsOk =
    displayedCluster.invariants.electionSafety &&
    displayedCluster.invariants.logMatching &&
    displayedCluster.invariants.stateMachineSafety;

  return (
    <div className="flex min-h-screen w-full flex-col bg-slate-950 text-slate-100 xl:h-screen xl:overflow-hidden">
      {/* TopBar */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-800/90 bg-slate-950/95 px-4 py-2 backdrop-blur">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-emerald-500 to-sky-500 shadow-lg shadow-emerald-500/20">
            <Layers className="h-4 w-4 text-white" />
          </div>
          <div className="leading-tight">
            <h1 className="text-sm font-bold tracking-tight text-white">
              Raft Consensus Visualizer
            </h1>
            <p className="hidden text-[10.5px] text-slate-400 sm:block">
              Elections, Snapshots, Linearizable Reads &amp; Partition Lab
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Cluster size switcher */}
          <div className="flex items-center rounded-lg border border-slate-800 bg-slate-900 p-0.5 text-[10.5px]">
            {([3, 5, 7] as ClusterSize[]).map((sz) => (
              <button
                key={sz}
                onClick={() => loadScenario(scenario, sz)}
                className={`rounded px-2 py-1 font-mono font-semibold transition ${
                  clusterSize === sz
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : 'text-slate-400 hover:text-white'
                }`}
                title={`Switch to ${sz}-node cluster`}
              >
                {sz}N
              </button>
            ))}
          </div>

          <select
            aria-label="Scenario"
            value={scenario}
            onChange={(e) => loadScenario(e.target.value as ScenarioId)}
            className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-slate-100 outline-none focus:border-emerald-500"
          >
            {SCENARIOS.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>

          <div className="flex items-center rounded-lg border border-slate-800 bg-slate-900 p-0.5">
            <button
              onClick={() => {
                setScrubIndex(null);
                setRunning((r) => !r);
              }}
              className={`flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition ${
                running && !isScrubbing
                  ? 'bg-emerald-500/15 text-emerald-300'
                  : 'bg-amber-500/15 text-amber-300'
              }`}
              title={running ? 'Pause simulation' : 'Resume simulation'}
            >
              {running && !isScrubbing ? (
                <Pause className="h-3.5 w-3.5" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
            </button>
            <button
              onClick={() => {
                ensureLive();
                recordState(stepCluster(liveCluster, 250), true);
              }}
              className="rounded px-1.5 py-1 text-slate-300 hover:bg-slate-800 hover:text-white"
              title="Step forward 250ms"
            >
              <StepForward className="h-3.5 w-3.5" />
            </button>
            <div className="mx-0.5 h-4 w-px bg-slate-800" />
            {[0.5, 1, 2].map((s) => (
              <button
                key={s}
                onClick={() => setSpeed(s)}
                className={`rounded px-1.5 py-1 font-mono text-[10px] font-medium transition ${
                  speed === s ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {s}×
              </button>
            ))}
          </div>

          <button
            onClick={() => loadScenario(scenario)}
            className="rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-slate-400 hover:border-slate-700 hover:text-white"
            title="Reset scenario"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>

          <a
            href="https://github.com/maneesh-bijjula/raft-consensus-visualizer"
            target="_blank"
            rel="noreferrer"
            className="rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-slate-400 hover:border-slate-700 hover:text-white"
            title="View source on GitHub"
          >
            <Github className="h-4 w-4" />
          </a>
        </div>
      </header>

      {/* Main 3-column workspace */}
      <div className="flex min-h-0 flex-1 flex-col xl:flex-row">
        {/* Left Control Panel */}
        <aside className="flex w-full shrink-0 flex-col gap-2.5 overflow-y-auto border-b border-slate-800/90 bg-slate-950/90 p-3 xl:w-72 xl:border-b-0 xl:border-r">
          {/* Client Write + ReadIndex */}
          <form
            onSubmit={handleWrite}
            className="rounded-xl border border-slate-800 bg-slate-900/50 p-2.5"
          >
            <h2 className="mb-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-sky-400">
              Client Requests
            </h2>
            <div className="mb-1.5 flex items-center gap-1.5">
              <label className="text-[10px] text-slate-400">Target:</label>
              <select
                value={targetId}
                onChange={(e) => setTargetId(e.target.value)}
                className="flex-1 rounded border border-slate-700 bg-slate-950 px-1.5 py-1 font-mono text-[10.5px] text-slate-200 outline-none"
              >
                <option value="auto">Auto (Active Leader)</option>
                {liveCluster.nodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.id} ({n.alive ? n.role : 'offline'})
                  </option>
                ))}
              </select>
            </div>
            <div className="mb-1.5 flex gap-1.5">
              <input
                value={cmdInput}
                onChange={(e) => setCmdInput(e.target.value)}
                placeholder="SET key=val"
                className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px] text-white outline-none focus:border-sky-500"
              />
              <button
                type="submit"
                className="flex shrink-0 items-center gap-1 rounded-lg bg-sky-600 px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-sky-500"
              >
                <Send className="h-3 w-3" />
                Write
              </button>
            </div>
            <div className="flex gap-1.5">
              <input
                value={readKey}
                onChange={(e) => setReadKey(e.target.value)}
                placeholder="key"
                className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px] text-white outline-none focus:border-cyan-500"
              />
              <button
                type="button"
                onClick={handleRead}
                className="flex shrink-0 items-center gap-1 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-1 text-[11px] font-semibold text-cyan-200 transition hover:bg-cyan-500/25"
                title="Linearizable ReadIndex GET confirmed by majority quorum"
              >
                <Search className="h-3 w-3" />
                GET
              </button>
            </div>
          </form>

          {/* Chaos & Snapshots */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-2.5">
            <h2 className="mb-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-rose-400">
              Chaos &amp; Maintenance
            </h2>
            <div className="space-y-1.5">
              <button
                onClick={() => {
                  ensureLive();
                  recordState(setNetworkPartition(liveCluster, !liveCluster.partitioned), true);
                }}
                className={`flex w-full items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left text-[11.5px] font-medium transition ${
                  liveCluster.partitioned
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                    : 'border-rose-500/30 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20'
                }`}
              >
                <Split className="h-3.5 w-3.5 shrink-0" />
                {liveCluster.partitioned ? 'Heal Network Partition' : 'Partition Cluster'}
              </button>

              <button
                onClick={handleKillLeader}
                className="flex w-full items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-left text-[11.5px] font-medium text-amber-300 transition hover:bg-amber-500/20"
              >
                <Skull className="h-3.5 w-3.5 shrink-0" />
                Kill Current Leader
              </button>

              <button
                onClick={handleCompact}
                className="flex w-full items-center gap-2 rounded-lg border border-purple-500/35 bg-purple-500/10 px-2.5 py-1.5 text-left text-[11.5px] font-medium text-purple-200 transition hover:bg-purple-500/20"
                title="Compact committed leader log into a snapshot (triggers InstallSnapshot for lagging followers)"
              >
                <Camera className="h-3.5 w-3.5 shrink-0" />
                Compact Log (Snapshot)
              </button>

              <button
                onClick={() => {
                  ensureLive();
                  recordState(toggleNodeAlive(liveCluster, selectedNode.id), true);
                }}
                className="flex w-full items-center justify-between rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 text-[11.5px] font-medium text-slate-200 transition hover:border-slate-500"
              >
                <span>
                  {selectedNode.alive ? `Crash ${selectedNode.id}` : `Restart ${selectedNode.id}`}
                </span>
                <span className="font-mono text-[10px] text-slate-400">{selectedNode.role}</span>
              </button>
            </div>

            {/* Network sliders */}
            <div className="mt-2.5 space-y-2 border-t border-slate-800 pt-2">
              <div>
                <div className="mb-0.5 flex justify-between text-[10px] text-slate-300">
                  <span>Packet Drop %</span>
                  <span className="font-mono text-rose-300">
                    {Math.round(liveCluster.packetDropPct * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={0.4}
                  step={0.05}
                  value={liveCluster.packetDropPct}
                  onChange={(e) =>
                    setLiveCluster((prev) => ({
                      ...prev,
                      packetDropPct: parseFloat(e.target.value),
                    }))
                  }
                  className="h-1 w-full cursor-pointer appearance-none rounded-full bg-slate-700 accent-rose-500"
                />
              </div>

              <div>
                <div className="mb-0.5 flex justify-between text-[10px] text-slate-300">
                  <span>RPC Latency</span>
                  <span className="font-mono text-sky-300">{liveCluster.rpcLatencyMs} ms</span>
                </div>
                <input
                  type="range"
                  min={250}
                  max={1100}
                  step={50}
                  value={liveCluster.rpcLatencyMs}
                  onChange={(e) =>
                    setLiveCluster((prev) => ({
                      ...prev,
                      rpcLatencyMs: parseInt(e.target.value, 10),
                    }))
                  }
                  className="h-1 w-full cursor-pointer appearance-none rounded-full bg-slate-700 accent-sky-500"
                />
              </div>

              <label className="flex cursor-pointer items-center justify-between text-[10.5px] text-slate-300">
                <span>Leader NOOP on election</span>
                <input
                  type="checkbox"
                  checked={liveCluster.autoNoOp}
                  onChange={(e) =>
                    setLiveCluster((prev) => ({ ...prev, autoNoOp: e.target.checked }))
                  }
                  className="h-3.5 w-3.5 accent-emerald-500"
                />
              </label>
            </div>
          </div>

          {/* Live Safety Invariants */}
          <div
            className={`rounded-xl border p-2.5 ${
              allInvariantsOk
                ? 'border-emerald-500/30 bg-emerald-500/5'
                : 'border-rose-500/50 bg-rose-500/10'
            }`}
          >
            <h2 className="mb-1.5 flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-emerald-300">
              <ShieldCheck className="h-3.5 w-3.5" />
              Safety Invariants
            </h2>
            <div className="space-y-1 text-[10.5px]">
              {[
                { label: 'Election Safety', ok: displayedCluster.invariants.electionSafety },
                { label: 'Log Matching', ok: displayedCluster.invariants.logMatching },
                { label: 'State Machine Safety', ok: displayedCluster.invariants.stateMachineSafety },
              ].map((item) => (
                <div key={item.label} className="flex items-center justify-between">
                  <span className="text-slate-300">{item.label}</span>
                  {item.ok ? (
                    <span className="flex items-center gap-1 font-mono text-[9.5px] text-emerald-400">
                      <CheckCircle2 className="h-3 w-3" /> OK
                    </span>
                  ) : (
                    <span className="flex items-center gap-1 font-mono text-[9.5px] text-rose-400">
                      <XCircle className="h-3 w-3" /> FAIL
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Compact counters */}
          <div className="mt-auto grid grid-cols-3 gap-1">
            <div className="rounded-lg border border-slate-800 bg-slate-900/60 px-2 py-1.5">
              <div className="text-[9px] text-slate-400">Commits</div>
              <div className="font-mono text-xs font-bold text-white">
                {displayedCluster.totalWritesCommitted}
              </div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-900/60 px-2 py-1.5">
              <div className="text-[9px] text-slate-400">Elections</div>
              <div className="font-mono text-xs font-bold text-amber-300">
                {displayedCluster.totalElections}
              </div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-900/60 px-2 py-1.5">
              <div className="text-[9px] text-slate-400">Drops</div>
              <div className="font-mono text-xs font-bold text-rose-300">
                {displayedCluster.totalPacketsDropped}
              </div>
            </div>
          </div>
        </aside>

        {/* Center Canvas + Time-Travel Flight Recorder */}
        <main className="flex min-h-[420px] min-w-0 flex-1 flex-col gap-2 p-3">
          <div className="min-h-0 flex-1">
            <ClusterCanvas
              cluster={displayedCluster}
              selectedNodeId={selectedNode.id}
              onSelectNode={setSelectedNodeId}
              onToggleLink={handleToggleLink}
              toast={toast}
            />
          </div>

          {/* Time-Travel Flight Recorder Scrubber */}
          <div className="flex shrink-0 items-center gap-2.5 rounded-xl border border-slate-800/90 bg-slate-900/70 px-3 py-1.5">
            <div className="flex shrink-0 items-center gap-1.5 text-[10.5px] font-semibold text-slate-300">
              <History className="h-3.5 w-3.5 text-sky-400" />
              <span className="hidden sm:inline">Timeline</span>
            </div>
            <input
              type="range"
              aria-label="Simulation timeline scrubber"
              min={0}
              max={Math.max(0, history.length - 1)}
              value={scrubIndex ?? Math.max(0, history.length - 1)}
              onChange={(e) => {
                setRunning(false);
                setScrubIndex(parseInt(e.target.value, 10));
              }}
              className="h-1.5 flex-1 cursor-pointer appearance-none rounded-full bg-slate-700 accent-sky-500"
            />
            <span className="shrink-0 font-mono text-[10px] text-slate-400">
              {(displayedCluster.timeMs / 1000).toFixed(1)}s
            </span>
            <button
              onClick={() => {
                setScrubIndex(null);
                setRunning(true);
              }}
              className={`shrink-0 rounded-md px-2 py-0.5 font-mono text-[10px] font-bold transition ${
                isScrubbing
                  ? 'bg-sky-600 text-white hover:bg-sky-500'
                  : 'bg-emerald-500/20 text-emerald-300'
              }`}
            >
              {isScrubbing ? 'JUMP LIVE' : 'LIVE'}
            </button>
          </div>
        </main>

        {/* Right Log / State Machine / Event Panel */}
        <LogPanel
          cluster={displayedCluster}
          selectedNode={selectedNode}
          onSelectNode={setSelectedNodeId}
        />
      </div>
    </div>
  );
}
