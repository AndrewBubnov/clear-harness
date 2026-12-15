import type {
  AgentRunRecord,
  ApprovalStatus,
  LlmToolCall,
  ModelMessage,
  TokenUsage,
} from '../domain.ts';
import type {
  ApprovalGate,
  Clock,
  IdGenerator,
  LlmPort,
  LlmPortFactory,
  PermissionPolicy,
  RunStore,
  ToolPort,
} from '../ports.ts';

export interface AgentRuntimeDeps {
  llmFactory: LlmPortFactory;
  tools: ToolPort[];
  policy: PermissionPolicy;
  approvals: ApprovalGate;
  runs: RunStore;
  clock: Clock;
  ids: IdGenerator;
  maxSteps?: number;
  approvalTimeoutMs?: number;
}

export interface AgentRuntimeInput {
  run: AgentRunRecord;
  workspaceRoot: string;
  signal: AbortSignal;
  /**
   * Persist-then-broadcast sink provided by AgentRunService.
   * Event payloads must stay free of secrets (tool args are shown to the
   * authenticated owner in the UI; credentials never pass through here).
   */
  emit: (type: string, data: unknown) => Promise<void>;
}

const SYSTEM_PROMPT = `You are a coding agent working inside a single workspace folder on the user's machine.
Use the provided tools to read and change files. Prefer reading before editing.
Tool results are returned to you as tool messages; if a tool call fails, adapt and retry with corrected arguments.
When the task is done, reply with a plain final message and no tool calls.`;

function systemPromptFor(run: AgentRunRecord, workspaceRoot: string): string {
  return (
    SYSTEM_PROMPT +
    `\nYour workspace root (working directory) is: ${workspaceRoot} (id: ${run.workspaceId}).` +
    '\nAll tool paths are relative to this root: list_dir with path "." lists the root itself.' +
    '\nDo not look for the workspace folder inside itself.'
  );
}

const PREVIEW_LIMIT = 2000;

const emptyUsage = (): TokenUsage => ({ promptTokens: 0, completionTokens: 0 });

/**
 * The agent loop. The model only *proposes* tool calls; this class owns
 * policy checks, approvals, execution, step/time budgets, and emitting
 * the event stream the UI renders. Errors from tools are fed back to the
 * model as tool results instead of failing the run.
 */
export class AgentRuntime {
  private readonly llmFactory: LlmPortFactory;
  private readonly tools: ToolPort[];
  private readonly policy: PermissionPolicy;
  private readonly approvals: ApprovalGate;
  private readonly runs: RunStore;
  private readonly clock: Clock;
  private readonly ids: IdGenerator;
  private readonly maxSteps: number;
  private readonly approvalTimeoutMs: number;

  constructor(deps: AgentRuntimeDeps) {
    this.llmFactory = deps.llmFactory;
    this.tools = deps.tools;
    this.policy = deps.policy;
    this.approvals = deps.approvals;
    this.runs = deps.runs;
    this.clock = deps.clock;
    this.ids = deps.ids;
    this.maxSteps = deps.maxSteps ?? 25;
    this.approvalTimeoutMs = deps.approvalTimeoutMs ?? 10 * 60 * 1000;
  }

  async run(input: AgentRuntimeInput): Promise<void> {
    const { run, workspaceRoot, signal, emit } = input;
    const now = () => this.clock.now().toISOString();
    const toolDefinitions = this.tools.map((t) => t.definition);
    const usage = emptyUsage();

    await this.runs.updateRun(run.id, { status: 'running' }, now());
    await emit('run.started', {
      runId: run.id,
      provider: run.provider,
      model: run.model,
      workspaceId: run.workspaceId,
    });

    const messages: ModelMessage[] = [
      { role: 'system', content: systemPromptFor(run, workspaceRoot) },
      { role: 'user', content: run.prompt },
    ];

    const finishCancelled = async () => {
      await this.runs.updateRun(
        run.id,
        { status: 'cancelled', usage, finishedAt: now() },
        now(),
      );
      await emit('run.cancelled', { runId: run.id, usage });
    };

    const finishFailed = async (message: string) => {
      const safe = message.slice(0, 300);
      await this.runs.updateRun(
        run.id,
        { status: 'failed', error: safe, usage, finishedAt: now() },
        now(),
      );
      await emit('run.failed', { runId: run.id, error: safe, usage });
    };

    try {
      const llm: LlmPort = this.llmFactory(run.provider, run.ownerId);
      for (let step = 1; step <= this.maxSteps; step += 1) {
        if (signal.aborted) {
          await finishCancelled();
          return;
        }

        let text = '';
        let toolCalls: LlmToolCall[] = [];
        for await (const ev of llm.streamTurn({
          model: run.model,
          messages,
          tools: toolDefinitions,
          signal,
        })) {
          if (ev.type === 'text_delta') {
            text += ev.delta;
            await emit('assistant.text_delta', { runId: run.id, delta: ev.delta });
          } else if (ev.type === 'reasoning_delta') {
            // Display-only: reasoning is for the human watching the stream,
            // it is not fed back into the model's conversation history.
            await emit('assistant.reasoning_delta', { runId: run.id, delta: ev.delta });
          } else {
            toolCalls = ev.toolCalls;
            if (ev.usage) {
              usage.promptTokens += ev.usage.promptTokens;
              usage.completionTokens += ev.usage.completionTokens;
            }
          }
        }

        if (signal.aborted) {
          await finishCancelled();
          return;
        }

        messages.push({ role: 'assistant', content: text, toolCalls });

        if (toolCalls.length === 0) {
          await this.runs.updateRun(
            run.id,
            { status: 'completed', usage, finishedAt: now() },
            now(),
          );
          await emit('run.completed', { runId: run.id, usage });
          return;
        }

        for (const call of toolCalls) {
          const content = await this.executeToolCall(run, call, workspaceRoot, signal, emit);
          if (signal.aborted) {
            await finishCancelled();
            return;
          }
          messages.push({ role: 'tool', toolCallId: call.id, content });
        }
      }

      await finishFailed(`Exceeded max steps (${this.maxSteps})`);
    } catch (err) {
      if (signal.aborted) {
        await finishCancelled();
      } else {
        await finishFailed(err instanceof Error ? err.message : 'Run failed');
      }
    }
  }

