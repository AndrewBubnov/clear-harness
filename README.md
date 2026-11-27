[![CI](https://github.com/AndrewBubnov/ai-connect/actions/workflows/ci.yml/badge.svg)](https://github.com/AndrewBubnov/ai-connect/actions/workflows/ci.yml)

# AI Connect — AI module for React

The module encapsulates connection logic and exposes only `AiModel { generate, stream }`.
No agentic mode yet (no tool-calling).

## Install

```bash
npm install
npm run dev
```

## Quality gates

- `npm run lint` — eslint (also runs on every commit via husky pre-commit)
- `npm test` — vitest (runs on `git push` to master via husky pre-push, and in CI)
- `npm run format` — prettier
- CI (`.github/workflows/ci.yml`): lint + tests + build on every push/PR to master

## Connecting via API key (BYOK)

The user pastes their own key; it is stored in `localStorage` and sent in the request header.
The header format depends on the provider and is picked automatically by `createAi`:

| Provider | Header | Key from |
|---|---|---|
| Gemini | `x-goog-api-key: AIza...` | aistudio.google.com |
| OpenAI-compat (OpenAI / DeepSeek / OpenRouter) | `Authorization: Bearer sk-...` | provider console |
| GLM (Z.ai) | `Authorization: Bearer id.secret` | z.ai |
| Anthropic | `x-api-key: sk-ant-...` + version header | console.anthropic.com |

## Usage

```tsx
import { createAi } from './lib/ai/AiModule';

// Gemini:
const ai = createAi({ provider: 'gemini', auth: { kind: 'apiKey', apiKey } });

// GLM (international z.ai endpoint by default; pass baseUrl for mainland China):
const ai2 = createAi({ provider: 'glm', auth: { kind: 'apiKey', apiKey } });

// DeepSeek via openai-compat:
const ai3 = createAi({
  provider: 'openai-compat',
  auth: { kind: 'apiKey', apiKey },
  baseUrl: 'https://api.deepseek.com/v1',
  model: 'deepseek-chat',
});

const text = await ai.generate([{ role: 'user', content: 'Hello!' }]);

// Streaming:
for await (const chunk of ai.stream!([{ role: 'user', content: 'Tell me...' }])) process.stdout.write(chunk);
```

With the hook it is even simpler: `const { getModel, connectWithApiKey } = useAi()`.

## Deploying the gateway (hide your own key)

Local: `GLM_API_KEY=... node server/gateway.mjs` (vite proxies `/api` to :3001).

Production: the same contract lives in `api/ai.js` — a Vercel serverless
function. Push to Vercel, set the keys as Environment Variables in the
dashboard, and `/api/ai` works on your deployed domain with zero extra setup.
The frontend code does not change: `auth: { kind: 'proxy' }`.

## Files

- `src/lib/ai/types.ts` — `AiModel`, `AuthConfig`
- `src/lib/ai/auth.ts` — `ApiKeyAuth` (+ `KEY_HEADERS` formats), `GoogleOAuthAuth`, `NoAuth`
- `src/lib/ai/providers.ts` — `GeminiDirectModel`, `OpenAICompatModel`, `AnthropicDirectModel`, `BackendProxyModel`
- `src/lib/ai/AiModule.ts` — the `createAi()` factory
- `src/lib/ai/hooks/` — `useModel`, `useChat` hooks
- `server/gateway.mjs` — zero-dependency local gateway (`node server/gateway.mjs`)
- `api/ai.js` — the same gateway as a Vercel serverless function
