import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "./types";
import { BackendProxyModel, GeminiDirectModel, OpenAICompatModel } from "./providers";

const CHAT_MESSAGE_INPUT: ChatMessage[] = [
  { role: "system", content: "You are a pirate" },
  { role: "user", content: "hello" },
  { role: "assistant", content: "ahoy" },
  { role: "user", content: "sail on" },
];

describe("OpenAICompatModel", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends model, headers and the full message array", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ choices: [{ message: { content: "hi there" } }] }), {
        status: 200,
      }),
    );

    const ai = new OpenAICompatModel(
      { getHeaders: async () => ({ Authorization: "Bearer k" }) },
      { model: "test-model", baseUrl: "https://example.com/v1" },
    );
    const text = await ai.generate(CHAT_MESSAGE_INPUT);

    expect(text).toBe("hi there");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://example.com/v1/chat/completions");
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({ Authorization: "Bearer k" });
    const body = JSON.parse(init.body as string);
    expect(body.model).toBe("test-model");
    // roles pass through untouched: system stays system, assistant stays assistant
    expect(body.messages).toEqual(CHAT_MESSAGE_INPUT);
  });

  it("throws with the provider error body on non-2xx", async () => {
    fetchMock.mockResolvedValue(
      new Response("Incorrect API key provided", { status: 401 }),
    );

    const ai = new OpenAICompatModel(
      { getHeaders: async () => ({}) },
      { model: "m", baseUrl: "https://example.com/v1" },
    );
    await expect(ai.generate([{ role: "user", content: "hi" }])).rejects.toThrow(/401/);
  });

  it("streams SSE chunks and stops on [DONE]", async () => {
    const encoder = new TextEncoder();
    const sse = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"He"}}]}\n\n'));
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"llo"}}]}\n\n'));
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    });
    fetchMock.mockResolvedValue(new Response(sse, { status: 200 }));

    const ai = new OpenAICompatModel(
      { getHeaders: async () => ({}) },
      { model: "m", baseUrl: "https://example.com/v1" },
    );

    const chunks: string[] = [];
    for await (const chunk of ai.stream!([{ role: "user", content: "hi" }])) chunks.push(chunk);
    expect(chunks.join("")).toBe("Hello");
  });
});

describe("GeminiDirectModel", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("maps OpenAI-style roles to the Gemini wire format", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "arr!" }] } }],
        }),
        { status: 200 },
      ),
    );

    const ai = new GeminiDirectModel(
      { getHeaders: async () => ({ "x-goog-api-key": "k" }) },
    );
    const text = await ai.generate(CHAT_MESSAGE_INPUT);
    expect(text).toBe("arr!");

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain(":generateContent");
    const body = JSON.parse(init.body as string);
    // system messages move to system_instruction
    expect(body.system_instruction.parts[0].text).toBe("You are a pirate");
    // assistant becomes "model" on the wire
    expect(body.contents.map((c: { role: string }) => c.role)).toEqual([
      "user",
      "model",
      "user",
    ]);
  });
});

describe("BackendProxyModel", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("posts provider/model/apiKey + messages to the gateway", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ text: "via gateway" }), { status: 200 }),
    );

    const ai = new BackendProxyModel({
      provider: "glm",
      model: "glm-4.6",
      proxyUrl: "/api/ai",
      apiKey: "id.secret",
    });
    const text = await ai.generate([{ role: "user", content: "hi" }]);
    expect(text).toBe("via gateway");

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/ai");
    const body = JSON.parse(init.body as string);
    expect(body).toEqual({
      provider: "glm",
      model: "glm-4.6",
      apiKey: "id.secret",
      messages: [{ role: "user", content: "hi" }],
    });
  });
});
