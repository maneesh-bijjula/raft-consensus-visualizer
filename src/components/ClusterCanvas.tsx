import { Crown, Skull, User } from 'lucide-react';
import type { ClusterState, RaftNode, RpcMessage } from '../engine/types';

// Positioned cleanly so [N1, N2] sit LEFT and [N3, N4, N5] sit RIGHT of x = 350 (partition wall).
const NODE_POSITIONS: Record<string, { x: number; y: number }> = {
  N1: { x: 165, y: 150 },
  N2: { x: 165, y: 360 },
  N3: { x: 525, y: 105 },
  N4: { x: 605, y: 260 },
  N5: { x: 525, y: 405 },
};

const VIEW_W = 760;
const VIEW_H = 510;
const NODE_R = 46;

function roleColors(node: RaftNode) {
  if (!node.alive) {
    return { stroke: '#f43f5e', fill: '#1e1018', badgeBg: 'bg-rose-500/20', text: 'text-rose-300' };
  }
  switch (node.role) {
    case 'leader':
      return {
        stroke: '#10b981',
        fill: '#06261d',
        badgeBg: 'bg-emerald-500/20',
        text: 'text-emerald-300',
      };
    case 'candidate':
      return {
        stroke: '#f59e0b',
        fill: '#261d09',
        badgeBg: 'bg-amber-500/20',
        text: 'text-amber-300',
      };
    default:
      return { stroke: '#38bdf8', fill: '#0b192c', badgeBg: 'bg-sky-500/20', text: 'text-sky-300' };
  }
}

function packetColor(m: RpcMessage): string {
  if (m.dropped) return '#f43f5e';
  if (m.isHeartbeat) return '#64748b';
  switch (m.kind) {
    case 'RequestVote':
      return '#f59e0b';
    case 'RequestVoteReply':
      return '#38bdf8';
    case 'AppendEntries':
      return '#10b981';
    case 'AppendEntriesReply':
      return '#2dd4bf';
  }
}

function packetLabel(m: RpcMessage): string {
  if (m.isHeartbeat) return 'HB';
  switch (m.kind) {
    case 'RequestVote':
      return 'RV';
    case 'RequestVoteReply':
      return 'Vote';
    case 'AppendEntries':
      return 'AE';
    case 'AppendEntriesReply':
      return 'ACK';
  }
}

interface ClusterCanvasProps {
  cluster: ClusterState;
  selectedNodeId: string;
  onSelectNode: (id: string) => void;
}

