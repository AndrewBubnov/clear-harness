import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { createAgentApp } from './composition.ts';
import type { WorkspaceInfo } from './domain.ts';

// Local agent server entrypoint.
//   AGENT_MASTER_KEY=<base64 32 bytes>  AGENT_OWNER_PASSWORD=<bootstrap pw>  npm run agent
// Generate a master key: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"

const here = dirname(fileURLToPath(import.meta.url));

// Optional local .env (copied from .env.example, gitignored). Shell env wins:
// loadEnvFile never overrides variables that are already set.
try {
  process.loadEnvFile();
} catch (err) {
  if ((err as { code?: string }).code !== 'ENOENT') throw err;
}

const port = Number(process.env.AGENT_PORT ?? 3002);
const host = process.env.AGENT_HOST ?? '127.0.0.1';
const dbPath =
  process.env.AGENT_DB_PATH ?? join(here, '..', 'data', 'agent.db');
const masterKey = process.env.AGENT_MASTER_KEY;

if (!masterKey) {
  console.error(
    '[agent] AGENT_MASTER_KEY is required (32 bytes, base64 or hex).\n' +
      'Generate: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'base64\'))"\n' +
      'Keep it in your local .env / secret store — never commit it.',
  );
  process.exit(1);
}
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error('[agent] AGENT_PORT must be an integer in 0..65535');
  process.exit(1);
}

function parseWorkspaces(raw: string | undefined): WorkspaceInfo[] | undefined {
  if (!raw) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    console.error('[agent] AGENT_WORKSPACES must be valid JSON');
    process.exit(1);
  }
  if (!Array.isArray(parsed)) {
    console.error('[agent] AGENT_WORKSPACES must be a JSON array');
    process.exit(1);
  }
  return parsed.map((entry, i) => {
    const e = entry as { id?: unknown; name?: unknown; root?: unknown };
    if (typeof e.id !== 'string' || typeof e.root !== 'string') {
      console.error(`[agent] AGENT_WORKSPACES[${i}] needs string id and root`);
      process.exit(1);
    }
    return {
      id: e.id,
      name: typeof e.name === 'string' ? e.name : e.id,
      root: resolve(e.root),
    };
  });
}

function parseWriteMode(raw: string | undefined) {
  if (raw === 'allow' || raw === 'deny') return raw;
  return 'ask' as const;
}

const app = createAgentApp({
  dbPath,
  masterKey,
  ownerUsername: process.env.AGENT_OWNER_USERNAME ?? 'owner',
  ownerPassword: process.env.AGENT_OWNER_PASSWORD,
  workspaces: parseWorkspaces(process.env.AGENT_WORKSPACES),
  writeMode: parseWriteMode(process.env.AGENT_WRITE_MODE),
  secureCookies: process.env.AGENT_SECURE_COOKIES === '1',
});

await app.init();

const server = createServer(app.handler);
server.listen(port, host, () => {
  const addr = server.address();
  const boundPort = typeof addr === 'object' && addr ? addr.port : port;
  console.log(`[agent] listening on http://${host}:${boundPort} (health: /agent-api/health)`);
  if (host !== '127.0.0.1' && host !== 'localhost') {
    console.warn('[agent] WARNING: bound beyond localhost — put TLS in front and set AGENT_SECURE_COOKIES=1');
  }
});

const shutdown = () => {
  server.close(() => {
    app.close();
    process.exit(0);
  });
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