  private async executeToolCall(
    run: AgentRunRecord,
    call: LlmToolCall,
    workspaceRoot: string,
    signal: AbortSignal,
    emit: AgentRuntimeInput['emit'],
  ): Promise<string> {
    const now = () => this.clock.now().toISOString();
    await emit('tool.proposed', {
      runId: run.id,
      toolCallId: call.id,
      toolName: call.name,
      args: call.arguments,
    });

    const tool = this.tools.find((t) => t.definition.name === call.name);
    if (!tool) {
      const content = `Error: unknown tool '${call.name}'`;
      await emit('tool.completed', {
        runId: run.id,
        toolCallId: call.id,
        toolName: call.name,
        ok: false,
        resultPreview: content.slice(0, PREVIEW_LIMIT),
      });
      return content;
    }

    const ctx = { runId: run.id, workspaceRoot, signal };
    const decision = await this.policy.evaluate(ctx, tool.definition, call.arguments);

    if (decision === 'deny') {
      const content = `Denied by policy: tool '${call.name}' is not allowed in this workspace.`;
      await emit('tool.denied', {
        runId: run.id,
        toolCallId: call.id,
        toolName: call.name,
        reason: 'policy',
      });
      return content;
    }

    if (decision === 'ask') {
      const approvalId = this.ids.newId();
      const summary = summarizeArgs(call.name, call.arguments);
      await this.runs.createApproval({
        id: approvalId,
        runId: run.id,
        toolCallId: call.id,
        toolName: call.name,
        summary,
        status: 'pending',
        createdAt: now(),
        decidedAt: null,
      });
      await this.runs.updateRun(run.id, { status: 'waiting_approval' }, now());
      await emit('approval.requested', {
        runId: run.id,
        approvalId,
        toolCallId: call.id,
        toolName: call.name,
        summary,
        args: call.arguments,
      });

      const outcome = await this.approvals.waitForDecision(approvalId, {
        signal,
        timeoutMs: this.approvalTimeoutMs,
      });
      const status: ApprovalStatus =
        outcome === 'approved' ? 'approved' : outcome === 'denied' ? 'denied' : 'expired';
      // The HTTP decision endpoint may have already recorded this; idempotent in store.
      await this.runs.decideApproval(approvalId, status, now());
      await this.runs.updateRun(run.id, { status: 'running' }, now());
      await emit('approval.decided', {
        runId: run.id,
        approvalId,
        toolCallId: call.id,
        decision: outcome,
      });

      if (outcome !== 'approved') {
        return `Denied by user: tool '${call.name}' (${summary}) was ${outcome}.`;
      }
    }

    await emit('tool.started', {
      runId: run.id,
      toolCallId: call.id,
      toolName: call.name,
    });
    try {
      const result = await tool.execute(call.arguments, ctx);
      await emit('tool.completed', {
        runId: run.id,
        toolCallId: call.id,
        toolName: call.name,
        ok: true,
        resultPreview: result.content.slice(0, PREVIEW_LIMIT),
      });
      return result.content;
    } catch (err) {
      const content = `Error: ${err instanceof Error ? err.message : 'tool execution failed'}`;
      await emit('tool.completed', {
        runId: run.id,
        toolCallId: call.id,
        toolName: call.name,
        ok: false,
        resultPreview: content.slice(0, PREVIEW_LIMIT),
      });
      return content;
    }
  }
}

function summarizeArgs(toolName: string, args: unknown): string {
  if (args && typeof args === 'object' && 'path' in args) {
    const path = (args as { path?: unknown }).path;
    if (typeof path === 'string' && path) return `${toolName} ${path}`;
  }
  return toolName;
}
