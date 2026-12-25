import { Crown, Skull, User } from 'lucide-react';
import { linkKey, majorityCount } from '../engine/raft';
import type { ClusterSize, ClusterState, RaftNode, RpcMessage } from '../engine/types';

const VIEW_W = 760;
const VIEW_H = 510;
const WALL_X = 345;

// Clean balanced layouts where minority sits LEFT and majority sits RIGHT of WALL_X.
const LAYOUTS: Record<ClusterSize, Record<string, { x: number; y: number }>> = {
  3: {
    N1: { x: 175, y: 255 },
    N2: { x: 525, y: 150 },
    N3: { x: 525, y: 360 },
  },
  5: {
    N1: { x: 165, y: 150 },
    N2: { x: 165, y: 360 },
    N3: { x: 520, y: 105 },
    N4: { x: 605, y: 258 },
    N5: { x: 520, y: 405 },
  },
  7: {
    N1: { x: 165, y: 110 },
    N2: { x: 110, y: 258 },
    N3: { x: 165, y: 405 },
    N4: { x: 495, y: 95 },
    N5: { x: 625, y: 195 },
    N6: { x: 625, y: 325 },
    N7: { x: 495, y: 420 },
  },
};

function nodeRadius(size: ClusterSize): number {
  return size === 7 ? 38 : size === 3 ? 50 : 44;
}

function roleColors(node: RaftNode) {
  if (!node.alive) {
    return { stroke: '#f43f5e', fill: '#1e1018' };
  }
  switch (node.role) {
    case 'leader':
      return { stroke: '#10b981', fill: '#06261d' };
    case 'candidate':
      return { stroke: '#f59e0b', fill: '#261d09' };
    default:
      return { stroke: '#38bdf8', fill: '#0b192c' };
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
    case 'InstallSnapshot':
      return '#a855f7';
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
    case 'InstallSnapshot':
      return 'SNAP';
  }
}

interface ClusterCanvasProps {
  cluster: ClusterState;
  selectedNodeId: string;
  onSelectNode: (id: string) => void;
  onToggleLink: (a: string, b: string) => void;
  toast?: { ok: boolean; text: string } | null;
}