export function ClusterCanvas({ cluster, selectedNodeId, onSelectNode }: ClusterCanvasProps) {
  const nodeMap = new Map(cluster.nodes.map((n) => [n.id, n]));

  // Draw unique pairwise links.
  const links: { a: RaftNode; b: RaftNode; blocked: boolean }[] = [];
  for (let i = 0; i < cluster.nodes.length; i++) {
    for (let j = i + 1; j < cluster.nodes.length; j++) {
      const a = cluster.nodes[i];
      const b = cluster.nodes[j];
      const blocked =
        !a.alive || !b.alive || (cluster.partitioned && a.group !== b.group);
      links.push({ a, b, blocked });
    }
  }

  const circum = 2 * Math.PI * (NODE_R + 7);

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden rounded-2xl border border-slate-800/90 bg-slate-950/90">
      {/* Subtle Legend */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-slate-800/70 px-3.5 py-2 text-[10.5px] text-slate-400">
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-emerald-400" /> Leader
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-amber-400" /> Candidate / RV
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-sky-400" /> Follower / Vote
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-teal-400" /> ACK
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full bg-rose-500" /> Offline / Dropped
        </span>
        <span className="ml-auto font-mono text-slate-500">
          Quorum: 3/5 · t={(cluster.timeMs / 1000).toFixed(1)}s
        </span>
      </div>

      <div className="relative flex-1 min-h-[320px]">
        <svg
          viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
          className="h-full w-full select-none"
          preserveAspectRatio="xMidYMid meet"
        >
          <defs>
            <pattern id="raftGrid" width="28" height="28" patternUnits="userSpaceOnUse">
              <circle cx="1" cy="1" r="1" fill="#1e293b" />
            </pattern>
            <filter id="glowGreen" x="-40%" y="-40%" width="180%" height="180%">
              <feGaussianBlur stdDeviation="5" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          <rect width={VIEW_W} height={VIEW_H} fill="url(#raftGrid)" />

          {/* Partition Group Labels */}
          {cluster.partitioned && (
            <>
              <rect
                x="35"
                y="32"
                width="275"
                height="446"
                rx="22"
                fill="rgba(244,63,94,0.04)"
                stroke="rgba(244,63,94,0.22)"
                strokeDasharray="6 6"
              />
              <text
                x="172"
                y="58"
                textAnchor="middle"
                className="fill-rose-400 text-[11px] font-semibold uppercase tracking-widest"
              >
                Minority Partition (2/5 · Cannot Commit)
              </text>

              <rect
                x="388"
                y="32"
                width="335"
                height="446"
                rx="22"
                fill="rgba(16,185,129,0.04)"
                stroke="rgba(16,185,129,0.24)"
                strokeDasharray="6 6"
              />
              <text
                x="555"
                y="58"
                textAnchor="middle"
                className="fill-emerald-400 text-[11px] font-semibold uppercase tracking-widest"
              >
                Majority Partition (3/5 · Has Quorum)
              </text>

              {/* Glowing Partition Wall */}
              <line
                x1="348"
                y1="22"
                x2="348"
                y2="488"
                stroke="#f43f5e"
                strokeWidth="3"
                strokeDasharray="9 7"
                opacity="0.9"
              />
              <rect x="308" y="242" width="80" height="22" rx="6" fill="#4c0519" stroke="#f43f5e" />
              <text
                x="348"
                y="256"
                textAnchor="middle"
                className="fill-rose-200 font-mono text-[9.5px] font-bold"
              >
                PARTITION
              </text>
            </>
          )}

          {/* Pairwise Network Links */}
          {links.map(({ a, b, blocked }) => {
            const p1 = NODE_POSITIONS[a.id];
            const p2 = NODE_POSITIONS[b.id];
            return (
              <line
                key={`${a.id}-${b.id}`}
                x1={p1.x}
                y1={p1.y}
                x2={p2.x}
                y2={p2.y}
                stroke={blocked ? 'rgba(244,63,94,0.22)' : 'rgba(71,85,105,0.48)'}
                strokeWidth={blocked ? 1.2 : 1.5}
                strokeDasharray={blocked ? '4 6' : undefined}
              />
            );
          })}

          {/* Flying RPC Packets */}
          {cluster.messages.map((m) => {
            const from = NODE_POSITIONS[m.from];
            const to = NODE_POSITIONS[m.to];
            if (!from || !to) return null;
            // If dropped due to partition, stop halfway near the wall.
            const effectiveT = m.dropped ? Math.min(m.progress, 0.5) : m.progress;
            const x = from.x + (to.x - from.x) * effectiveT;
            const y = from.y + (to.y - from.y) * effectiveT;
            const color = packetColor(m);
            const r = m.isHeartbeat ? 5 : 9;
            return (
              <g
                key={m.id}
                transform={`translate(${x}, ${y})`}
                opacity={m.dropped && m.progress > 0.5 ? 0.35 : 0.96}
              >
                <circle r={r} fill={color} stroke="#020617" strokeWidth="1.5" />
                {!m.isHeartbeat && (
                  <text
                    y="3"
                    textAnchor="middle"
                    className="fill-slate-950 font-mono text-[6.5px] font-bold"
                  >
                    {m.dropped ? '×' : packetLabel(m)}
                  </text>
                )}
              </g>
            );
          })}

          {/* Nodes */}
          {cluster.nodes.map((node) => {
            const pos = NODE_POSITIONS[node.id];
            if (!pos) return null;
            const colors = roleColors(node);
            const selected = node.id === selectedNodeId;
            const timerRatio =
              node.alive && node.role !== 'leader'
                ? Math.max(0, Math.min(1, node.electionTimerMs / node.electionTimeoutMs))
                : 0;

            return (
              <g
                key={node.id}
                transform={`translate(${pos.x}, ${pos.y})`}
                role="button"
                tabIndex={0}
                aria-pressed={selected}
                aria-label={`Inspect node ${node.id}, ${node.alive ? node.role : 'offline'}, term ${node.currentTerm}, commit index ${node.commitIndex}`}
                onClick={() => onSelectNode(node.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectNode(node.id);
                  }
                }}
                className="cursor-pointer outline-none focus-visible:opacity-100"
              >
                {/* Keyboard focus ring */}
                <circle
                  r={NODE_R + 17}
                  fill="none"
                  stroke="#38bdf8"
                  strokeWidth="2"
                  opacity="0"
                  className="raft-focus-ring pointer-events-none transition-opacity"
                />

                {/* Selection ring */}
                {selected && (
                  <circle
                    r={NODE_R + 13}
                    fill="none"
                    stroke="#e2e8f0"
                    strokeWidth="1.5"
                    strokeDasharray="4 4"
                    opacity="0.7"
                  />
                )}

                {/* Election timeout progress ring for non-leaders */}
                {node.alive && node.role !== 'leader' && (
                  <>
                    <circle
                      r={NODE_R + 7}
                      fill="none"
                      stroke="#1e293b"
                      strokeWidth="3.5"
                    />
                    <circle
                      r={NODE_R + 7}
                      fill="none"
                      stroke={node.role === 'candidate' ? '#f59e0b' : '#38bdf8'}
                      strokeWidth="3.5"
                      strokeDasharray={circum}
                      strokeDashoffset={circum * (1 - timerRatio)}
                      strokeLinecap="round"
                      transform="rotate(-90)"
                      opacity="0.85"
                    />
                  </>
                )}

                {/* Main node circle */}
                <circle
                  r={NODE_R}
                  fill={colors.fill}
                  stroke={colors.stroke}
                  strokeWidth={node.role === 'leader' && node.alive ? 3.5 : 2.5}
                  filter={node.role === 'leader' && node.alive ? 'url(#glowGreen)' : undefined}
                  opacity={node.alive ? 1 : 0.65}
                />

                {/* Role Icon */}
                <foreignObject x="-12" y="-30" width="24" height="20">
                  <div className="flex items-center justify-center">
                    {!node.alive ? (
                      <Skull className="h-4 w-4 text-rose-400" />
                    ) : node.role === 'leader' ? (
                      <Crown className="h-4 w-4 text-emerald-300" />
                    ) : (
                      <User
                        className={`h-4 w-4 ${
                          node.role === 'candidate' ? 'text-amber-300' : 'text-sky-300'
                        }`}
                      />
                    )}
                  </div>
                </foreignObject>

                {/* Node ID */}
                <text
                  y="3"
                  textAnchor="middle"
                  className="fill-white text-[15px] font-bold tracking-tight"
                >
                  {node.id}
                </text>

                {/* Term & Commit */}
                <text
                  y="20"
                  textAnchor="middle"
                  className="fill-slate-300 font-mono text-[10px] font-medium"
                >
                  T{node.currentTerm} · c{node.commitIndex}
                </text>

                {/* Role label pill underneath */}
                <rect
                  x="-36"
                  y={NODE_R + 12}
                  width="72"
                  height="18"
                  rx="9"
                  fill="#0f172a"
                  stroke={colors.stroke}
                  strokeWidth="1"
                  opacity="0.95"
                />
                <text
                  y={NODE_R + 24.5}
                  textAnchor="middle"
                  className="fill-slate-100 text-[9.5px] font-semibold uppercase tracking-wide"
                >
                  {!node.alive ? 'offline' : node.role}
                </text>
              </g>
            );
          })}
        </svg>

        {/* Active leader quick badge */}
        <div className="pointer-events-none absolute bottom-3 left-3 flex gap-2">
          {cluster.nodes
            .filter((n) => n.alive && n.role === 'leader')
            .map((l) => (
              <div
                key={l.id}
                className="flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-950/85 px-2.5 py-1 text-[11px] font-medium text-emerald-200 backdrop-blur"
              >
                <Crown className="h-3.5 w-3.5 text-emerald-400" />
                Leader: <span className="font-mono font-bold">{l.id}</span> (Term {l.currentTerm})
              </div>
            ))}
          {nodeMap.size > 0 && cluster.nodes.every((n) => !n.alive || n.role !== 'leader') && (
            <div className="flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-950/85 px-2.5 py-1 text-[11px] font-medium text-amber-200 backdrop-blur">
              No active leader — election in progress…
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
