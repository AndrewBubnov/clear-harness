// Minimal backend proxy: the key lives only here, the frontend never sees it.
// Variant A: Express. Variant B (Next.js App Router) — in the comment below.

import express from 'express';

const app = express();
app.use(express.json());

app.post('/api/ai', async (req, res) => {
  const { messages } = req.body as { messages: { role: string; content: string }[] };
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
  const contents = messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    }));

  const r = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${process.env.GEMINI_API_KEY}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        system_instruction: system ? { parts: [{ text: system }] } : undefined,
        contents,
      }),
    },
  );
  const j = await r.json();
  // TODO: verify the user's JWT here and enforce rate limits / billing
  res.json({ text: j.candidates?.[0]?.content?.parts?.[0]?.text ?? '' });
});

app.listen(3001, () => console.log('ai proxy on :3001'));

/*
// Variant B: Next.js App Router — app/api/ai/route.ts
export async function POST(req: Request) {
  const { messages } = await req.json();
  const system = messages.filter((m: any) => m.role === 'system').map((m: any) => m.content).join('\n');
  const contents = messages.filter((m: any) => m.role !== 'system').map((m: any) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }));
  const r = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${process.env.GEMINI_API_KEY}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ system_instruction: system ? { parts: [{ text: system }] } : undefined, contents }),
    }
  );
  const j = await r.json();
  return Response.json({ text: j.candidates?.[0]?.content?.parts?.[0]?.text ?? '' });
}
*/
