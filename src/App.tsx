import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Github,
  Layers,
  Pause,
  Play,
  RotateCcw,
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
  createInitialCluster,
  setNetworkPartition,
  stepCluster,
  submitClientWrite,
  toggleNodeAlive,
} from './engine/raft';
import type { ScenarioId } from './engine/types';

const SCENARIOS: { id: ScenarioId; label: string }[] = [
  { id: 'normal', label: 'Normal Replication' },
  { id: 'leader-crash', label: 'Leader Crash & Failover' },
  { id: 'split-brain', label: 'Split-Brain Partition [2 | 3]' },
];

const SAMPLE_KEYS = ['x', 'y', 'z', 'count', 'user', 'rate', 'mode'];

export default function App() {
  const [scenario, setScenario] = useState<ScenarioId>('normal');
  const [cluster, setCluster] = useState(() => createInitialCluster('normal', 1337));
  const [selectedNodeId, setSelectedNodeId] = useState('N1');
  const [running, setRunning] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [cmdInput, setCmdInput] = useState('SET x=42');
  const [targetId, setTargetId] = useState<string>('auto');
  const [writeSeq, setWriteSeq] = useState(1);
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null);

  const showToast = useCallback((ok: boolean, text: string) => {
    setToast({ ok, text });
    window.setTimeout(() => {
      setToast((cur) => (cur?.text === text ? null : cur));
    }, 2600);
  }, []);

  useEffect(() => {
    if (!running) return;
    const tickMs = 50;
    const interval = window.setInterval(() => {
      setCluster((prev) => stepCluster(prev, tickMs * speed));
    }, tickMs);
    return () => window.clearInterval(interval);
  }, [running, speed]);

  const loadScenario = (id: ScenarioId) => {
    setScenario(id);
    setCluster(createInitialCluster(id, 1337 + Math.floor(Math.random() * 1000)));
    setSelectedNodeId('N1');
    setRunning(true);
  };

  const handleWrite = (e?: React.FormEvent) => {
    e?.preventDefault();
    const cmd = cmdInput.trim();
    if (!cmd) return;
    const res = submitClientWrite(cluster, cmd, targetId === 'auto' ? undefined : targetId);
    setCluster(res.state);
    showToast(res.ok, res.message);
    if (res.ok) {
      const nextKey = SAMPLE_KEYS[writeSeq % SAMPLE_KEYS.length];
      setWriteSeq((s) => s + 1);
      setCmdInput(`SET ${nextKey}=${(writeSeq + 1) * 10}`);
    }
  };

  const handleKillLeader = () => {
    const leader = cluster.nodes.find((n) => n.alive && n.role === 'leader');
    if (!leader) {
      showToast(false, 'No alive leader to kill.');
      return;
    }
    setCluster((prev) => toggleNodeAlive(prev, leader.id));
    showToast(true, `Crashed leader ${leader.id}`);
  };

  const selectedNode = cluster.nodes.find((n) => n.id === selectedNodeId) ?? cluster.nodes[0];
  const allInvariantsOk =
    cluster.invariants.electionSafety &&
    cluster.invariants.logMatching &&
    cluster.invariants.stateMachineSafety;

  return (
    <div className="flex min-h-screen w-full flex-col bg-slate-950 text-slate-100 xl:h-screen xl:overflow-hidden">
      {/* TopBar */}
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-800/90 bg-slate-950/95 px-4 py-2.5 backdrop-blur">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-emerald-500 to-sky-500 shadow-lg shadow-emerald-500/20">
            <Layers className="h-4 w-4 text-white" />
          </div>
          <div className="leading-tight">
            <h1 className="text-sm font-bold tracking-tight text-white">
              Raft Consensus Visualizer
            </h1>
            <p className="hidden text-[10.5px] text-slate-400 sm:block">
              Interactive Leader Election, Replication &amp; Network Partition Lab
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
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
              onClick={() => setRunning((r) => !r)}
              className={`flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition ${
                running
                  ? 'bg-emerald-500/15 text-emerald-300'
                  : 'bg-amber-500/15 text-amber-300'
              }`}
              title={running ? 'Pause simulation' : 'Resume simulation'}
            >
              {running ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            </button>
            <button
              onClick={() => setCluster((prev) => stepCluster(prev, 250))}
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
        <aside className="flex w-full shrink-0 flex-col gap-3 overflow-y-auto border-b border-slate-800/90 bg-slate-950/90 p-3.5 xl:w-72 xl:border-b-0 xl:border-r">
          {/* Client Write */}
          <form
            onSubmit={handleWrite}
            className="rounded-xl border border-slate-800 bg-slate-900/50 p-3"
          >
            <h2 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-sky-400">
              Client Write
            </h2>
            <input
              value={cmdInput}
              onChange={(e) => setCmdInput(e.target.value)}
              placeholder="SET key=value"
              className="mb-2 w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-white outline-none focus:border-sky-500"
            />
            <div className="mb-2 flex items-center gap-1.5">
              <label className="text-[10.5px] text-slate-400">Target:</label>
              <select
                value={targetId}
                onChange={(e) => setTargetId(e.target.value)}
                className="flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 font-mono text-[11px] text-slate-200 outline-none"
              >
                <option value="auto">Auto (Active Leader)</option>
                {cluster.nodes.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.id} ({n.alive ? n.role : 'offline'})
                  </option>
                ))}
              </select>
            </div>
            <button
              type="submit"
              className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-sky-600 py-1.5 text-xs font-semibold text-white transition hover:bg-sky-500"
            >
              <Send className="h-3.5 w-3.5" />
              Append Entry
            </button>
          </form>

          {/* Chaos Controls */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-3">
            <h2 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-rose-400">
              Chaos Controls
            </h2>
            <div className="space-y-1.5">
              <button
                onClick={() => setCluster((prev) => setNetworkPartition(prev, !prev.partitioned))}
                className={`flex w-full items-center gap-2 rounded-lg border px-2.5 py-2 text-left text-xs font-medium transition ${
                  cluster.partitioned
                    ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                    : 'border-rose-500/30 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20'
                }`}
              >
                <Split className="h-3.5 w-3.5 shrink-0" />
                {cluster.partitioned ? 'Heal Network Partition' : 'Partition [2 | 3]'}
              </button>

              <button
                onClick={handleKillLeader}
                className="flex w-full items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-left text-xs font-medium text-amber-300 transition hover:bg-amber-500/20"
              >
                <Skull className="h-3.5 w-3.5 shrink-0" />
                Kill Current Leader
              </button>

              <button
                onClick={() => setCluster((prev) => toggleNodeAlive(prev, selectedNode.id))}
                className="flex w-full items-center justify-between rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-500"
              >
                <span>{selectedNode.alive ? `Crash ${selectedNode.id}` : `Restart ${selectedNode.id}`}</span>
                <span className="font-mono text-[10px] text-slate-400">{selectedNode.role}</span>
              </button>
            </div>
          </div>

          {/* Live Safety Invariants */}
          <div
            className={`rounded-xl border p-3 ${
              allInvariantsOk
                ? 'border-emerald-500/30 bg-emerald-500/5'
                : 'border-rose-500/50 bg-rose-500/10'
            }`}
          >
            <h2 className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
              <ShieldCheck className="h-3.5 w-3.5" />
              Safety Invariants
            </h2>
            <div className="space-y-1.5 text-[11px]">
              {[
                { label: 'Election Safety', ok: cluster.invariants.electionSafety },
                { label: 'Log Matching', ok: cluster.invariants.logMatching },
                { label: 'State Machine Safety', ok: cluster.invariants.stateMachineSafety },
              ].map((item) => (
                <div key={item.label} className="flex items-center justify-between">
                  <span className="text-slate-300">{item.label}</span>
                  {item.ok ? (
                    <span className="flex items-center gap-1 font-mono text-[10px] text-emerald-400">
                      <CheckCircle2 className="h-3 w-3" /> OK
                    </span>
                  ) : (
                    <span className="flex items-center gap-1 font-mono text-[10px] text-rose-400">
                      <XCircle className="h-3 w-3" /> FAIL
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Compact stats */}
          <div className="mt-auto grid grid-cols-2 gap-1.5">
            <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-2">
              <div className="text-[10px] text-slate-400">Committed</div>
              <div className="font-mono text-sm font-bold text-white">
                {cluster.totalWritesCommitted}
              </div>
            </div>
            <div className="rounded-lg border border-slate-800 bg-slate-900/60 p-2">
              <div className="text-[10px] text-slate-400">Elections</div>
              <div className="font-mono text-sm font-bold text-amber-300">
                {cluster.totalElections}
              </div>
            </div>
          </div>
        </aside>

        {/* Center Canvas */}
        <main className="relative flex min-h-[380px] min-w-0 flex-1 p-3">
          {toast && (
            <div
              className={`pointer-events-none absolute left-1/2 top-5 z-20 -translate-x-1/2 rounded-lg border px-3 py-1.5 text-xs font-medium shadow-xl backdrop-blur ${
                toast.ok
                  ? 'border-emerald-500/40 bg-emerald-950/90 text-emerald-200'
                  : 'border-rose-500/40 bg-rose-950/90 text-rose-200'
              }`}
            >
              {toast.text}
            </div>
          )}
          <ClusterCanvas
            cluster={cluster}
            selectedNodeId={selectedNode.id}
            onSelectNode={setSelectedNodeId}
          />
        </main>

        {/* Right Log / State Machine / Event Panel */}
        <LogPanel
          cluster={cluster}
          selectedNode={selectedNode}
          onSelectNode={setSelectedNodeId}
        />
      </div>
    </div>
  );
}
