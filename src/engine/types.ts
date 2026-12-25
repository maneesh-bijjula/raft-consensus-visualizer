export type NodeRole = 'follower' | 'candidate' | 'leader';

export interface LogEntry {
  index: number; // 1-based Raft log index
  term: number;
  command: string; // e.g. "SET x=42"
}

export interface RaftNode {
  id: string; // 'N1'..'N5'
  role: NodeRole;
  alive: boolean;
  /** 0 or 1 when a network partition is active. */
  group: 0 | 1;
  currentTerm: number;
  votedFor: string | null;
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
  | 'AppendEntriesReply';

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
}

export interface AppendEntriesReply {
  term: number;
  success: boolean;
  matchIndex: number;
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
  payload: RequestVoteArgs | RequestVoteReply | AppendEntriesArgs | AppendEntriesReply;
}

export interface EventLogEntry {
  id: number;
  timeMs: number;
  category: 'election' | 'write' | 'commit' | 'chaos' | 'rpc';
  message: string;
}

export interface InvariantReport {
  electionSafety: boolean;
  logMatching: boolean;
  stateMachineSafety: boolean;
  details: string[];
}

export interface ClusterState {
  nodes: RaftNode[];
  messages: RpcMessage[];
  events: EventLogEntry[];
  timeMs: number;
  partitioned: boolean;
  /** Term -> nodeId that achieved leader status (for Election Safety check). */
  leadersByTerm: Record<number, string[]>;
  nextMsgId: number;
  nextEventId: number;
  rngState: number;
  invariants: InvariantReport;
  totalWritesCommitted: number;
  totalElections: number;
}

export type ScenarioId = 'normal' | 'leader-crash' | 'split-brain';
