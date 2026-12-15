import type { PermissionPolicy } from '../ports.ts';
import type { PermissionDecision, ToolContext, ToolDefinition } from '../domain.ts';

export type WriteMode = 'ask' | 'allow' | 'deny';

/**
 * Default local policy: reads auto-allowed, writes need approval.
 * This is deterministic server code — the model cannot influence it
 * beyond proposing a tool call. Write mode is configurable server-side.
 */
export class DefaultPermissionPolicy implements PermissionPolicy {
  private readonly writeMode: WriteMode;

  constructor(writeMode: WriteMode = 'ask') {
    this.writeMode = writeMode;
  }

  async evaluate(
    _ctx: ToolContext,
    tool: ToolDefinition,
    _args: unknown,
  ): Promise<PermissionDecision> {
    if (tool.risk === 'read') return 'allow';
    return this.writeMode === 'allow'
      ? 'allow'
      : this.writeMode === 'deny'
        ? 'deny'
        : 'ask';
  }
}
