import type {
  AppendEntriesArgs,
  AppendEntriesReply,
  ClusterState,
  EventLogEntry,
  InvariantReport,
  LogEntry,
  RaftNode,
  RequestVoteArgs,
  RequestVoteReply,
  RpcMessage,
  ScenarioId,
} from './types';

export const NODE_IDS = ['N1', 'N2', 'N3', 'N4', 'N5'] as const;
export const HEARTBEAT_INTERVAL_MS = 650;
export const RPC_DURATION_MS = 520;
export const ELECTION_MIN_MS = 1800;
export const ELECTION_MAX_MS = 3800;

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
  if (state.events.length > 40) state.events.length = 40;
}

function getNode(state: ClusterState, id: string): RaftNode | undefined {
  return state.nodes.find((n) => n.id === id);
}

function lastLogInfo(node: RaftNode): { index: number; term: number } {
  const last = node.log[node.log.length - 1];
  return last ? { index: last.index, term: last.term } : { index: 0, term: 0 };
}

function logTermAt(node: RaftNode, index: number): number {
  if (index <= 0) return 0;
  const entry = node.log[index - 1];
  return entry ? entry.term : 0;
}

function canCommunicate(state: ClusterState, a: RaftNode, b: RaftNode): boolean {
  if (!a.alive || !b.alive) return false;
  if (state.partitioned && a.group !== b.group) return false;
  return true;
}

function applyCommand(sm: Record<string, string>, command: string): void {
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
  while (node.lastApplied < node.commitIndex && node.lastApplied < node.log.length) {
    const entry = node.log[node.lastApplied];
    if (entry) applyCommand(node.stateMachine, entry.command);
    node.lastApplied++;
  }
}

