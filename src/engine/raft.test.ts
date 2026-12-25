import { describe, expect, it } from 'vitest';
import {
  createInitialCluster,
  setNetworkPartition,
  stepCluster,
  submitClientWrite,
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

describe('Raft consensus engine', () => {
  it('replicates and commits client writes across a healthy 5-node cluster', () => {
    let state = createInitialCluster('normal', 42);
    const res = submitClientWrite(state, 'SET x=42');
    expect(res.ok).toBe(true);
    state = runForMs(res.state, 2500);

    for (const node of state.nodes) {
      expect(node.commitIndex).toBe(3);
      expect(node.stateMachine.x).toBe('42');
    }
    expect(state.totalWritesCommitted).toBe(3);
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
    let state = createInitialCluster('split-brain', 777);
    // Let majority [N3, N4, N5] elect a new leader while N1 is isolated on minority [N1, N2].
    state = runForMs(state, 5500);

    const majorityLeader = state.nodes.find(
      (n) => n.alive && n.group === 1 && n.role === 'leader',
    );
    expect(majorityLeader).toBeDefined();

    // Minority N1 cannot commit 'SET stale=99' (index 3, term 1).
    const n1Before = state.nodes.find((n) => n.id === 'N1')!;
    expect(n1Before.commitIndex).toBe(2);

    // Commit a new write on the majority leader.
    const w = submitClientWrite(state, 'SET winner=7', majorityLeader!.id);
    expect(w.ok).toBe(true);
    state = runForMs(w.state, 2500);

    expect(majorityLeader!.id).toBeDefined();
    expect(state.nodes.find((n) => n.id === majorityLeader!.id)!.stateMachine.winner).toBe('7');

    // Heal partition and let cluster converge.
    state = setNetworkPartition(state, false);
    state = runForMs(state, 3500);

    const n1After = state.nodes.find((n) => n.id === 'N1')!;
    expect(n1After.role).toBe('follower');
    expect(n1After.stateMachine.winner).toBe('7');
    expect(n1After.stateMachine.stale).toBeUndefined();
    expect(verifyInvariants(state).stateMachineSafety).toBe(true);
  });

  it('maintains Election Safety, Log Matching, and State Machine Safety under randomized chaos', () => {
    for (const seed of [1, 7, 42, 99]) {
      let state = createInitialCluster('normal', seed);
      state = runForMs(state, 1000);
      state = setNetworkPartition(state, true);
      state = submitClientWrite(state, `SET s=${seed}`, 'N1').state;
      state = runForMs(state, 4000);
      const majLeader = state.nodes.find((n) => n.alive && n.group === 1 && n.role === 'leader');
      if (majLeader) {
        state = submitClientWrite(state, `SET m=${seed}`, majLeader.id).state;
      }
      state = runForMs(state, 2000);
      state = setNetworkPartition(state, false);
      state = runForMs(state, 3000);
      expect(state.invariants.electionSafety).toBe(true);
      expect(state.invariants.logMatching).toBe(true);
      expect(state.invariants.stateMachineSafety).toBe(true);
    }
  });
});
