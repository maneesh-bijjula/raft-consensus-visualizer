import { ScrollText, Terminal } from 'lucide-react';
import type { ClusterState, RaftNode } from '../engine/types';

const TERM_COLORS = [
  'bg-slate-800 border-slate-600 text-slate-200',
  'bg-sky-500/20 border-sky-500/60 text-sky-200',
  'bg-emerald-500/20 border-emerald-500/60 text-emerald-200',
  'bg-violet-500/20 border-violet-500/60 text-violet-200',
  'bg-amber-500/20 border-amber-500/60 text-amber-200',
  'bg-rose-500/20 border-rose-500/60 text-rose-200',
];

function termClass(term: number, committed: boolean): string {
  const palette = TERM_COLORS[term % TERM_COLORS.length];
  return committed ? `${palette} border-solid` : `${palette} border-dashed opacity-75`;
}

interface LogPanelProps {
  cluster: ClusterState;
  selectedNode: RaftNode;
  onSelectNode: (id: string) => void;
}

export function LogPanel({ cluster, selectedNode, onSelectNode }: LogPanelProps) {
  const maxLogLen = Math.max(4, ...cluster.nodes.map((n) => n.log.length));
  const indices = Array.from({ length: maxLogLen }, (_, i) => i + 1);

  return (
    <aside className="flex w-full shrink-0 flex-col gap-3 overflow-y-auto border-l border-slate-800/90 bg-slate-950/90 p-3.5 xl:w-96">
      {/* Replicated Log Matrix */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-3">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-300">
            <ScrollText className="h-3.5 w-3.5 text-sky-400" />
            Replicated Logs
          </h2>
          <span className="text-[10px] text-slate-500">solid = committed</span>
        </div>

        <div className="overflow-x-auto">
          <div className="space-y-1.5">
            {cluster.nodes.map((node) => (
              <div key={node.id} className="flex items-center gap-1.5">
                <button
                  onClick={() => onSelectNode(node.id)}
                  className={`w-10 shrink-0 rounded px-1 py-1 text-left font-mono text-[10.5px] font-bold transition ${
                    node.id === selectedNode.id
                      ? 'bg-slate-700 text-white'
                      : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                  }`}
                >
                  {node.id}
                </button>
                <div className="flex gap-1">
                  {indices.map((idx) => {
                    const entry = node.log[idx - 1];
                    if (!entry) {
                      return (
                        <div
                          key={idx}
                          className="flex h-7 w-12 items-center justify-center rounded border border-slate-800/70 bg-slate-950/50 font-mono text-[9px] text-slate-700"
                        >
                          #{idx}
                        </div>
                      );
                    }
                    const committed = idx <= node.commitIndex;
                    return (
                      <div
                        key={idx}
                        title={`#${entry.index} (Term ${entry.term}): ${entry.command} — ${
                          committed ? 'COMMITTED' : 'UNCOMMITTED'
                        }`}
                        className={`flex h-7 w-12 flex-col items-center justify-center rounded border px-0.5 font-mono leading-tight ${termClass(
                          entry.term,
                          committed,
                        )}`}
                      >
                        <span className="text-[9px] font-bold">T{entry.term}</span>
                        <span className="w-full truncate text-center text-[7.5px] opacity-90">
                          {entry.command.replace(/^SET\s+/i, '')}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Selected Node KV State Machine */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-3">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
            {selectedNode.id} State Machine
          </h3>
          <span className="font-mono text-[10px] text-slate-400">
            votedFor: {selectedNode.votedFor ?? '—'}
          </span>
        </div>
        {Object.keys(selectedNode.stateMachine).length === 0 ? (
          <p className="font-mono text-[11px] text-slate-500">(empty)</p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {Object.entries(selectedNode.stateMachine).map(([k, v]) => (
              <span
                key={k}
                className="rounded-md border border-slate-700 bg-slate-950 px-2 py-0.5 font-mono text-[11px] text-emerald-300"
              >
                {k} = {v}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Event Feed */}
      <div className="flex min-h-[180px] flex-1 flex-col rounded-xl border border-slate-800 bg-slate-900/50 p-3">
        <h3 className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-300">
          <Terminal className="h-3.5 w-3.5 text-emerald-400" />
          Cluster Event Log
        </h3>
        <div className="flex-1 space-y-1.5 overflow-y-auto pr-1 font-mono text-[10.5px]">
          {cluster.events.map((ev) => {
            const color =
              ev.category === 'chaos'
                ? 'text-rose-300'
                : ev.category === 'commit'
                  ? 'text-emerald-300'
                  : ev.category === 'election'
                    ? 'text-amber-300'
                    : 'text-sky-300';
            return (
              <div key={ev.id} className="leading-snug text-slate-300">
                <span className="mr-1.5 text-slate-500">
                  {(ev.timeMs / 1000).toFixed(1)}s
                </span>
                <span className={color}>{ev.message}</span>
              </div>
            );
          })}
        </div>
      </div>
    </aside>
  );
}
