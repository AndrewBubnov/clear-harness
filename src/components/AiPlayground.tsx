import { useModel } from "../lib/ai/hooks/useModel";
import { ApiKeyConnect } from "./ApiKeyConnect";
import { Chat } from "./Chat";
import "./AiPlayground.css";

export function AiPlayground() {
  const ai = useModel("gemini");

  return (
    <div className="ai-demo">
      <h1>AI module: connect via API key</h1>
      <p className="ai-status">
        Status: <b>{ai.status}</b> {ai.auth ? `(provider: ${ai.provider})` : ""}
      </p>

      {ai.status === "disconnected" ? (
        <ApiKeyConnect ai={ai} />
      ) : (
        <Chat ai={ai} />
      )}
    </div>
  );
}
