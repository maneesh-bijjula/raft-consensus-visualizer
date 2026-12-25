import type {
  AppendEntriesArgs,
  AppendEntriesReply,
  ClusterSize,
  ClusterState,
  EventLogEntry,
  InstallSnapshotArgs,
  InvariantReport,
  LogEntry,
  RaftNode,
  RequestVoteArgs,
  RequestVoteReply,
  RpcMessage,
  ScenarioId,
} from './types';

export const HEARTBEAT_INTERVAL_MS = 650;
export const DEFAULT_RPC_LATENCY_MS = 520;
export const ELECTION_MIN_MS = 1800;
export const ELECTION_MAX_MS = 3800;

export function linkKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

export function majorityCount(clusterSize: number): number {
  return Math.floor(clusterSize / 2) + 1;
}

/** Deterministic Mulberry32 PRNG stored in state for reproducible simulations. */
function nextRand(state: ClusterState): number {
  let t = (state.rngState += 0x6d2b79f5);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function randomElectionTimeout(state: ClusterState): number {
  return Math.round(ELECTION_MIN_MS + nextRand(state) * (ELECTION_MAX_MS - ELECTION_MIN_MS));
}

function pushEvent(
  state: ClusterState,
  category: EventLogEntry['category'],
  message: string,
): void {
  state.events.unshift({
    id: state.nextEventId++,
    timeMs: Math.round(state.timeMs),
    category,
    message,
  });
  if (state.events.length > 50) state.events.length = 50;
}

function getNode(state: ClusterState, id: string): RaftNode | undefined {
  return state.nodes.find((n) => n.id === id);
}

export function getLogEntry(node: RaftNode, index: number): LogEntry | undefined {
  if (index <= node.snapshotIndex) return undefined;
  return node.log[index - node.snapshotIndex - 1];
}

export function lastLogInfo(node: RaftNode): { index: number; term: number } {
  const last = node.log[node.log.length - 1];
  return last
    ? { index: last.index, term: last.term }
    : { index: node.snapshotIndex, term: node.snapshotTerm };
}

function logTermAt(node: RaftNode, index: number): number {
  if (index <= 0) return 0;
  if (index === node.snapshotIndex) return node.snapshotTerm;
  return getLogEntry(node, index)?.term ?? 0;
}

export function canCommunicate(state: ClusterState, a: RaftNode, b: RaftNode): boolean {
  if (!a.alive || !b.alive) return false;
  if (state.partitioned && a.group !== b.group) return false;
  if (state.severedLinks.includes(linkKey(a.id, b.id))) return false;
  return true;
}

function applyCommand(sm: Record<string, string>, command: string): void {
  if (command === 'NOOP') return;
  const m = command.match(/^\s*SET\s+([A-Za-z0-9_]+)\s*=\s*(.+?)\s*$/i);
  if (m) {
    sm[m[1]] = m[2];
    return;
  }
  const del = command.match(/^\s*DEL\s+([A-Za-z0-9_]+)\s*$/i);
  if (del) {
    delete sm[del[1]];
  }
}

function applyCommitted(node: RaftNode): void {
  const maxIndex = lastLogInfo(node).index;
  while (node.lastApplied < node.commitIndex && node.lastApplied < maxIndex) {
    const nextIdx = node.lastApplied + 1;
    const entry = getLogEntry(node, nextIdx);
    if (entry) applyCommand(node.stateMachine, entry.command);
    node.lastApplied = nextIdx;
  }
}

function stepDown(state: ClusterState, node: RaftNode, newTerm: number): void {
  const wasLeader = node.role === 'leader';
  if (newTerm > node.currentTerm) {
    node.currentTerm = newTerm;
    node.votedFor = null;
  }
  node.role = 'follower';
  node.votesReceived = [];
  node.electionTimeoutMs = randomElectionTimeout(state);
  node.electionTimerMs = node.electionTimeoutMs;
  if (wasLeader) {
    pushEvent(state, 'election', `${node.id} stepped down to Follower (term ${node.currentTerm})`);
  }
}

function queueRpc(
  state: ClusterState,
  kind: RpcMessage['kind'],
  from: RaftNode,
  to: RaftNode,
  term: number,
  payload: RpcMessage['payload'],
  isHeartbeat = false,
): void {
  const linkBlocked = !canCommunicate(state, from, to);
  const randomDrop = !linkBlocked && state.packetDropPct > 0 && nextRand(state) < state.packetDropPct;
  const dropped = linkBlocked || randomDrop;
  if (dropped) state.totalPacketsDropped += 1;

  state.messages.push({
    id: `m-${state.nextMsgId++}`,
    kind,
    from: from.id,
    to: to.id,
    term,
    progress: 0,
    durationMs: Math.max(200, state.rpcLatencyMs),
    dropped,
    isHeartbeat,
    payload,
  });
}

function becomeLeader(state: ClusterState, node: RaftNode): void {
  node.role = 'leader';
  node.heartbeatTimerMs = 0;
  const nextIdx = lastLogInfo(node).index + 1;
  node.nextIndex = {};
  node.matchIndex = {};
  for (const peer of state.nodes) {
    if (peer.id === node.id) continue;
    node.nextIndex[peer.id] = nextIdx;
    node.matchIndex[peer.id] = 0;
  }
  const existing = state.leadersByTerm[node.currentTerm] ?? [];
  if (!existing.includes(node.id)) {
    state.leadersByTerm[node.currentTerm] = [...existing, node.id];
  }
  pushEvent(
    state,
    'election',
    `${node.id} elected Leader for term ${node.currentTerm} (${node.votesReceived.length}/${state.nodes.length} votes)`,
  );

  // Raft §5.4.2 / etcd pattern: append a leader NOOP entry so prior-term committed entries
  // and divergent uncommitted entries on healing followers reconcile immediately.
  if (state.autoNoOp) {
    const noopIndex = lastLogInfo(node).index + 1;
    node.log.push({ index: noopIndex, term: node.currentTerm, command: 'NOOP' });
  }
  broadcastAppendEntries(state, node, true);
}

function startElection(state: ClusterState, node: RaftNode): void {
  node.currentTerm += 1;
  node.role = 'candidate';
  node.votedFor = node.id;
  node.votesReceived = [node.id];
  node.electionTimeoutMs = randomElectionTimeout(state);
  node.electionTimerMs = node.electionTimeoutMs;
  state.totalElections += 1;

  const last = lastLogInfo(node);
  pushEvent(state, 'election', `${node.id} started election for term ${node.currentTerm}`);

  for (const peer of state.nodes) {
    if (peer.id === node.id) continue;
    const args: RequestVoteArgs = {
      term: node.currentTerm,
      candidateId: node.id,
      lastLogIndex: last.index,
      lastLogTerm: last.term,
    };
    queueRpc(state, 'RequestVote', node, peer, node.currentTerm, args);
  }
}

function broadcastAppendEntries(
  state: ClusterState,
  leader: RaftNode,
  allowEmpty = false,
  readId?: string,
): void {
  for (const peer of state.nodes) {
    if (peer.id === leader.id) continue;
    const nextIdx = leader.nextIndex[peer.id] ?? 1;

    // If follower lags behind the leader's compacted snapshot, send InstallSnapshot!
    if (nextIdx <= leader.snapshotIndex && !readId) {
      const snapArgs: InstallSnapshotArgs = {
        term: leader.currentTerm,
        leaderId: leader.id,
        lastIncludedIndex: leader.snapshotIndex,
        lastIncludedTerm: leader.snapshotTerm,
        data: { ...leader.snapshotState },
      };
      queueRpc(state, 'InstallSnapshot', leader, peer, leader.currentTerm, snapArgs);
      continue;
    }

    const prevLogIndex = Math.max(leader.snapshotIndex, nextIdx - 1);
    const prevLogTerm = logTermAt(leader, prevLogIndex);
    const startOffset = Math.max(0, prevLogIndex - leader.snapshotIndex);
    const entries = readId ? [] : leader.log.slice(startOffset);
    if (!allowEmpty && !readId && entries.length === 0) continue;

    const args: AppendEntriesArgs = {
      term: leader.currentTerm,
      leaderId: leader.id,
      prevLogIndex,
      prevLogTerm,
      entries: entries.map((e) => ({ ...e })),
      leaderCommit: leader.commitIndex,
      ...(readId ? { readId } : {}),
    };
    queueRpc(
      state,
      'AppendEntries',
      leader,
      peer,
      leader.currentTerm,
      args,
      entries.length === 0 && !readId,
    );
  }
  leader.heartbeatTimerMs = HEARTBEAT_INTERVAL_MS;
}

function handleMessage(state: ClusterState, msg: RpcMessage): void {
  const target = getNode(state, msg.to);
  const source = getNode(state, msg.from);
  if (!target || !source || !canCommunicate(state, source, target)) return;

  if (msg.kind === 'RequestVote') {
    const args = msg.payload as RequestVoteArgs;
    if (args.term > target.currentTerm) {
      stepDown(state, target, args.term);
    }
    const myLast = lastLogInfo(target);
    const upToDate =
      args.lastLogTerm > myLast.term ||
      (args.lastLogTerm === myLast.term && args.lastLogIndex >= myLast.index);
    const canVote =
      args.term === target.currentTerm &&
      (target.votedFor === null || target.votedFor === args.candidateId) &&
      upToDate;

    if (canVote) {
      target.votedFor = args.candidateId;
      target.electionTimerMs = target.electionTimeoutMs;
    }
    const reply: RequestVoteReply = {
      term: target.currentTerm,
      voteGranted: canVote,
    };
    queueRpc(state, 'RequestVoteReply', target, source, target.currentTerm, reply);
    return;
  }

  if (msg.kind === 'RequestVoteReply') {
    const reply = msg.payload as RequestVoteReply;
    if (reply.term > target.currentTerm) {
      stepDown(state, target, reply.term);
      return;
    }
    if (
      target.role !== 'candidate' ||
      reply.term !== target.currentTerm ||
      !reply.voteGranted
    ) {
      return;
    }
    if (!target.votesReceived.includes(msg.from)) {
      target.votesReceived.push(msg.from);
    }
    if (target.votesReceived.length >= majorityCount(state.nodes.length)) {
      becomeLeader(state, target);
    }
    return;
  }

  if (msg.kind === 'InstallSnapshot') {
    const args = msg.payload as InstallSnapshotArgs;
    if (args.term < target.currentTerm) {
      const reply: AppendEntriesReply = {
        term: target.currentTerm,
        success: false,
        matchIndex: 0,
      };
      queueRpc(state, 'AppendEntriesReply', target, source, target.currentTerm, reply);
      return;
    }
    if (args.term > target.currentTerm || target.role !== 'follower') {
      stepDown(state, target, args.term);
    }
    target.electionTimerMs = target.electionTimeoutMs;

    if (args.lastIncludedIndex > target.snapshotIndex) {
      const matchingExisting = getLogEntry(target, args.lastIncludedIndex);
      if (matchingExisting && matchingExisting.term === args.lastIncludedTerm) {
        target.log = target.log.filter((e) => e.index > args.lastIncludedIndex);
        target.commitIndex = Math.max(target.commitIndex, args.lastIncludedIndex);
      } else {
        target.log = [];
        target.commitIndex = args.lastIncludedIndex;
      }
      target.snapshotIndex = args.lastIncludedIndex;
      target.snapshotTerm = args.lastIncludedTerm;
      target.snapshotState = { ...args.data };
      target.stateMachine = { ...args.data };
      // Reset lastApplied to the snapshot boundary so any preserved committed suffix is replayed.
      target.lastApplied = args.lastIncludedIndex;
      applyCommitted(target);
      pushEvent(
        state,
        'snapshot',
        `${target.id} installed snapshot up to #${args.lastIncludedIndex} (T${args.lastIncludedTerm})`,
      );
    }

    const reply: AppendEntriesReply = {
      term: target.currentTerm,
      success: true,
      matchIndex: Math.max(target.snapshotIndex, args.lastIncludedIndex),
    };
    queueRpc(state, 'AppendEntriesReply', target, source, target.currentTerm, reply);
    return;
  }

  if (msg.kind === 'AppendEntries') {
    const args = msg.payload as AppendEntriesArgs;
    if (args.term < target.currentTerm) {
      const reply: AppendEntriesReply = {
        term: target.currentTerm,
        success: false,
        matchIndex: 0,
        readId: args.readId,
      };
      queueRpc(state, 'AppendEntriesReply', target, source, target.currentTerm, reply);
      return;
    }
    if (args.term > target.currentTerm || target.role !== 'follower') {
      stepDown(state, target, args.term);
    }
    target.electionTimerMs = target.electionTimeoutMs;

    // For a ReadIndex heartbeat confirmation, immediately confirm leadership without altering logs.
    if (args.readId) {
      const reply: AppendEntriesReply = {
        term: target.currentTerm,
        success: true,
        matchIndex: lastLogInfo(target).index,
        readId: args.readId,
      };
      queueRpc(state, 'AppendEntriesReply', target, source, target.currentTerm, reply, true);
      return;
    }

    // Log consistency check at prevLogIndex/prevLogTerm.
    if (args.prevLogIndex > 0) {
      if (args.prevLogIndex < target.snapshotIndex) {
        // Already covered by follower's snapshot; acknowledge safely.
        const reply: AppendEntriesReply = {
          term: target.currentTerm,
          success: true,
          matchIndex: target.snapshotIndex,
        };
        queueRpc(state, 'AppendEntriesReply', target, source, target.currentTerm, reply, true);
        return;
      }
      if (args.prevLogIndex === target.snapshotIndex) {
        if (target.snapshotTerm !== args.prevLogTerm) {
          const reply: AppendEntriesReply = {
            term: target.currentTerm,
            success: false,
            matchIndex: 0,
          };
          queueRpc(state, 'AppendEntriesReply', target, source, target.currentTerm, reply);
          return;
        }
      } else {
        const prevEntry = getLogEntry(target, args.prevLogIndex);
        if (!prevEntry || prevEntry.term !== args.prevLogTerm) {
          const reply: AppendEntriesReply = {
            term: target.currentTerm,
            success: false,
            matchIndex: 0,
          };
          queueRpc(state, 'AppendEntriesReply', target, source, target.currentTerm, reply);
          return;
        }
      }
    }

    // Merge incoming entries, truncating any conflicting uncommitted suffix.
    for (const entry of args.entries) {
      if (entry.index <= target.snapshotIndex) continue;
      const offset = entry.index - target.snapshotIndex - 1;
      const existing = target.log[offset];
      if (existing && existing.term !== entry.term) {
        target.log.splice(offset);
      }
      if (!target.log[offset]) {
        target.log[offset] = { ...entry };
      }
    }

    if (args.leaderCommit > target.commitIndex) {
      target.commitIndex = Math.min(args.leaderCommit, lastLogInfo(target).index);
      applyCommitted(target);
    }

    const reply: AppendEntriesReply = {
      term: target.currentTerm,
      success: true,
      matchIndex: Math.max(target.snapshotIndex, args.prevLogIndex + args.entries.length),
    };
    queueRpc(
      state,
      'AppendEntriesReply',
      target,
      source,
      target.currentTerm,
      reply,
      args.entries.length === 0,
    );
    return;
  }

  if (msg.kind === 'AppendEntriesReply') {
    const reply = msg.payload as AppendEntriesReply;
    if (reply.term > target.currentTerm) {
      stepDown(state, target, reply.term);
      return;
    }
    if (target.role !== 'leader' || reply.term !== target.currentTerm) return;

    // Resolve pending ReadIndex confirmation.
    if (reply.readId) {
      const pendingIdx = state.pendingReads.findIndex((r) => r.id === reply.readId);
      if (pendingIdx !== -1 && reply.success) {
        const pr = state.pendingReads[pendingIdx];
        if (!pr.acks.includes(msg.from)) pr.acks.push(msg.from);
        if (pr.acks.length >= majorityCount(state.nodes.length)) {
          const val = target.stateMachine[pr.key];
          const text =
            val !== undefined
              ? `READ OK: ${pr.key} = ${val} (quorum ${pr.acks.length}/${state.nodes.length})`
              : `READ OK: ${pr.key} is unset (quorum ${pr.acks.length}/${state.nodes.length})`;
          state.lastRead = {
            id: pr.id,
            key: pr.key,
            ok: true,
            value: val,
            message: text,
            timeMs: state.timeMs,
          };
          pushEvent(state, 'read', text);
          state.pendingReads.splice(pendingIdx, 1);
        }
      }
      return;
    }

    if (!reply.success) {
      const curNext = target.nextIndex[msg.from] ?? 1;
      target.nextIndex[msg.from] = Math.max(1, curNext - 1);
      return;
    }

    target.matchIndex[msg.from] = Math.max(target.matchIndex[msg.from] ?? 0, reply.matchIndex);
    target.nextIndex[msg.from] = reply.matchIndex + 1;

    // Advance commitIndex only for entries from the leader's current term (Raft §5.4.2).
    const majority = majorityCount(state.nodes.length);
    const prevCommit = target.commitIndex;
    const maxIdx = lastLogInfo(target).index;
    for (let idx = maxIdx; idx > target.commitIndex; idx--) {
      if (getLogEntry(target, idx)?.term !== target.currentTerm) continue;
      let count = 1;
      for (const peer of state.nodes) {
        if (peer.id !== target.id && (target.matchIndex[peer.id] ?? 0) >= idx) {
          count++;
        }
      }
      if (count >= majority) {
        target.commitIndex = idx;
        break;
      }
    }
    if (target.commitIndex > prevCommit) {
      const delta = target.commitIndex - prevCommit;
      state.totalWritesCommitted += delta;
      applyCommitted(target);
      const latest = getLogEntry(target, target.commitIndex);
      if (latest) {
        pushEvent(
          state,
          'commit',
          `Committed #${target.commitIndex} (${latest.command}) on majority (${majority}/${state.nodes.length})`,
        );
      }
    }
  }
}

export function verifyInvariants(state: ClusterState): InvariantReport {
  const details: string[] = [];

  // 1. Election Safety: at most one leader per term.
  let electionSafety = true;
  for (const [term, leaders] of Object.entries(state.leadersByTerm)) {
    if (leaders.length > 1) {
      electionSafety = false;
      details.push(`Term ${term} had multiple leaders: ${leaders.join(', ')}`);
    }
  }

  // 2. Log Matching: compare snapshot boundaries AND matching (index, term) full overlapping prefixes.
  let logMatching = true;
  for (let i = 0; i < state.nodes.length && logMatching; i++) {
    for (let j = i + 1; j < state.nodes.length && logMatching; j++) {
      const a = state.nodes[i];
      const b = state.nodes[j];

      // Compare matching snapshot boundaries directly.
      if (
        a.snapshotIndex > 0 &&
        a.snapshotIndex === b.snapshotIndex &&
        a.snapshotTerm !== b.snapshotTerm
      ) {
        logMatching = false;
        details.push(
          `Snapshot term mismatch at index ${a.snapshotIndex}: ${a.id}(T${a.snapshotTerm}) vs ${b.id}(T${b.snapshotTerm})`,
        );
        break;
      }

      const start = Math.max(a.snapshotIndex, b.snapshotIndex) + 1;
      const end = Math.min(lastLogInfo(a).index, lastLogInfo(b).index);
      for (let idx = start; idx <= end; idx++) {
        const ea = getLogEntry(a, idx);
        const eb = getLogEntry(b, idx);
        if (!ea || !eb || ea.term !== eb.term) continue;
        if (ea.command !== eb.command) {
          logMatching = false;
          details.push(`Log command mismatch at index ${idx} term ${ea.term}`);
          break;
        }
        // Check snapshot boundary consistency when one node compacted further than the other.
        const boundary = Math.max(a.snapshotIndex, b.snapshotIndex);
        if (boundary > 0 && a.snapshotIndex !== b.snapshotIndex) {
          const snapTermA = logTermAt(a, boundary);
          const snapTermB = logTermAt(b, boundary);
          if (snapTermA > 0 && snapTermB > 0 && snapTermA !== snapTermB) {
            logMatching = false;
            details.push(
              `Snapshot boundary mismatch at index ${boundary} before matching index ${idx} term ${ea.term}`,
            );
            break;
          }
        }
        for (let p = start; p < idx; p++) {
          const pa = getLogEntry(a, p);
          const pb = getLogEntry(b, p);
          if (!pa || !pb || pa.term !== pb.term || pa.command !== pb.command) {
            logMatching = false;
            details.push(
              `Log prefix divergence before matching index ${idx} term ${ea.term} (diff at index ${p})`,
            );
            break;
          }
        }
        if (!logMatching) break;
      }
    }
  }

  // 3. State Machine Safety: no two nodes commit different entries at the same index (including snapshot boundary).
  let stateMachineSafety = true;
  const committedTermByIdx = new Map<number, number>();
  const committedByIdx = new Map<number, LogEntry>();
  for (const node of state.nodes) {
    if (node.snapshotIndex > 0) {
      const existingTerm = committedTermByIdx.get(node.snapshotIndex);
      if (existingTerm !== undefined && existingTerm !== node.snapshotTerm) {
        stateMachineSafety = false;
        details.push(
          `Divergent committed snapshot term at index ${node.snapshotIndex}`,
        );
      } else {
        committedTermByIdx.set(node.snapshotIndex, node.snapshotTerm);
      }
    }
    for (let idx = node.snapshotIndex + 1; idx <= node.commitIndex; idx++) {
      const entry = getLogEntry(node, idx);
      if (!entry) continue;
      const existingTerm = committedTermByIdx.get(idx);
      if (existingTerm !== undefined && existingTerm !== entry.term) {
        stateMachineSafety = false;
        details.push(`Divergent committed term at index ${idx}`);
      } else {
        committedTermByIdx.set(idx, entry.term);
      }
      const existing = committedByIdx.get(idx);
      if (existing && (existing.term !== entry.term || existing.command !== entry.command)) {
        stateMachineSafety = false;
        details.push(`Divergent committed entry at index ${idx}`);
      } else {
        committedByIdx.set(idx, entry);
      }
    }
  }

  return { electionSafety, logMatching, stateMachineSafety, details };
}

function cloneState(state: ClusterState): ClusterState {
  return {
    ...state,
    nodes: state.nodes.map((n) => ({
      ...n,
      snapshotState: { ...n.snapshotState },
      log: n.log.map((e) => ({ ...e })),
      stateMachine: { ...n.stateMachine },
      nextIndex: { ...n.nextIndex },
      matchIndex: { ...n.matchIndex },
      votesReceived: [...n.votesReceived],
    })),
    messages: state.messages.map((m) => ({ ...m })),
    events: state.events.map((e) => ({ ...e })),
    severedLinks: [...state.severedLinks],
    pendingReads: state.pendingReads.map((r) => ({ ...r, acks: [...r.acks] })),
    lastRead: state.lastRead ? { ...state.lastRead } : null,
    leadersByTerm: Object.fromEntries(
      Object.entries(state.leadersByTerm).map(([k, v]) => [k, [...v]]),
    ),
    invariants: { ...state.invariants, details: [...state.invariants.details] },
  };
}

export function createInitialCluster(
  scenario: ScenarioId = 'normal',
  seed = 1337,
  clusterSize: ClusterSize = 5,
  options?: { autoNoOp?: boolean; packetDropPct?: number; rpcLatencyMs?: number },
): ClusterState {
  const state: ClusterState = {
    clusterSize,
    nodes: [],
    messages: [],
    events: [],
    timeMs: 0,
    partitioned: false,
    severedLinks: [],
    packetDropPct: options?.packetDropPct ?? 0,
    rpcLatencyMs: options?.rpcLatencyMs ?? DEFAULT_RPC_LATENCY_MS,
    autoNoOp: options?.autoNoOp ?? true,
    pendingReads: [],
    lastRead: null,
    leadersByTerm: {},
    nextMsgId: 1,
    nextEventId: 1,
    nextReadId: 1,
    rngState: seed >>> 0,
    invariants: {
      electionSafety: true,
      logMatching: true,
      stateMachineSafety: true,
      details: [],
    },
    totalWritesCommitted: 0,
    totalElections: 0,
    totalSnapshots: 0,
    totalPacketsDropped: 0,
  };

  const minoritySize = Math.floor(clusterSize / 2); // 1 for 3, 2 for 5, 3 for 7
  for (let i = 0; i < clusterSize; i++) {
    const id = `N${i + 1}`;
    const timeout = randomElectionTimeout(state);
    state.nodes.push({
      id,
      role: 'follower',
      alive: true,
      group: i < minoritySize ? 0 : 1,
      currentTerm: 1,
      votedFor: 'N1',
      snapshotIndex: 0,
      snapshotTerm: 0,
      snapshotState: {},
      log: [
        { index: 1, term: 1, command: 'SET a=1' },
        { index: 2, term: 1, command: 'SET b=2' },
      ],
      commitIndex: 2,
      lastApplied: 2,
      stateMachine: { a: '1', b: '2' },
      nextIndex: {},
      matchIndex: {},
      votesReceived: [],
      electionTimeoutMs: timeout,
      electionTimerMs: timeout,
      heartbeatTimerMs: HEARTBEAT_INTERVAL_MS,
    });
  }

  const n1 = state.nodes[0];
  n1.role = 'leader';
  n1.heartbeatTimerMs = 150;
  for (const peer of state.nodes.slice(1)) {
    n1.nextIndex[peer.id] = 3;
    n1.matchIndex[peer.id] = 2;
  }
  state.leadersByTerm[1] = ['N1'];
  state.totalWritesCommitted = 2;

  pushEvent(
    state,
    'election',
    `${clusterSize}-node cluster ready — N1 is Leader for term 1 (2 committed entries)`,
  );

  if (scenario === 'leader-crash') {
    n1.alive = false;
    pushEvent(state, 'chaos', 'N1 crashed! Followers will time out and elect a new leader.');
    state.nodes[Math.min(2, clusterSize - 1)].electionTimerMs = 650;
  } else if (scenario === 'split-brain') {
    state.partitioned = true;
    pushEvent(
      state,
      'chaos',
      `Partition active: minority (${minoritySize}) | majority (${clusterSize - minoritySize})`,
    );
    n1.log.push({ index: 3, term: 1, command: 'SET stale=99' });
    pushEvent(
      state,
      'write',
      'Client appended SET stale=99 to isolated minority leader N1 (cannot commit)',
    );
    state.nodes[minoritySize].electionTimerMs = 650;
  } else if (scenario === 'split-vote') {
    // Crash N1 and force two followers to start elections simultaneously to showcase a tied vote.
    n1.alive = false;
    const cA = state.nodes[1];
    const cB = state.nodes[Math.min(2, clusterSize - 1)];
    if (cA && cB && cA.id !== cB.id) {
      cA.electionTimerMs = 200;
      cB.electionTimerMs = 200;
      pushEvent(
        state,
        'election',
        `N1 crashed — ${cA.id} and ${cB.id} will start elections together (watch for a split vote!)`,
      );
    }
  }

  state.invariants = verifyInvariants(state);
  return state;
}

export function stepCluster(prev: ClusterState, dtMs: number): ClusterState {
  const state = cloneState(prev);
  state.timeMs += dtMs;

  // 1. Advance in-flight RPC packets and deliver any that arrived.
  const arrived: RpcMessage[] = [];
  const stillFlying: RpcMessage[] = [];
  for (const m of state.messages) {
    const nextProgress = m.progress + dtMs / Math.max(100, m.durationMs);
    if (nextProgress >= 1) {
      if (!m.dropped) arrived.push(m);
    } else {
      stillFlying.push({ ...m, progress: nextProgress });
    }
  }
  state.messages = stillFlying;
  for (const m of arrived) handleMessage(state, m);

  // 2. Expire timed-out ReadIndex linearizable read confirmations.
  const activeReads = [];
  for (const pr of state.pendingReads) {
    pr.remainingMs -= dtMs;
    if (pr.remainingMs <= 0) {
      const text = `STALE READ BLOCKED: GET ${pr.key} timed out on ${pr.leaderId} (no majority quorum)`;
      state.lastRead = {
        id: pr.id,
        key: pr.key,
        ok: false,
        message: text,
        timeMs: state.timeMs,
      };
      pushEvent(state, 'read', text);
    } else {
      activeReads.push(pr);
    }
  }
  state.pendingReads = activeReads;

  // 3. Advance node election/heartbeat timers.
  for (const node of state.nodes) {
    if (!node.alive) continue;
    if (node.role === 'leader') {
      node.heartbeatTimerMs -= dtMs;
      if (node.heartbeatTimerMs <= 0) {
        broadcastAppendEntries(state, node, true);
      }
    } else {
      node.electionTimerMs -= dtMs;
      if (node.electionTimerMs <= 0) {
        startElection(state, node);
      }
    }
  }

  state.invariants = verifyInvariants(state);
  return state;
}

export function submitClientWrite(
  prev: ClusterState,
  command: string,
  targetNodeId?: string,
): { state: ClusterState; ok: boolean; message: string } {
  const state = cloneState(prev);
  const leader = targetNodeId
    ? getNode(state, targetNodeId)
    : state.nodes.find((n) => n.alive && n.role === 'leader');

  if (!leader || !leader.alive) {
    const msg = targetNodeId
      ? `Write rejected: ${targetNodeId} is offline.`
      : 'Write rejected: no alive leader available.';
    pushEvent(state, 'write', msg);
    return { state, ok: false, message: msg };
  }
  if (leader.role !== 'leader') {
    const msg = `Write rejected by ${leader.id} (${leader.role}) — redirect to leader.`;
    pushEvent(state, 'write', msg);
    return { state, ok: false, message: msg };
  }

  const nextIndex = lastLogInfo(leader).index + 1;
  leader.log.push({ index: nextIndex, term: leader.currentTerm, command });
  pushEvent(
    state,
    'write',
    `Client appended #${nextIndex} (${command}) to ${leader.id} (term ${leader.currentTerm})`,
  );
  broadcastAppendEntries(state, leader, false);
  state.invariants = verifyInvariants(state);
  return { state, ok: true, message: `Appended #${nextIndex} to ${leader.id}` };
}

export function submitLinearizableRead(
  prev: ClusterState,
  key: string,
  targetNodeId?: string,
): { state: ClusterState; ok: boolean; message: string } {
  const state = cloneState(prev);
  const cleanKey = key.trim().replace(/^GET\s+/i, '');
  if (!cleanKey) {
    return { state, ok: false, message: 'Provide a key name to read.' };
  }
  const target = targetNodeId
    ? getNode(state, targetNodeId)
    : state.nodes.find((n) => n.alive && n.role === 'leader');

  if (!target || !target.alive) {
    const msg = targetNodeId
      ? `Read rejected: ${targetNodeId} is offline.`
      : 'Read rejected: no alive leader available.';
    state.lastRead = { id: `r-${state.nextReadId++}`, key: cleanKey, ok: false, message: msg, timeMs: state.timeMs };
    pushEvent(state, 'read', msg);
    return { state, ok: false, message: msg };
  }
  if (target.role !== 'leader') {
    const msg = `Read rejected by ${target.id} (${target.role}) — linearizable reads require leader.`;
    state.lastRead = { id: `r-${state.nextReadId++}`, key: cleanKey, ok: false, message: msg, timeMs: state.timeMs };
    pushEvent(state, 'read', msg);
    return { state, ok: false, message: msg };
  }

  const readId = `r-${state.nextReadId++}`;
  state.pendingReads.push({
    id: readId,
    leaderId: target.id,
    term: target.currentTerm,
    key: cleanKey,
    readIndex: target.commitIndex,
    acks: [target.id],
    remainingMs: Math.max(2200, state.rpcLatencyMs * 3.5),
  });
  pushEvent(state, 'read', `ReadIndex GET ${cleanKey} sent to ${target.id} — confirming quorum…`);
  broadcastAppendEntries(state, target, true, readId);
  return { state, ok: true, message: `Confirming quorum for GET ${cleanKey} on ${target.id}…` };
}

export function compactLeaderLog(
  prev: ClusterState,
  targetNodeId?: string,
): { state: ClusterState; ok: boolean; message: string } {
  const state = cloneState(prev);
  const node = targetNodeId
    ? getNode(state, targetNodeId)
    : state.nodes.find((n) => n.alive && n.role === 'leader');

  if (!node || !node.alive) {
    return { state, ok: false, message: 'No active leader to compact.' };
  }
  if (node.commitIndex <= node.snapshotIndex) {
    return { state, ok: false, message: `${node.id} has no new committed entries to compact.` };
  }

  applyCommitted(node);
  const snapIdx = node.commitIndex;
  const snapTerm = logTermAt(node, snapIdx);
  node.snapshotIndex = snapIdx;
  node.snapshotTerm = snapTerm;
  node.snapshotState = { ...node.stateMachine };
  node.log = node.log.filter((e) => e.index > snapIdx);
  state.totalSnapshots += 1;

  pushEvent(
    state,
    'snapshot',
    `${node.id} compacted log through #${snapIdx} (T${snapTerm}) into snapshot`,
  );
  state.invariants = verifyInvariants(state);
  return { state, ok: true, message: `Compacted ${node.id} log to snapshot #${snapIdx}` };
}

export function toggleNodeAlive(prev: ClusterState, nodeId: string): ClusterState {
  const state = cloneState(prev);
  const node = getNode(state, nodeId);
  if (!node) return state;

  node.alive = !node.alive;
  if (!node.alive) {
    pushEvent(state, 'chaos', `${node.id} crashed (${node.role}, term ${node.currentTerm})`);
  } else {
    node.role = 'follower';
    node.votesReceived = [];
    node.electionTimeoutMs = randomElectionTimeout(state);
    node.electionTimerMs = node.electionTimeoutMs;
    pushEvent(state, 'chaos', `${node.id} restarted as Follower (term ${node.currentTerm})`);
  }
  state.invariants = verifyInvariants(state);
  return state;
}

export function toggleLink(prev: ClusterState, a: string, b: string): ClusterState {
  const state = cloneState(prev);
  const key = linkKey(a, b);
  if (state.severedLinks.includes(key)) {
    state.severedLinks = state.severedLinks.filter((k) => k !== key);
    pushEvent(state, 'chaos', `Link healed: ${a} ↔ ${b}`);
  } else {
    state.severedLinks.push(key);
    pushEvent(state, 'chaos', `Link severed: ${a} ✕ ${b}`);
  }
  state.invariants = verifyInvariants(state);
  return state;
}

export function setNetworkPartition(prev: ClusterState, enabled: boolean): ClusterState {
  const state = cloneState(prev);
  if (state.partitioned === enabled) return state;
  state.partitioned = enabled;

  const minority = Math.floor(state.clusterSize / 2);
  if (enabled) {
    pushEvent(
      state,
      'chaos',
      `Network partitioned: minority (${minority}) | majority (${state.clusterSize - minority})`,
    );
  } else {
    pushEvent(state, 'chaos', 'Network partition healed — cluster gossip resumed');
    for (const n of state.nodes) {
      if (n.alive && n.role === 'leader') {
        n.heartbeatTimerMs = 0;
      }
    }
  }
  state.invariants = verifyInvariants(state);
  return state;
}
