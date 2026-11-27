import { ChangeEvent, useState } from "react";
import { useModel } from "../lib/ai/hooks/useModel";
import { ProviderKind } from "../lib/ai/AiModule";
import "./AiPlayground.css";

export const ApiKeyConnect = ({ ai }: { ai: ReturnType<typeof useModel> }) => {
  const [key, setKey] = useState("");

  const providerSelectHandler = (e: ChangeEvent<HTMLSelectElement>) => {
    const next = e.target.value as ProviderKind;
    if ((next === "glm" || next === "nvidia") && ai.auth?.kind === "apiKey") {
      // z.ai and NVIDIA NIM do not allow browser calls (no CORS),
      // so glm/nvidia always go through the gateway — reuse the same BYOK key:
      ai.setProvider(next);
      ai.connectWithGateway(ai.auth.apiKey);
    } else {
      ai.setProvider(next);
    }
  };
  return (
    <div className="ai-connect">
      <b>API key (BYOK — the user's own key)</b>
      <small className="ai-hint">
        Examples: aistudio.google.com → Get API Key (AIza...),
        platform.openai.com (sk-...)
      </small>
      <div className="ai-row ai-row--toolbar">
        <label>
          Provider:
          <select value={ai.provider} onChange={providerSelectHandler}>
            <option value="gemini">gemini</option>
            <option value="openai-compat">
              openai-compat (OpenAI / DeepSeek / OpenRouter)
            </option>
            <option value="glm">glm (Z.ai, via gateway)</option>
            <option value="nvidia">nvidia (NIM, incl. GLM)</option>
            <option value="anthropic">anthropic (Claude)</option>
          </select>
        </label>
        <label>
          Model:
          <input
            className="ai-input--short"
            value={ai.modelName ?? ""}
            onChange={(e) => ai.setModelName(e.target.value || undefined)}
            placeholder="default"
          />
        </label>
      </div>
      <div className="ai-row">
        <input
          className="ai-input"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder="Paste your key..."
          type="password"
        />
        <button
          onClick={() => ai.connectWithApiKey(key)}
          disabled={!key.trim()}
        >
          Connect (direct)
        </button>
      </div>
      <small className="ai-hint">
        Direct calls work only for CORS-friendly providers (gemini,
        openai-compat, anthropic). For glm/nvidia, or to keep the key on the
        server, connect through the backend gateway (node server/gateway.mjs):
      </small>
      <div>
        <button onClick={() => ai.connectWithGateway(key.trim() || undefined)}>
          Connect via gateway (/api/ai)
        </button>
      </div>
    </div>
  );
};
