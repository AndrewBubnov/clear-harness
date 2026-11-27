// Reference backend gateway: ONE endpoint for every provider.
//
//   node server/gateway.mjs
//
// Contract: POST /api/ai  { provider, model, apiKey?, messages } -> { text }
//
// The provider decides where the request goes; the key is resolved as:
//   1. apiKey from the request body (BYOK forwarded by the frontend), if present
//   2. otherwise the server-side key from the environment
//
// Zero dependencies (Node 18+ for built-in fetch):
//   GLM_API_KEY=...        node server/gateway.mjs
//   GEMINI_API_KEY=... OPENAI_API_KEY=... ANTHROPIC_API_KEY=...

import { createServer } from 'node:http';

const PORT = process.env.PORT || 3001;

const UPSTREAMS = {
  'openai-compat': {
    envKey: 'OPENAI_API_KEY',
    url: () => 'https://api.openai.com/v1/chat/completions',
    headers: (key) => ({ Authorization: `Bearer ${key}` }),
    body: (model, messages) => ({ model, messages }),
    extract: (j) => j.choices?.[0]?.message?.content ?? '',
  },
  glm: {
    envKey: 'GLM_API_KEY',
    url: () => 'https://api.z.ai/api/paas/v4/chat/completions',
    headers: (key) => ({ Authorization: `Bearer ${key}` }),
    body: (model, messages) => ({ model, messages }),
    extract: (j) => j.choices?.[0]?.message?.content ?? '',
  },
  nvidia: {
    // NVIDIA NIM: hosts open models (incl. GLM from Z.ai) behind an
    // OpenAI-compatible endpoint. Keys look like nvapi-...
    envKey: 'NVIDIA_API_KEY',
    url: () => 'https://integrate.api.nvidia.com/v1/chat/completions',
    headers: (key) => ({ Authorization: `Bearer ${key}` }),
    body: (model, messages) => ({ model, messages }),
    extract: (j) => j.choices?.[0]?.message?.content ?? '',
  },
  gemini: {
    envKey: 'GEMINI_API_KEY',
    url: (model) => `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    headers: (key) => ({ 'x-goog-api-key': key }),
    body: (model, messages) => {
      const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
      const contents = messages
        .filter((m) => m.role !== 'system')
        .map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));
      return {
        system_instruction: system ? { parts: [{ text: system }] } : undefined,
        contents,
      };
    },
    extract: (j) => j.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '',
  },
  anthropic: {
    envKey: 'ANTHROPIC_API_KEY',
    url: () => 'https://api.anthropic.com/v1/messages',
    headers: (key) => ({ 'x-api-key': key, 'anthropic-version': '2023-06-01' }),
    body: (model, messages) => {
      const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
      return {
        model,
        max_tokens: 1024,
        system: system || undefined,
        messages: messages.filter((m) => m.role !== 'system'),
      };
    },
    extract: (j) => j.content?.map((b) => b.text ?? '').join('') ?? '',
  },
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => (data += chunk));
    req.on('end', () => {
      try {
        resolve(JSON.parse(data));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

createServer(async (req, res) => {
  // the gateway runs on your own origin; these headers are for
  // calling it from a different origin (e.g. :5173 without a vite proxy)
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.end();

  if (req.method !== 'POST' || req.url !== '/api/ai') {
    res.writeHead(404).end('POST /api/ai only');
    return;
  }

  try {
    const { provider, model, apiKey, messages } = await readBody(req);
    const upstream = UPSTREAMS[provider];
    if (!upstream) {
      res.writeHead(400).end(JSON.stringify({ error: `unknown provider '${provider}'` }));
      return;
    }

    const key = apiKey || process.env[upstream.envKey];
    if (!key) {
      res.writeHead(400).end(JSON.stringify({ error: `no key: pass apiKey or set ${upstream.envKey}` }));
      return;
    }

    const modelName = model || (provider === 'glm' ? 'glm-4.6' : undefined);
    const r = await fetch(upstream.url(modelName), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...upstream.headers(key) },
      body: JSON.stringify(upstream.body(modelName, messages)),
    });

    if (!r.ok) {
      const body = await r.text();
      console.error(`[gateway] ${provider} upstream ${r.status}: ${body.slice(0, 500)}`);
      res.writeHead(r.status).end(body);
      return;
    }
    const j = await r.json();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ text: upstream.extract(j) }));
  } catch (e) {
    console.error('[gateway] unhandled error:', e);
    res.writeHead(500).end(JSON.stringify({ error: String(e) }));
  }
}).listen(PORT, () => console.log(`ai gateway on :${PORT}`));

/*
// Next.js App Router variant — app/api/ai/route.ts
// (same contract; map providers the same way, keys from process.env)
*/
