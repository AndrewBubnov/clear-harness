import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import type { PendingApprovalView, ToolCallView } from '@/lib/agent/types';
import { useAgentRun } from '@/lib/agent/useAgentRun';
import { useWorkspaces } from '@/lib/agent/useWorkspaces';

export function AgentRunSection({
  getCsrfToken,
  provider,
  model,
}: {
  getCsrfToken: () => string | null;
  provider: string;
  model: string;
}) {
  const { workspaces, workspaceId, setWorkspaceId, error: wsError } = useWorkspaces();
  const { state, active, start, decide, cancel } = useAgentRun(getCsrfToken);

  const [prompt, setPrompt] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);

  const onRun = async () => {
    setActionError(null);
    if (!prompt.trim() || !workspaceId) return;
    try {
      await start({
        prompt: prompt.trim(),
        provider,
        model: model.trim() || undefined,
        workspaceId,
      });
      setPrompt(''); // sent prompts live in history now, not in the input
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <>
      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex flex-col gap-1">
            <Label htmlFor="agent-workspace">Workspace</Label>
            <select
              id="agent-workspace"
              className="h-8 rounded-lg border border-input bg-background px-2 text-sm"
              value={workspaceId}
              onChange={(e) => setWorkspaceId(e.target.value)}
            >
              {workspaces.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex flex-col gap-1">
          <Label htmlFor="agent-prompt">Prompt</Label>
          <textarea
            id="agent-prompt"
            className="min-h-20 rounded-xl border border-input bg-background px-3 py-2 text-sm"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="e.g. Read src/lib/ai/types.ts and explain AiModel"
          />
        </div>

        <div className="flex gap-2">
          <Button onClick={() => void onRun()} disabled={active || !prompt.trim() || !workspaceId}>
            {active ? 'Running…' : 'Run agent'}
          </Button>
          {active && (
            <Button variant="outline" onClick={() => void cancel()}>
              Stop
            </Button>
          )}
          <span className="self-center text-xs text-muted-foreground">
            run status: {state.status}
          </span>
        </div>
      </section>

      {wsError && <p className="text-sm text-destructive">{wsError}</p>}
      {actionError && <p className="text-sm text-destructive">{actionError}</p>}
      {state.error && <p className="text-sm text-destructive">{state.error}</p>}

      {state.pendingApproval && (
        <ApprovalBanner
          approval={state.pendingApproval}
          onDecide={(d) => void decide(d)}
        />
      )}

      {state.reasoning && (
        <details className="rounded-xl bg-muted/60 p-3" open>
          <summary className="cursor-pointer text-sm font-medium">Размышления</summary>
          <pre className="mt-2 max-h-64 overflow-auto text-xs whitespace-pre-wrap text-muted-foreground">
            {state.reasoning}
          </pre>
        </details>
      )}

      {state.messages.length > 0 && (
        <section className="flex flex-col gap-2">
          {state.messages.map((m) => (
            <div
              key={m.id}
              className={
                m.role === 'user'
                  ? 'max-w-[80%] self-end rounded-xl bg-primary px-3 py-2 text-sm whitespace-pre-wrap text-primary-foreground'
                  : 'max-w-[80%] self-start rounded-xl bg-muted px-3 py-2 text-sm whitespace-pre-wrap'
              }
            >
              {m.content}
            </div>
          ))}
        </section>
      )}

      <ToolCallList toolCalls={state.toolCalls} />
    </>
  );
}

function ApprovalBanner({
  approval,
  onDecide,
}: {
  approval: PendingApprovalView;
  onDecide: (decision: 'approved' | 'denied') => void;
}) {
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-amber-500/50 bg-amber-500/10 p-3">
      <p className="text-sm font-medium">Approval needed: {approval.summary}</p>
      <pre className="max-h-40 overflow-auto rounded bg-muted p-2 text-xs">
        {JSON.stringify(approval.args, null, 2)?.slice(0, 2000)}
      </pre>
      <div className="flex gap-2">
        <Button size="sm" onClick={() => onDecide('approved')}>
          Approve
        </Button>
        <Button size="sm" variant="outline" onClick={() => onDecide('denied')}>
          Deny
        </Button>
      </div>
    </div>
  );
}

function ToolCallList({ toolCalls }: { toolCalls: ToolCallView[] }) {
  if (toolCalls.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">Tool calls</h3>
      <ul className="flex flex-col gap-1 text-sm">
        {toolCalls.map((t) => (
          <li key={`${t.runId}:${t.toolCallId}`} className="rounded-lg bg-muted px-3 py-2">
            <span className="font-mono">{t.toolName}</span>{' '}
            <span className="text-muted-foreground">· {t.status}</span>
            {t.resultPreview && (
              <pre className="mt-1 max-h-32 overflow-auto text-xs whitespace-pre-wrap">
                {t.resultPreview}
              </pre>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
