import { useModel } from "@/lib/ai/hooks/useModel";
import { ApiKeyConnect } from "./ApiKeyConnect";
import { Chat } from "./Chat";

export function AiPlayground() {
  const ai = useModel("gemini");

  return (
    <div className="mx-auto max-w-2xl p-6">
      <h1 className="text-2xl font-semibold tracking-tight">
        AI module: connect via API key
      </h1>
      <p className="mt-1 mb-6 text-sm text-muted-foreground">
        Status: <b>{ai.status}</b>
        {ai.auth ? ` (${ai.provider})` : ""}
      </p>

      {ai.status === "disconnected" ? (
        <ApiKeyConnect ai={ai} />
      ) : (
        <Chat ai={ai} />
      )}
    </div>
  );
}
