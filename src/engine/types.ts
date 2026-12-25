export type NodeRole = 'follower' | 'candidate' | 'leader';
export type ClusterSize = 3 | 5 | 7;

export interface LogEntry {
  index: number; // 1-based Raft log index
  term: number;
  command: string; // e.g. "SET x=42" or "NOOP"
}

export interface RaftNode {
  id: string; // 'N1'..'N7'
  role: NodeRole;
  alive: boolean;
  /** 0 (left/minority) or 1 (right/majority) when partitioned. */
  group: 0 | 1;
  currentTerm: number;
  votedFor: string | null;
  /** Compacted snapshot metadata. `log` only contains entries with index > snapshotIndex. */
  snapshotIndex: number;
  snapshotTerm: number;
  snapshotState: Record<string, string>;
  log: LogEntry[];
  commitIndex: number;
  lastApplied: number;
  stateMachine: Record<string, string>;
  /** Leader-only replication trackers. */
  nextIndex: Record<string, number>;
  matchIndex: Record<string, number>;
  /** Candidate-only received votes. */
  votesReceived: string[];
  /** Time remaining before starting election (ms). */
  electionTimerMs: number;
  electionTimeoutMs: number;
  /** Time remaining before leader sends next heartbeat (ms). */
  heartbeatTimerMs: number;
}

export type RpcKind =
  | 'RequestVote'
  | 'RequestVoteReply'
  | 'AppendEntries'
  | 'AppendEntriesReply'
  | 'InstallSnapshot';

export interface RequestVoteArgs {
  term: number;
  candidateId: string;
  lastLogIndex: number;
  lastLogTerm: number;
}

export interface RequestVoteReply {
  term: number;
  voteGranted: boolean;
}

export interface AppendEntriesArgs {
  term: number;
  leaderId: string;
  prevLogIndex: number;
  prevLogTerm: number;
  entries: LogEntry[];
  leaderCommit: number;
  readId?: string;
}

export interface AppendEntriesReply {
  term: number;
  success: boolean;
  matchIndex: number;
  readId?: string;
}

export interface InstallSnapshotArgs {
  term: number;
  leaderId: string;
  lastIncludedIndex: number;
  lastIncludedTerm: number;
  data: Record<string, string>;
}

export interface RpcMessage {
  id: string;
  kind: RpcKind;
  from: string;
  to: string;
  term: number;
  progress: number; // 0..1
  durationMs: number;
  dropped?: boolean;
  isHeartbeat?: boolean;
  payload:
    | RequestVoteArgs
    | RequestVoteReply
    | AppendEntriesArgs
    | AppendEntriesReply
    | InstallSnapshotArgs;
}

export interface PendingRead {
  id: string;
  leaderId: string;
  term: number;
  key: string;
  readIndex: number;
  acks: string[];
  remainingMs: number;
}

export interface ReadResult {
  id: string;
  key: string;
  ok: boolean;
  value?: string;
  message: string;
  timeMs: number;
}

export interface EventLogEntry {
  id: number;
  timeMs: number;
  category: 'election' | 'write' | 'commit' | 'chaos' | 'snapshot' | 'read';
  message: string;
}

export interface InvariantReport {
  electionSafety: boolean;
  logMatching: boolean;
  stateMachineSafety: boolean;
  details: string[];
}

export interface ClusterState {
  clusterSize: ClusterSize;
  nodes: RaftNode[];
  messages: RpcMessage[];
  events: EventLogEntry[];
  timeMs: number;
  partitioned: boolean;
  /** Canonical sorted keys "N1|N3" for individually severed asymmetric links. */
  severedLinks: string[];
  /** Probability 0..0.4 that a newly queued RPC is dropped in transit. */
  packetDropPct: number;
  /** One-way RPC travel duration (ms). */
  rpcLatencyMs: number;
  /** Append a NOOP entry when a new leader is elected (etcd/TiKV pattern). */
  autoNoOp: boolean;
  pendingReads: PendingRead[];
  lastRead: ReadResult | null;
  /** Term -> nodeIds that achieved leader status (Election Safety check). */
  leadersByTerm: Record<number, string[]>;
  nextMsgId: number;
  nextEventId: number;
  nextReadId: number;
  rngState: number;
  invariants: InvariantReport;
  totalWritesCommitted: number;
  totalElections: number;
  totalSnapshots: number;
  totalPacketsDropped: number;
}

export type ScenarioId = 'normal' | 'leader-crash' | 'split-brain' | 'split-vote';
