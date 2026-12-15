import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useProviderKeys } from '@/lib/agent/useProviderKeys';

export function AgentKeysSection({
  csrfToken,
  provider,
}: {
  csrfToken: string | null;
  provider: string;
}) {
  const { keys, draft, setDraft, error, add, revoke } = useProviderKeys(csrfToken, provider);

  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">Stored provider keys (server-side, encrypted)</h3>
      {keys.length === 0 ? (
        <p className="text-sm text-muted-foreground">No keys stored yet.</p>
      ) : (
        <ul className="flex flex-col gap-1 text-sm">
          {keys.map((k) => (
            <li key={k.id} className="flex items-center gap-3">
              <span>
                {k.provider} <span className="text-muted-foreground">••••{k.hint}</span>
              </span>
              <Button variant="ghost" size="xs" onClick={() => void revoke(k.id)}>
                Revoke
              </Button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex min-w-64 flex-1 flex-col gap-1">
          <Label htmlFor="agent-api-key">
            API key for {provider} (sent once, stored on server)
          </Label>
          <Input
            id="agent-api-key"
            type="password"
            autoComplete="off"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="sk-…"
          />
        </div>
        <Button onClick={() => void add()} disabled={!draft.trim()}>
          Store key
        </Button>
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
    </section>
  );
}
