import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

export function AgentLoginForm({
  onLogin,
}: {
  onLogin: (username: string, password: string) => Promise<void>;
}) {
  const [username, setUsername] = useState('owner');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setError(null);
    try {
      await onLogin(username, password);
      setPassword('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-lg font-semibold">Agent (local server)</h2>
      <p className="text-sm text-muted-foreground">
        Sign in to the local agent server (<code>npm run agent</code>). API keys are
        stored encrypted on the server — the browser never keeps them.
      </p>
      <div className="flex max-w-md flex-col gap-3">
        <div className="flex flex-col gap-1">
          <Label htmlFor="agent-username">Username</Label>
          <Input id="agent-username" value={username} onChange={(e) => setUsername(e.target.value)} />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="agent-password">Password</Label>
          <Input
            id="agent-password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) void submit();
            }}
          />
        </div>
        <Button onClick={() => void submit()} disabled={!username || !password}>
          Sign in
        </Button>
        {error && <p className="text-sm text-destructive">{error}</p>}
      </div>
    </div>
  );
}
