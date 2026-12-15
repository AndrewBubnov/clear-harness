import type {
  AgentApprovalRecord,
  AgentEventRecord,
  AgentRunRecord,
  ProviderKind,
  WorkspaceInfo,
} from '../domain.ts';
import { AppError, NotFoundError, ValidationError } from '../errors.ts';
import type {
  ApprovalGate,
  Clock,
  IdGenerator,
  RunEventBus,
  RunStore,
  ToolPort,
  WorkspaceRegistry,
} from '../ports.ts';
import { AgentRuntime } from './AgentRuntime.ts';

const MAX_PROMPT_LENGTH = 8000;
const MAX_EVENTS_LIMIT = 500;

export interface CreateRunInput {
  prompt: string;
  provider: ProviderKind;
  model?: string;
  workspaceId: string;
}

export interface AgentRunServiceDeps {
  runs: RunStore;
  bus: RunEventBus;
  approvals: ApprovalGate;
  workspaces: WorkspaceRegistry;
  runtime: AgentRuntime;
  clock: Clock;
  ids: IdGenerator;
}

export interface RunSnapshot {
  run: AgentRunRecord;
  pendingApprovals: AgentApprovalRecord[];
}

/**
 * Application service between HTTP/SSE adapters and the runtime.
 * Owns run lifecycle: creation, cancellation, approval decisions,
 * event persistence + fan-out, and owner-scoped reads.
 */
export class AgentRunService {
  private readonly runs: RunStore;
  private readonly bus: RunEventBus;
  private readonly approvals: ApprovalGate;
  private readonly workspaces: WorkspaceRegistry;
  private readonly runtime: AgentRuntime;
  private readonly clock: Clock;
  private readonly ids: IdGenerator;
  private readonly controllers = new Map<string, AbortController>();

  constructor(deps: AgentRunServiceDeps) {
    this.runs = deps.runs;
    this.bus = deps.bus;
    this.approvals = deps.approvals;
    this.workspaces = deps.workspaces;
    this.runtime = deps.runtime;
    this.clock = deps.clock;
    this.ids = deps.ids;
  }

  listWorkspaces(ownerId: string): WorkspaceInfo[] {
    void ownerId; // single-owner locally; kept in the signature for owner-scoping later
    return this.workspaces
      .list()
      .map(({ id, name }) => ({ id, name, root: '' }));
  }

  async createRun(
    ownerId: string,
    input: CreateRunInput,
  ): Promise<AgentRunRecord> {
    const prompt = input.prompt.trim();
    if (!prompt) throw new ValidationError('prompt must not be empty');
    if (prompt.length > MAX_PROMPT_LENGTH) {
      throw new ValidationError(
        `prompt is too long (max ${MAX_PROMPT_LENGTH} chars)`,
      );
    }
    const workspace = this.workspaces.resolve(input.workspaceId);
    if (!workspace) throw new NotFoundError('workspace not found');

    const now = this.clock.now().toISOString();
    const record: AgentRunRecord = {
      id: this.ids.newId(),
      ownerId,
      provider: input.provider,
      model: input.model?.trim() || defaultModel(input.provider),
      workspaceId: workspace.id,
      prompt,
      status: 'running',
      error: null,
      usage: { promptTokens: 0, completionTokens: 0 },
      createdAt: now,
      updatedAt: now,
      finishedAt: null,
    };
    await this.runs.createRun(record);

    const controller = new AbortController();
    this.controllers.set(record.id, controller);

    const emit = async (type: string, data: unknown) => {
      const event = await this.runs.appendEvent(
        record.id,
        type,
        data,
        this.clock.now().toISOString(),
      );
      this.bus.publish(event);
    };

    // Fire and forget: the runtime drives itself to completion/cancellation.
    void this.runtime
      .run({
        run: record,
        workspaceRoot: workspace.root,
        signal: controller.signal,
        emit,
      })
      .catch((err: unknown) => {
        console.error('[agent] runtime crashed:', err);
      })
      .finally(() => {
        this.controllers.delete(record.id);
      });

    return record;
  }

  async getRun(ownerId: string, runId: string): Promise<AgentRunRecord> {
    return this.requireOwnedRun(ownerId, runId);
  }

  async getSnapshot(ownerId: string, runId: string): Promise<RunSnapshot> {
    const run = await this.requireOwnedRun(ownerId, runId);
    const pendingApprovals = await this.runs.listPendingApprovals(runId);
    return { run, pendingApprovals };
  }

  async listEventsAfter(
    ownerId: string,
    runId: string,
    afterSeq: number,
  ): Promise<AgentEventRecord[]> {
    await this.requireOwnedRun(ownerId, runId);
    const safeAfter =
      Number.isFinite(afterSeq) && afterSeq > 0 ? Math.floor(afterSeq) : 0;
    return this.runs.listEventsAfter(runId, safeAfter, MAX_EVENTS_LIMIT);
  }

  subscribe(
    runId: string,
    listener: (event: AgentEventRecord) => void,
  ): () => void {
    return this.bus.subscribe(runId, listener);
  }

  async resolveApproval(
    ownerId: string,
    runId: string,
    approvalId: string,
    decision: 'approved' | 'denied',
  ): Promise<void> {
    await this.requireOwnedRun(ownerId, runId);
    const approval = await this.runs.getApproval(approvalId);
    if (
      !approval ||
      approval.runId !== runId ||
      approval.status !== 'pending'
    ) {
      throw new NotFoundError('pending approval not found');
    }
    await this.runs.decideApproval(
      approvalId,
      decision,
      this.clock.now().toISOString(),
    );
    const woke = this.approvals.resolve(approvalId, decision);
    if (!woke) {
      // No live waiter (e.g. server restarted): the persisted decision stands;
      // a restarted run cannot resume from approvals, so this is a no-op.
    }
  }

  async cancelRun(ownerId: string, runId: string): Promise<void> {
    await this.requireOwnedRun(ownerId, runId);
    this.controllers.get(runId)?.abort();
  }

  private async requireOwnedRun(
    ownerId: string,
    runId: string,
  ): Promise<AgentRunRecord> {
    const run = await this.runs.getRun(runId);
    if (!run || run.ownerId !== ownerId)
      throw new NotFoundError('run not found');
    return run;
  }
}

export function defaultModel(provider: ProviderKind): string {
  switch (provider) {
    case 'gemini':
      return 'gemini-2.0-flash';
    case 'anthropic':
      return 'claude-sonnet-4-5';
    case 'glm':
      return 'glm-4.6';
    case 'openrouter':
      return 'meta/muse-ember-1.1:free';
    case 'nvidia':
      return 'z-ai/glm-5.3-flash';
    case 'openai-compat':
    default:
      return 'meta/muse-ember-1.1:free';
  }
}

export function unsupportedProviderError(provider: ProviderKind): AppError {
  return new ValidationError(
    `provider '${provider}' is not supported by the agent runtime yet`,
  );
}
