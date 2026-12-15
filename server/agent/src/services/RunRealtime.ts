import type { AgentEventRecord } from '../domain.ts';
import type { ApprovalDecision, ApprovalGate, RunEventBus } from '../ports.ts';

// In-process realtime primitives. Approval state itself is persisted via
// RunStore; these waiters/buses only wake up the running loop and fan
// events out to SSE subscribers (single-process local server).

interface ApprovalWaiter {
  resolve: (decision: ApprovalDecision) => void;
}

export class InMemoryApprovalGate implements ApprovalGate {
  private readonly waiters = new Map<string, ApprovalWaiter>();

  waitForDecision(
    approvalId: string,
    opts: { signal: AbortSignal; timeoutMs: number },
  ): Promise<ApprovalDecision> {
    return new Promise<ApprovalDecision>((resolve) => {
      let settled = false;
      const finish = (decision: ApprovalDecision) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        opts.signal.removeEventListener('abort', onAbort);
        this.waiters.delete(approvalId);
        resolve(decision);
      };
      const onAbort = () => finish('denied');
      const timer = setTimeout(() => finish('expired'), opts.timeoutMs);
      // Do not keep the process alive just for a pending approval.
      (timer as { unref?: () => void }).unref?.();

      if (opts.signal.aborted) {
        finish('denied');
        return;
      }
      opts.signal.addEventListener('abort', onAbort, { once: true });
      this.waiters.set(approvalId, { resolve: finish });
    });
  }

  resolve(approvalId: string, decision: ApprovalDecision): boolean {
    const waiter = this.waiters.get(approvalId);
    if (!waiter) return false;
    waiter.resolve(decision);
    return true;
  }
}

export class InMemoryRunEventBus implements RunEventBus {
  private readonly listeners = new Map<string, Set<(event: AgentEventRecord) => void>>();

  publish(event: AgentEventRecord): void {
    const set = this.listeners.get(event.runId);
    if (!set) return;
    for (const listener of [...set]) {
      try {
        listener(event);
      } catch {
        /* a broken subscriber must not break the run */
      }
    }
  }

  subscribe(
    runId: string,
    listener: (event: AgentEventRecord) => void,
  ): () => void {
    let set = this.listeners.get(runId);
    if (!set) {
      set = new Set();
      this.listeners.set(runId, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.listeners.delete(runId);
    };
  }
}