function stepDown(state: ClusterState, node: RaftNode, newTerm: number): void {
  const wasLeader = node.role === 'leader';
  const termAdvanced = newTerm > node.currentTerm;
  if (termAdvanced) {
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
    `${node.id} elected Leader for term ${node.currentTerm} (${node.votesReceived.length}/5 votes)`,
  );
  broadcastAppendEntries(state, node, true);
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
  const dropped = !canCommunicate(state, from, to);
  state.messages.push({
    id: `m-${state.nextMsgId++}`,
    kind,
    from: from.id,
    to: to.id,
    term,
    progress: 0,
    durationMs: RPC_DURATION_MS,
    dropped,
    isHeartbeat,
    payload,
  });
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

function broadcastAppendEntries(state: ClusterState, leader: RaftNode, allowEmpty = false): void {
  for (const peer of state.nodes) {
    if (peer.id === leader.id) continue;
    const nextIdx = leader.nextIndex[peer.id] ?? 1;
    const prevLogIndex = Math.max(0, nextIdx - 1);
    const prevLogTerm = logTermAt(leader, prevLogIndex);
    const entries = leader.log.slice(prevLogIndex);
    if (!allowEmpty && entries.length === 0) continue;

    const args: AppendEntriesArgs = {
      term: leader.currentTerm,
      leaderId: leader.id,
      prevLogIndex,
      prevLogTerm,
      entries: entries.map((e) => ({ ...e })),
      leaderCommit: leader.commitIndex,
    };
    queueRpc(
      state,
      'AppendEntries',
      leader,
      peer,
      leader.currentTerm,
      args,
      entries.length === 0,
    );
  }
  leader.heartbeatTimerMs = HEARTBEAT_INTERVAL_MS;
}

function handleMessage(state: ClusterState, msg: RpcMessage): void {
  const target = getNode(state, msg.to);
  const source = getNode(state, msg.from);
  if (!target || !source || !target.alive) return;
  if (state.partitioned && source.group !== target.group) return;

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
    const majority = Math.floor(state.nodes.length / 2) + 1;
    if (target.votesReceived.length >= majority) {
      becomeLeader(state, target);
    }
    return;
  }

  if (msg.kind === 'AppendEntries') {
    const args = msg.payload as AppendEntriesArgs;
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

    // Log consistency check at prevLogIndex/prevLogTerm.
    if (args.prevLogIndex > 0) {
      const prevEntry = target.log[args.prevLogIndex - 1];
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

    // Merge incoming entries, truncating any conflicting uncommitted suffix.
    for (let i = 0; i < args.entries.length; i++) {
      const entry = args.entries[i];
      const existing = target.log[entry.index - 1];
      if (existing && existing.term !== entry.term) {
        target.log.splice(entry.index - 1);
      }
      if (!target.log[entry.index - 1]) {
        target.log[entry.index - 1] = { ...entry };
      }
    }

    if (args.leaderCommit > target.commitIndex) {
      target.commitIndex = Math.min(args.leaderCommit, target.log.length);
      applyCommitted(target);
    }

    const reply: AppendEntriesReply = {
      term: target.currentTerm,
      success: true,
      matchIndex: args.prevLogIndex + args.entries.length,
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

    if (!reply.success) {
      const curNext = target.nextIndex[msg.from] ?? 1;
      target.nextIndex[msg.from] = Math.max(1, curNext - 1);
      return;
    }

    target.matchIndex[msg.from] = Math.max(target.matchIndex[msg.from] ?? 0, reply.matchIndex);
    target.nextIndex[msg.from] = reply.matchIndex + 1;

    // Advance commitIndex only for entries from the leader's current term (Raft §5.4.2).
    const majority = Math.floor(state.nodes.length / 2) + 1;
    const prevCommit = target.commitIndex;
    for (let idx = target.log.length; idx > target.commitIndex; idx--) {
      if (target.log[idx - 1]?.term !== target.currentTerm) continue;
      let count = 1; // leader itself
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
      const latest = target.log[target.commitIndex - 1];
      pushEvent(
        state,
        'commit',
        `Committed #${target.commitIndex} (${latest.command}) on majority (${majority}/5)`,
      );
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

  // 2. Log Matching: matching (index, term) implies identical command AND identical prefix.
  let logMatching = true;
  for (let i = 0; i < state.nodes.length && logMatching; i++) {
    for (let j = i + 1; j < state.nodes.length && logMatching; j++) {
      const a = state.nodes[i].log;
      const b = state.nodes[j].log;
      const minLen = Math.min(a.length, b.length);
      for (let k = 0; k < minLen; k++) {
        if (a[k].term !== b[k].term) continue;
        if (a[k].command !== b[k].command) {
          logMatching = false;
          details.push(`Log command mismatch at index ${k + 1} term ${a[k].term}`);
          break;
        }
        // Raft Log Matching Property: all preceding entries must also match.
        for (let p = 0; p < k; p++) {
          if (a[p].term !== b[p].term || a[p].command !== b[p].command) {
            logMatching = false;
            details.push(
              `Log prefix divergence before matching index ${k + 1} term ${a[k].term} (diff at index ${p + 1})`,
            );
            break;
          }
        }
        if (!logMatching) break;
      }
    }
  }

  // 3. State Machine Safety: no two nodes commit different entries at the same index.
  let stateMachineSafety = true;
  const committedByIdx = new Map<number, LogEntry>();
  for (const node of state.nodes) {
    for (let idx = 1; idx <= node.commitIndex; idx++) {
      const entry = node.log[idx - 1];
      if (!entry) continue;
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
      log: n.log.map((e) => ({ ...e })),
      stateMachine: { ...n.stateMachine },
      nextIndex: { ...n.nextIndex },
      matchIndex: { ...n.matchIndex },
      votesReceived: [...n.votesReceived],
    })),
    messages: state.messages.map((m) => ({ ...m })),
    events: state.events.map((e) => ({ ...e })),
    leadersByTerm: Object.fromEntries(
      Object.entries(state.leadersByTerm).map(([k, v]) => [k, [...v]]),
    ),
    invariants: { ...state.invariants, details: [...state.invariants.details] },
  };
}

export function createInitialCluster(
  scenario: ScenarioId = 'normal',
  seed = 1337,
): ClusterState {
  const state: ClusterState = {
    nodes: [],
    messages: [],
    events: [],
    timeMs: 0,
    partitioned: false,
    leadersByTerm: {},
    nextMsgId: 1,
    nextEventId: 1,
    rngState: seed >>> 0,
    invariants: {
      electionSafety: true,
      logMatching: true,
      stateMachineSafety: true,
      details: [],
    },
    totalWritesCommitted: 0,
    totalElections: 0,
  };

  for (let i = 0; i < NODE_IDS.length; i++) {
    const id = NODE_IDS[i];
    const timeout = randomElectionTimeout(state);
    state.nodes.push({
      id,
      role: 'follower',
      alive: true,
      group: i < 2 ? 0 : 1, // [N1, N2] | [N3, N4, N5]
      currentTerm: 1,
      votedFor: 'N1',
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

  pushEvent(state, 'election', 'Cluster initialized — N1 is Leader for term 1 (2 committed entries)');

  if (scenario === 'leader-crash') {
    n1.alive = false;
    pushEvent(
      state,
      'chaos',
      'N1 crashed! Watch followers time out and elect a new leader.',
    );
    // Shorten one follower's timer slightly so election kicks off quickly for demo.
    state.nodes[2].electionTimerMs = 700;
  } else if (scenario === 'split-brain') {
    state.partitioned = true;
    pushEvent(
      state,
      'chaos',
      'Network partition active: [N1, N2] minority | [N3, N4, N5] majority',
    );
    // Queue a fresh uncommitted write on the isolated old leader to showcase divergence!
    n1.log.push({ index: 3, term: 1, command: 'SET stale=99' });
    pushEvent(
      state,
      'write',
      'Client sent SET stale=99 to isolated minority leader N1 (cannot reach majority)',
    );
    state.nodes[2].electionTimerMs = 650;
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

  // 2. Advance node election/heartbeat timers.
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
  pushEvent(state, 'write', `Client appended #${nextIndex} (${command}) to ${leader.id} (term ${leader.currentTerm})`);
  broadcastAppendEntries(state, leader, false);
  state.invariants = verifyInvariants(state);
  return { state, ok: true, message: `Appended #${nextIndex} to ${leader.id}` };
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

export function setNetworkPartition(prev: ClusterState, enabled: boolean): ClusterState {
  const state = cloneState(prev);
  if (state.partitioned === enabled) return state;
  state.partitioned = enabled;

  if (enabled) {
    pushEvent(
      state,
      'chaos',
      'Network partitioned: [N1, N2] minority | [N3, N4, N5] majority',
    );
  } else {
    pushEvent(state, 'chaos', 'Network partition healed — cluster gossip resumed');
    // Prompt alive leaders to send immediate heartbeats so stale leaders step down quickly.
    for (const n of state.nodes) {
      if (n.alive && n.role === 'leader') {
        n.heartbeatTimerMs = 0;
      }
    }
  }
  state.invariants = verifyInvariants(state);
  return state;
}
