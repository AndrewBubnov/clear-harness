import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeEnvelopeCipher } from './adapters/crypto/NodeEnvelopeCipher.ts';
import { ScryptPasswordHasher } from './adapters/crypto/ScryptPasswordHasher.ts';
import { createAgentHttpHandler } from './adapters/http/agentHttp.ts';
import { OpenAICompatAdapter, OPENAI_COMPAT_BASE_URLS } from './adapters/llm/OpenAICompatAdapter.ts';
import { SqliteRepositories } from './adapters/persistence/SqliteRepositories.ts';
import { createFsTools } from './adapters/tools/FsTools.ts';
import type { WorkspaceInfo } from './domain.ts';
import type {
  AuditSink,
  Clock,
  IdGenerator,
  LlmPortFactory,
  PasswordHasher,
  WorkspaceRegistry,
} from './ports.ts';
import { AuthService } from './services/AuthService.ts';
import { VaultService } from './services/VaultService.ts';
import { AgentRuntime } from './services/AgentRuntime.ts';
import { AgentRunService, unsupportedProviderError } from './services/AgentRunService.ts';
import { DefaultPermissionPolicy, type WriteMode } from './services/DefaultPermissionPolicy.ts';
import { InMemoryApprovalGate, InMemoryRunEventBus } from './services/RunRealtime.ts';

// Composition root: the ONLY place that knows concrete adapters.
// Everything else depends on ports from ./ports.ts.

export interface AgentConfig {
  dbPath: string;
  /** Base64 (or 64-char hex) encoding of the 32-byte master key. */
  masterKey: string;
  kekVersion?: number;
  ownerUsername?: string;
  /** Used once to bootstrap the owner account when no user exists yet. */
  ownerPassword?: string;
  sessionTtlMs?: number;
  secureCookies?: boolean;
  /** Server-registered workspaces (client only ever sees id+name). */
  workspaces?: WorkspaceInfo[];
  writeMode?: WriteMode;
  maxSteps?: number;
  approvalTimeoutMs?: number;
  // Injectable seams for tests.
  clock?: Clock;
  ids?: IdGenerator;
  hasher?: PasswordHasher;
  audit?: AuditSink;
  llmFactory?: LlmPortFactory;
  llmFetch?: typeof fetch;
}

export interface AgentApp {
  handler: ReturnType<typeof createAgentHttpHandler>;
  auth: AuthService;
  vault: VaultService;
  runs: AgentRunService;
  init(): Promise<void>;
  close(): void;
}

const consoleAudit: AuditSink = {
  record(event) {
    // Metadata only by construction — services never put secrets here.
    console.log(JSON.stringify({ ts: new Date().toISOString(), ...event }));
  },
};

export function createAgentApp(config: AgentConfig): AgentApp {
  const cipher = NodeEnvelopeCipher.fromEncoded(config.masterKey, config.kekVersion ?? 1);
  const repos = new SqliteRepositories(config.dbPath);
  const clock: Clock = config.clock ?? { now: () => new Date() };
  const ids: IdGenerator = config.ids ?? { newId: () => randomUUID() };
  const audit = config.audit ?? consoleAudit;

  const auth = new AuthService({
    users: repos,
    sessions: repos,
    hasher: config.hasher ?? new ScryptPasswordHasher(),
    clock,
    ids,
    sessionTtlMs: config.sessionTtlMs,
    audit,
  });

  const vault = new VaultService({
    keys: repos,
    cipher,
    clock,
    ids,
    audit,
  });

  const workspaces: WorkspaceRegistry = (() => {
    const list = config.workspaces ?? [defaultWorkspace()];
    // The server (running as you, on your machine) creates missing roots;
    // the *registration* of a root still comes from server config (.env),
    // never from the browser or the model.
    for (const ws of list) mkdirSync(ws.root, { recursive: true });
    return {
      list: () => list,
      resolve: (id: string) => list.find((w) => w.id === id),
    };
  })();

  const llmFactory: LlmPortFactory =
    config.llmFactory ??
    ((provider, ownerId) => {
      const baseUrl = OPENAI_COMPAT_BASE_URLS[provider];
      if (!baseUrl) throw unsupportedProviderError(provider);
      return new OpenAICompatAdapter({
        secrets: vault,
        ownerId,
        provider,
        baseUrl,
        fetchFn: config.llmFetch,
      });
    });

  const approvals = new InMemoryApprovalGate();
  const runtime = new AgentRuntime({
    llmFactory,
    tools: createFsTools(),
    policy: new DefaultPermissionPolicy(config.writeMode ?? 'ask'),
    approvals,
    runs: repos,
    clock,
    ids,
    maxSteps: config.maxSteps,
    approvalTimeoutMs: config.approvalTimeoutMs,
  });

  const runs = new AgentRunService({
    runs: repos,
    bus: new InMemoryRunEventBus(),
    approvals,
    workspaces,
    runtime,
    clock,
    ids,
  });

  const handler = createAgentHttpHandler({
    auth,
    vault,
    runs,
    secureCookies: config.secureCookies,
    sessionMaxAgeSec: config.sessionTtlMs
      ? Math.floor(config.sessionTtlMs / 1000)
      : undefined,
  });

  return {
    handler,
    auth,
    vault,
    runs,
    async init() {
      if (config.ownerPassword) {
        await auth.ensureOwner(config.ownerUsername ?? 'owner', config.ownerPassword);
      }
    },
    close() {
      repos.close();
    },
  };
}

function defaultWorkspace(): WorkspaceInfo {
  // server/agent/src/composition.ts -> repo root is three levels up.
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  return { id: 'repo', name: 'ai-connect', root };
}
