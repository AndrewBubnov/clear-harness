import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { AGENT_DEFAULT_MODELS, AGENT_PROVIDERS } from '@/lib/agent/api';
import { useAgentSession } from '@/lib/agent/useAgentSession';
import { AgentKeysSection } from './agent/AgentKeysSection';
import { AgentLoginForm } from './agent/AgentLoginForm';
import { AgentRunSection } from './agent/AgentRunSection';

/**
 * Thin composition over the agent hooks/sections:
 * session → (login | keys + run view). No fetch logic, no run state here.
 */
export function AgentPanel() {
  const { principal, csrfToken, checking, login, logout, getCsrfToken } =
    useAgentSession();
  // One provider+model context for the whole panel (borrowed from the old
  // playground): switching provider resets the model to that provider's default.
  const [provider, setProvider] = useState<string>('openai-compat');
  const [model, setModel] = useState<string>(AGENT_DEFAULT_MODELS['openai-compat']);
  const onProviderChange = (next: string) => {
    setProvider(next);
    setModel(AGENT_DEFAULT_MODELS[next] ?? '');
  };

  if (checking)
    return (
      <p className="text-sm text-muted-foreground">Checking agent session…</p>
    );

  if (!principal) return <AgentLoginForm onLogin={login} />;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">
          Agent{' '}
          <span className="text-sm font-normal text-muted-foreground">
            (as {principal.username})
          </span>
        </h2>
        <Button variant="ghost" onClick={() => void logout()}>
          Sign out
        </Button>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex w-44 flex-col gap-1">
          <Label htmlFor="agent-provider">Provider</Label>
          <select
            id="agent-provider"
            className="h-8 rounded-lg border border-input bg-background px-2 text-sm"
            value={provider}
            onChange={(e) => onProviderChange(e.target.value)}
          >
            {AGENT_PROVIDERS.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
        </div>
        <div className="flex min-w-52 flex-1 flex-col gap-1">
          <Label htmlFor="agent-model">Model</Label>
          <Input
            id="agent-model"
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder="provider default"
          />
        </div>
      </div>
      <AgentKeysSection csrfToken={csrfToken} provider={provider} />
      <AgentRunSection getCsrfToken={getCsrfToken} provider={provider} model={model} />
    </div>
  );
}