export function ClusterCanvas({
  cluster,
  selectedNodeId,
  onSelectNode,
  onToggleLink,
  toast,
}: ClusterCanvasProps) {
  const positions = LAYOUTS[cluster.clusterSize] ?? LAYOUTS[5];
  const r = nodeRadius(cluster.clusterSize);
  const circum = 2 * Math.PI * (r + 7);
  const quorum = majorityCount(cluster.clusterSize);
  const minority = Math.floor(cluster.clusterSize / 2);

  const links: { a: RaftNode; b: RaftNode; severed: boolean; blocked: boolean }[] = [];
  for (let i = 0; i < cluster.nodes.length; i++) {
    for (let j = i + 1; j < cluster.nodes.length; j++) {
      const a = cluster.nodes[i];
      const b = cluster.nodes[j];
      const severed = cluster.severedLinks.includes(linkKey(a.id, b.id));
      const blocked =
        severed || !a.alive || !b.alive || (cluster.partitioned && a.group !== b.group);
      links.push({ a, b, severed, blocked });
    }
  }

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden rounded-2xl border border-slate-800/90 bg-slate-950/90">
      {/* Compact single-row Legend */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-slate-800/70 px-3 py-1.5 text-[10px] text-slate-400">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
          <span className="flex items-center gap-1 whitespace-nowrap">
            <span className="h-2 w-2 rounded-full bg-emerald-400" /> Leader
          </span>
          <span className="flex items-center gap-1 whitespace-nowrap">
            <span className="h-2 w-2 rounded-full bg-amber-400" /> RV
          </span>
          <span className="flex items-center gap-1 whitespace-nowrap">
            <span className="h-2 w-2 rounded-full bg-sky-400" /> Vote
          </span>
          <span className="flex items-center gap-1 whitespace-nowrap">
            <span className="h-2 w-2 rounded-full bg-teal-400" /> ACK
          </span>
          <span className="flex items-center gap-1 whitespace-nowrap">
            <span className="h-2 w-2 rounded-full bg-purple-400" /> SNAP
          </span>
          <span className="flex items-center gap-1 whitespace-nowrap">
            <span className="h-2 w-2 rounded-full bg-rose-500" /> Dropped
          </span>
        </div>
        <span className="whitespace-nowrap font-mono text-[10px] text-slate-500">
          Quorum {quorum}/{cluster.clusterSize} · {(cluster.timeMs / 1000).toFixed(1)}s
        </span>
      </div>

      <div className="relative min-h-[320px] flex-1">
        {toast && (
          <div
            className={`pointer-events-none absolute left-1/2 top-2.5 z-20 -translate-x-1/2 whitespace-nowrap rounded-lg border px-3 py-1 text-[11px] font-medium shadow-xl backdrop-blur ${
              toast.ok
                ? 'border-emerald-500/40 bg-emerald-950/95 text-emerald-200'
                : 'border-rose-500/40 bg-rose-950/95 text-rose-200'
            }`}
          >
            {toast.text}
          </div>
        )}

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

          {/* Partition Wall */}
          {cluster.partitioned && (
            <>
              <rect
                x="30"
                y="28"
                width="280"
                height="454"
                rx="22"
                fill="rgba(244,63,94,0.04)"
                stroke="rgba(244,63,94,0.22)"
                strokeDasharray="6 6"
              />
              <text
                x="170"
                y="50"
                textAnchor="middle"
                className="fill-rose-400 text-[10.5px] font-semibold uppercase tracking-widest"
              >
                Minority ({minority}/{cluster.clusterSize} · No Quorum)
              </text>

              <rect
                x="382"
                y="28"
                width="348"
                height="454"
                rx="22"
                fill="rgba(16,185,129,0.04)"
                stroke="rgba(16,185,129,0.24)"
                strokeDasharray="6 6"
              />
              <text
                x="556"
                y="50"
                textAnchor="middle"
                className="fill-emerald-400 text-[10.5px] font-semibold uppercase tracking-widest"
              >
                Majority ({cluster.clusterSize - minority}/{cluster.clusterSize} · Quorum)
              </text>

              <line
                x1={WALL_X}
                y1="20"
                x2={WALL_X}
                y2="490"
                stroke="#f43f5e"
                strokeWidth="3"
                strokeDasharray="9 7"
                opacity="0.9"
              />
              <rect x={WALL_X - 40} y="243" width="80" height="22" rx="6" fill="#4c0519" stroke="#f43f5e" />
              <text
                x={WALL_X}
                y="257"
                textAnchor="middle"
                className="fill-rose-200 font-mono text-[9.5px] font-bold"
              >
                PARTITION
              </text>
            </>
          )}

          {/* Clickable Pairwise Links (asymmetric chaos!) */}
          {links.map(({ a, b, severed, blocked }) => {
            const p1 = positions[a.id];
            const p2 = positions[b.id];
            if (!p1 || !p2) return null;
            const mx = (p1.x + p2.x) / 2;
            const my = (p1.y + p2.y) / 2;
            return (
              <g
                key={`${a.id}-${b.id}`}
                role="button"
                tabIndex={0}
                aria-pressed={severed}
                aria-label={
                  severed
                    ? `Heal network link between ${a.id} and ${b.id}`
                    : `Sever network link between ${a.id} and ${b.id}`
                }
                onClick={() => onToggleLink(a.id, b.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onToggleLink(a.id, b.id);
                  }
                }}
                className="group cursor-pointer outline-none"
              >
                <title>
                  {severed
                    ? `Click to heal link ${a.id} ↔ ${b.id}`
                    : `Click to sever link ${a.id} ↔ ${b.id}`}
                </title>
                {/* Invisible wider click target */}
                <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} stroke="transparent" strokeWidth="10" />
                <line
                  x1={p1.x}
                  y1={p1.y}
                  x2={p2.x}
                  y2={p2.y}
                  stroke={
                    severed
                      ? 'rgba(244,63,94,0.68)'
                      : blocked
                        ? 'rgba(244,63,94,0.22)'
                        : 'rgba(71,85,105,0.46)'
                  }
                  strokeWidth={severed ? 2 : 1.4}
                  strokeDasharray={blocked ? '4 6' : undefined}
                  className="transition group-hover:stroke-amber-400 group-focus-visible:stroke-sky-400"
                />
                {severed && (
                  <g transform={`translate(${mx}, ${my})`}>
                    <circle r="7" fill="#4c0519" stroke="#f43f5e" strokeWidth="1.2" />
                    <text
                      y="3"
                      textAnchor="middle"
                      className="fill-rose-200 font-mono text-[8px] font-bold"
                    >
                      ✕
                    </text>
                  </g>
                )}
              </g>
            );
          })}

          {/* Flying RPC Packets */}
          {cluster.messages.map((m) => {
            const from = positions[m.from];
            const to = positions[m.to];
            if (!from || !to) return null;
            const effectiveT = m.dropped ? Math.min(m.progress, 0.5) : m.progress;
            const x = from.x + (to.x - from.x) * effectiveT;
            const y = from.y + (to.y - from.y) * effectiveT;
            const color = packetColor(m);
            const pr = m.isHeartbeat ? 4.5 : m.kind === 'InstallSnapshot' ? 11 : 9;
            return (
              <g
                key={m.id}
                transform={`translate(${x}, ${y})`}
                opacity={m.dropped && m.progress > 0.5 ? 0.35 : 0.96}
                className="pointer-events-none"
              >
                <circle r={pr} fill={color} stroke="#020617" strokeWidth="1.5" />
                {!m.isHeartbeat && (
                  <text
                    y="2.7"
                    textAnchor="middle"
                    className="fill-slate-950 font-mono text-[5.8px] font-bold"
                  >
                    {m.dropped ? '×' : packetLabel(m)}
                  </text>
                )}
              </g>
            );
          })}

          {/* Nodes */}
          {cluster.nodes.map((node) => {
            const pos = positions[node.id];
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
                className="cursor-pointer outline-none"
              >
                <circle
                  r={r + 16}
                  fill="none"
                  stroke="#38bdf8"
                  strokeWidth="2"
                  opacity="0"
                  className="raft-focus-ring pointer-events-none transition-opacity"
                />

                {selected && (
                  <circle
                    r={r + 12}
                    fill="none"
                    stroke="#e2e8f0"
                    strokeWidth="1.5"
                    strokeDasharray="4 4"
                    opacity="0.7"
                  />
                )}

                {node.alive && node.role !== 'leader' && (
                  <>
                    <circle r={r + 7} fill="none" stroke="#1e293b" strokeWidth="3.5" />
                    <circle
                      r={r + 7}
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

                <circle
                  r={r}
                  fill={colors.fill}
                  stroke={colors.stroke}
                  strokeWidth={node.role === 'leader' && node.alive ? 3.5 : 2.5}
                  filter={node.role === 'leader' && node.alive ? 'url(#glowGreen)' : undefined}
                  opacity={node.alive ? 1 : 0.65}
                />

                <foreignObject x="-12" y={-r + 12} width="24" height="18">
                  <div className="flex items-center justify-center">
                    {!node.alive ? (
                      <Skull className="h-3.5 w-3.5 text-rose-400" />
                    ) : node.role === 'leader' ? (
                      <Crown className="h-3.5 w-3.5 text-emerald-300" />
                    ) : (
                      <User
                        className={`h-3.5 w-3.5 ${
                          node.role === 'candidate' ? 'text-amber-300' : 'text-sky-300'
                        }`}
                      />
                    )}
                  </div>
                </foreignObject>

                <text
                  y="3"
                  textAnchor="middle"
                  className="fill-white text-[14px] font-bold tracking-tight"
                >
                  {node.id}
                </text>

                <text
                  y="19"
                  textAnchor="middle"
                  className="fill-slate-300 font-mono text-[9.5px] font-medium"
                >
                  T{node.currentTerm} · c{node.commitIndex}
                </text>

                <rect
                  x="-34"
                  y={r + 11}
                  width="68"
                  height="17"
                  rx="8.5"
                  fill="#0f172a"
                  stroke={colors.stroke}
                  strokeWidth="1"
                />
                <text
                  y={r + 22.5}
                  textAnchor="middle"
                  className="fill-slate-100 text-[9px] font-semibold uppercase tracking-wide"
                >
                  {!node.alive ? 'offline' : node.role}
                </text>

                {node.snapshotIndex > 0 && (
                  <g transform={`translate(0, ${r + 37})`}>
                    <rect
                      x="-26"
                      y="-7"
                      width="52"
                      height="13"
                      rx="4"
                      fill="#3b0764"
                      stroke="#a855f7"
                      strokeWidth="0.8"
                    />
                    <text
                      y="2.5"
                      textAnchor="middle"
                      className="fill-purple-200 font-mono text-[7.5px] font-bold"
                    >
                      SNAP #{node.snapshotIndex}
                    </text>
                  </g>
                )}
              </g>
            );
          })}
        </svg>

        {/* Bottom leader badge + subtle hint */}
        <div className="pointer-events-none absolute bottom-2.5 left-3 right-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            {cluster.nodes
              .filter((n) => n.alive && n.role === 'leader')
              .map((l) => (
                <div
                  key={l.id}
                  className="flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-950/85 px-2 py-0.5 text-[10.5px] font-medium text-emerald-200 backdrop-blur"
                >
                  <Crown className="h-3 w-3 text-emerald-400" />
                  Leader <span className="font-mono font-bold">{l.id}</span> (T{l.currentTerm})
                </div>
              ))}
            {cluster.nodes.every((n) => !n.alive || n.role !== 'leader') && (
              <div className="rounded-lg border border-amber-500/40 bg-amber-950/85 px-2 py-0.5 text-[10.5px] font-medium text-amber-200 backdrop-blur">
                No leader — electing…
              </div>
            )}
          </div>
          <span className="hidden text-[10px] text-slate-500 sm:inline">
            Click any link to sever/heal it
          </span>
        </div>
      </div>
    </div>
  );
}
