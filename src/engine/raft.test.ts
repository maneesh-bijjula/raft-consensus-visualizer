import { describe, expect, it } from 'vitest';
import {
  compactLeaderLog,
  createInitialCluster,
  linkKey,
  setNetworkPartition,
  stepCluster,
  submitClientWrite,
  submitLinearizableRead,
  toggleLink,
  toggleNodeAlive,
  verifyInvariants,
} from './raft';

function runForMs(initial: ReturnType<typeof createInitialCluster>, totalMs: number, stepMs = 50) {
  let state = initial;
  for (let t = 0; t < totalMs; t += stepMs) {
    state = stepCluster(state, stepMs);
    expect(state.invariants.electionSafety, state.invariants.details.join('; ')).toBe(true);
    expect(state.invariants.logMatching, state.invariants.details.join('; ')).toBe(true);
    expect(state.invariants.stateMachineSafety, state.invariants.details.join('; ')).toBe(true);
  }
  return state;
}

describe('Raft consensus engine v2', () => {
  it('replicates and commits client writes across 3, 5, and 7-node clusters', () => {
    for (const size of [3, 5, 7] as const) {
      let state = createInitialCluster('normal', 42 + size, size);
      const res = submitClientWrite(state, 'SET x=42');
      expect(res.ok).toBe(true);
      state = runForMs(res.state, 3000);

      for (const node of state.nodes) {
        expect(node.commitIndex).toBe(3);
        expect(node.stateMachine.x).toBe('42');
      }
    }
  });

  it('rejects client writes sent to a follower node', () => {
    const state = createInitialCluster('normal', 42);
    const res = submitClientWrite(state, 'SET bad=1', 'N3');
    expect(res.ok).toBe(false);
    expect(res.message).toContain('follower');
  });

  it('elects a new leader when the current leader crashes', () => {
    let state = createInitialCluster('normal', 101);
    state = toggleNodeAlive(state, 'N1');
    state = runForMs(state, 9000);

    const aliveLeaders = state.nodes.filter((n) => n.alive && n.role === 'leader');
    expect(aliveLeaders.length).toBe(1);
    expect(aliveLeaders[0].id).not.toBe('N1');
    expect(aliveLeaders[0].currentTerm).toBeGreaterThan(1);
  });

  it('preserves safety during split-brain partition and heals divergent minority logs', () => {
    let state = createInitialCluster('split-brain', 777, 5, { autoNoOp: true });
    state = runForMs(state, 6000);

    const majorityLeader = state.nodes.find(
      (n) => n.alive && n.group === 1 && n.role === 'leader',
    );
    expect(majorityLeader).toBeDefined();

    // Minority N1 cannot commit 'SET stale=99'.
    expect(state.nodes.find((n) => n.id === 'N1')!.commitIndex).toBe(2);

    const w = submitClientWrite(state, 'SET winner=7', majorityLeader!.id);
    expect(w.ok).toBe(true);
    state = runForMs(w.state, 2500);

    // Heal partition — leader's Term 2 NOOP + write immediately converge N1!
    state = setNetworkPartition(state, false);
    state = runForMs(state, 3500);

    const n1After = state.nodes.find((n) => n.id === 'N1')!;
    expect(n1After.role).toBe('follower');
    expect(n1After.stateMachine.winner).toBe('7');
    expect(n1After.stateMachine.stale).toBeUndefined();
    expect(verifyInvariants(state).stateMachineSafety).toBe(true);
  });

  it('compacts leader log and catches up lagging restarted follower via InstallSnapshot', () => {
    let state = createInitialCluster('normal', 11, 5, { autoNoOp: false });
    // Take N5 offline before writing & compacting.
    state = toggleNodeAlive(state, 'N5');
    state = submitClientWrite(state, 'SET k=100').state;
    state = runForMs(state, 2200);
    state = submitClientWrite(state, 'SET m=200').state;
    state = runForMs(state, 2200);

    const comp = compactLeaderLog(state, 'N1');
    expect(comp.ok).toBe(true);
    state = comp.state;
    expect(state.nodes.find((n) => n.id === 'N1')!.snapshotIndex).toBe(4);
    expect(state.nodes.find((n) => n.id === 'N1')!.log.length).toBe(0);

    // Restart N5 — leader sends InstallSnapshot (SNAP) to bring it current.
    state = toggleNodeAlive(state, 'N5');
    state = runForMs(state, 4000);

    const n5 = state.nodes.find((n) => n.id === 'N5')!;
    expect(n5.snapshotIndex).toBe(4);
    expect(n5.stateMachine.k).toBe('100');
    expect(n5.stateMachine.m).toBe('200');
  });

  it('confirms linearizable ReadIndex reads on majority leader and blocks stale minority reads', () => {
    let state = createInitialCluster('normal', 22);
    const okRead = submitLinearizableRead(state, 'a', 'N1');
    expect(okRead.ok).toBe(true);
    state = runForMs(okRead.state, 2000);
    expect(state.lastRead?.ok).toBe(true);
    expect(state.lastRead?.value).toBe('1');

    // Isolate N1 in minority and attempt linearizable read -> must time out & block!
    state = setNetworkPartition(state, true);
    const badRead = submitLinearizableRead(state, 'a', 'N1');
    expect(badRead.ok).toBe(true);
    state = runForMs(badRead.state, 3000);
    expect(state.lastRead?.ok).toBe(false);
    expect(state.lastRead?.message).toContain('STALE READ BLOCKED');
  });

  it('supports asymmetric per-link severing and preserves invariants under packet loss', () => {
    let state = createInitialCluster('normal', 55, 5, { packetDropPct: 0.15 });
    state = toggleLink(state, 'N1', 'N3');
    expect(state.severedLinks).toContain(linkKey('N1', 'N3'));
    state = runForMs(state, 3000);
    state = toggleLink(state, 'N1', 'N3');
    expect(state.severedLinks.length).toBe(0);
    expect(state.totalPacketsDropped).toBeGreaterThanOrEqual(0);
    expect(verifyInvariants(state).stateMachineSafety).toBe(true);
  });

  it('preserves votedFor when a candidate steps down due to AppendEntries in the same term', () => {
    const state = createInitialCluster('normal', 123);
    const n2 = state.nodes.find((n) => n.id === 'N2')!;
    const n3 = state.nodes.find((n) => n.id === 'N3')!;
    n2.role = 'candidate';
    n2.currentTerm = 2;
    n2.votedFor = 'N2';
    n2.votesReceived = ['N2'];
    n3.role = 'leader';
    n3.currentTerm = 2;
    n3.votedFor = 'N3';
    state.messages.push({
      id: 'ae-same-term',
      kind: 'AppendEntries',
      from: 'N3',
      to: 'N2',
      term: 2,
      progress: 0.99,
      durationMs: 100,
      isHeartbeat: true,
      payload: {
        term: 2,
        leaderId: 'N3',
        prevLogIndex: 2,
        prevLogTerm: 1,
        entries: [],
        leaderCommit: 2,
      },
    });

    const next = stepCluster(state, 50);
    const n2After = next.nodes.find((n) => n.id === 'N2')!;
    expect(n2After.role).toBe('follower');
    expect(n2After.currentTerm).toBe(2);
    expect(n2After.votedFor).toBe('N2');
  });

  it('detects full log prefix divergence in verifyInvariants for matching index/term pairs', () => {
    const state = createInitialCluster('normal', 5);
    const n1 = state.nodes[0];
    const n2 = state.nodes[1];
    n1.log = [
      { index: 1, term: 1, command: 'SET a=1' },
      { index: 2, term: 1, command: 'SET b=2' },
      { index: 3, term: 3, command: 'SET c=3' },
    ];
    n2.log = [
      { index: 1, term: 1, command: 'SET a=1' },
      { index: 2, term: 2, command: 'SET b=999' },
      { index: 3, term: 3, command: 'SET c=3' },
    ];

    const report = verifyInvariants(state);
    expect(report.logMatching).toBe(false);
    expect(report.details.some((d) => d.includes('prefix divergence'))).toBe(true);
  });

  it('replays preserved committed log suffix after installing a snapshot', () => {
    const state = createInitialCluster('normal', 33);
    const n1 = state.nodes[0];
    const n2 = state.nodes[1];
    n2.log = [
      { index: 1, term: 1, command: 'SET a=1' },
      { index: 2, term: 1, command: 'SET b=2' },
      { index: 3, term: 1, command: 'SET c=3' },
      { index: 4, term: 1, command: 'SET d=4' },
    ];
    n2.commitIndex = 4;
    n2.lastApplied = 4;
    n2.stateMachine = { a: '1', b: '2', c: '3', d: '4' };

    state.messages.push({
      id: 'snap-suffix',
      kind: 'InstallSnapshot',
      from: n1.id,
      to: n2.id,
      term: 1,
      progress: 0.99,
      durationMs: 100,
      payload: {
        term: 1,
        leaderId: n1.id,
        lastIncludedIndex: 2,
        lastIncludedTerm: 1,
        data: { a: '1', b: '2' },
      },
    });

    const next = stepCluster(state, 50);
    const n2After = next.nodes.find((n) => n.id === 'N2')!;
    expect(n2After.snapshotIndex).toBe(2);
    expect(n2After.lastApplied).toBe(4);
    expect(n2After.stateMachine.c).toBe('3');
    expect(n2After.stateMachine.d).toBe('4');
  });

  it('detects snapshot boundary term mismatches in verifyInvariants', () => {
    const state = createInitialCluster('normal', 44);
    state.nodes[0].snapshotIndex = 2;
    state.nodes[0].snapshotTerm = 1;
    state.nodes[0].log = [{ index: 3, term: 3, command: 'SET x=1' }];
    state.nodes[1].snapshotIndex = 2;
    state.nodes[1].snapshotTerm = 2;
    state.nodes[1].log = [{ index: 3, term: 3, command: 'SET x=1' }];

    const report = verifyInvariants(state);
    expect(report.logMatching).toBe(false);
    expect(report.stateMachineSafety).toBe(false);
  });
});
