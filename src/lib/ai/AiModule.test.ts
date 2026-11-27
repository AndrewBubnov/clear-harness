import { afterEach, describe, expect, it, vi } from "vitest";
import { createAi } from "./AiModule";
import {
  AnthropicDirectModel,
  BackendProxyModel,
  GeminiDirectModel,
} from "./providers";

describe("createAi", () => {
  it("gemini + apiKey builds a direct Gemini model", () => {
    const ai = createAi({
      provider: "gemini",
      auth: { kind: "apiKey", apiKey: "AIza" },
    });
    expect(ai).toBeInstanceOf(GeminiDirectModel);
  });

  it("anthropic + apiKey builds a direct Anthropic model", () => {
    const ai = createAi({
      provider: "anthropic",
      auth: { kind: "apiKey", apiKey: "sk-ant" },
    });
    expect(ai).toBeInstanceOf(AnthropicDirectModel);
  });

  it("proxy auth builds the gateway model (any provider)", () => {
    const ai = createAi({
      provider: "glm",
      auth: { kind: "proxy" },
    });
    expect(ai).toBeInstanceOf(BackendProxyModel);
  });

  it("anthropic rejects google auth (no subscription via API)", () => {
    expect(() =>
      createAi({
        provider: "anthropic",
        auth: { kind: "google", accessToken: "t" },
      }),
    ).toThrow(/google/);
  });

  it("glm refuses direct calls with an explanation (no CORS at z.ai)", () => {
    expect(() =>
      createAi({
        provider: "glm",
        auth: { kind: "apiKey", apiKey: "id.secret" },
      }),
    ).toThrow(/proxy|gateway/i);
  });

  it("throws on an empty key", () => {
    expect(() =>
      createAi({ provider: "gemini", auth: { kind: "apiKey", apiKey: "" } }),
    ).toThrow(/empty/i);
  });
});

describe("createAi: OpenRouter prefix detection (behavioral)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("an sk-or- key is sent to openrouter.ai, not api.openai.com", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), {
          status: 200,
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const ai = createAi({
      provider: "openai-compat",
      auth: { kind: "apiKey", apiKey: "sk-or-v1-abc" },
    });
    await ai.generate([{ role: "user", content: "hi" }]);

    const [url] = fetchMock.mock.calls[0] as string[];
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
  });

  it("a plain sk- key still goes to api.openai.com", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), {
          status: 200,
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const ai = createAi({
      provider: "openai-compat",
      auth: { kind: "apiKey", apiKey: "sk-plain" },
    });
    await ai.generate([{ role: "user", content: "hi" }]);

    const [url] = fetchMock.mock.calls[0] as string[];
    expect(url).toBe("https://api.openai.com/v1/chat/completions");
  });
});
