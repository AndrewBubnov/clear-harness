// Vercel serverless function: the SAME gateway contract, deployed as a Lambda.
//
//   POST /api/ai  { provider, model, apiKey?, messages } -> { text }
//
// Deploy: push the repo to Vercel (it picks up /api automatically next to the
// Vite static build), then set Environment Variables in the dashboard:
//   GLM_API_KEY, GEMINI_API_KEY, OPENAI_API_KEY, ANTHROPIC_API_KEY
// Never put keys in the repo or in VITE_* variables.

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
  gemini: {
    envKey: 'GEMINI_API_KEY',
    url: (model) =>
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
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

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).end('POST only');

  try {
    const { provider, model, apiKey, messages } = req.body ?? {};
    const upstream = UPSTREAMS[provider];
    if (!upstream) {
      return res.status(400).json({ error: `unknown provider '${provider}'` });
    }

    const key = apiKey || process.env[upstream.envKey];
    if (!key) {
      return res
        .status(400)
        .json({ error: `no key: pass apiKey or set ${upstream.envKey} in Vercel env vars` });
    }

    const modelName = model || (provider === 'glm' ? 'glm-4.6' : undefined);
    const r = await fetch(upstream.url(modelName), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...upstream.headers(key) },
      body: JSON.stringify(upstream.body(modelName, messages)),
    });

    if (!r.ok) {
      return res.status(r.status).end(await r.text());
    }
    const j = await r.json();
    return res.status(200).json({ text: upstream.extract(j) });
  } catch (e) {
    return res.status(500).json({ error: String(e) });
  }
}

/*
// Next.js App Router variant — app/api/ai/route.ts
// (same logic; export async function POST(req) { ... return Response.json({ text }) })
*/
