import { describe, expect, it } from "vitest";
import { ApiKeyAuth, KEY_HEADERS } from "./auth";

describe("KEY_HEADERS formats", () => {
  it("bearer: Authorization: Bearer (OpenAI, OpenRouter, DeepSeek, GLM...)", () => {
    expect(KEY_HEADERS.bearer("k1")).toEqual({ Authorization: "Bearer k1" });
  });

  it("gemini: x-goog-api-key", () => {
    expect(KEY_HEADERS.gemini("k2")).toEqual({ "x-goog-api-key": "k2" });
  });

  it("anthropic: x-api-key + mandatory version header", () => {
    expect(KEY_HEADERS.anthropic("k3")).toEqual({
      "x-api-key": "k3",
      "anthropic-version": "2023-06-01",
    });
  });
});

describe("ApiKeyAuth", () => {
  it("returns headers built by the configured format", async () => {
    const auth = new ApiKeyAuth("secret", KEY_HEADERS.gemini);
    expect(await auth.getHeaders()).toEqual({ "x-goog-api-key": "secret" });
  });

  it("defaults to bearer", async () => {
    const auth = new ApiKeyAuth("secret");
    expect(await auth.getHeaders()).toEqual({ Authorization: "Bearer secret" });
  });

  it("exposes the raw key", () => {
    expect(new ApiKeyAuth("abc").key).toBe("abc");
  });
});
