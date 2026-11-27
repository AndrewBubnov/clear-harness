import { useCallback, useEffect, useRef, useState } from "react";
import { useModel } from "../lib/ai/hooks/useModel";
import { useChat } from "../lib/ai/hooks/useChat";
import { ChatMessage } from "../lib/ai/types";

type Message = ChatMessage & { timestamp: number };

export const Chat = ({ ai }: { ai: ReturnType<typeof useModel> }) => {
  const { call, error, loading } = useChat(ai.getModel);
  const [context, setContext] = useState<Message[]>([]);
  const [prompt, setPrompt] = useState("");
  const endRef = useRef<HTMLDivElement | null>(null);

  const onSuccess = useCallback(
    (content: string) =>
      setContext((prevState) => {
        const current = {
          role: "assistant" as Message["role"],
          content,
          timestamp: Date.now(),
        };
        return prevState.at(-1)?.role === "user"
          ? [...prevState, current]
          : [...prevState.slice(0, prevState.length - 1), current];
      }),
    [],
  );

  const onSubmit = async () => {
    setPrompt("");
    const newContext = [
      ...context,
      {
        role: "user" as Message["role"],
        content: prompt,
        timestamp: Date.now(),
      },
    ];
    setContext(newContext);
    await call(newContext, onSuccess);
  };

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [context.length]);

  return (
    <>
      {(ai.provider === "glm" || ai.provider === "nvidia") && (
        <small className="ai-hint ai-hint--block">
          {ai.provider} goes through the gateway — run it first:{" "}
          <code>node server/gateway.mjs</code> (your key is forwarded, env key
          optional)
        </small>
      )}
      <div className="chat-wrap">
        <div className="disconnect-wrap">
          <button onClick={ai.disconnect}>Disconnect</button>
        </div>
        <div className="ai-row">
          <input
            className="ai-input"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && onSubmit()}
            placeholder="Ask something..."
          />
          <button onClick={onSubmit} disabled={loading} className="ask-button">
            {loading ? <span className="loader" /> : "Ask"}
          </button>
        </div>
      </div>

      {error && <p className="ai-error">{error}</p>}
      {ai.error && <p className="ai-error">{ai.error}</p>}
      <div className="context-wrap">
        {context.map((el, index, { length }) => {
          if (el.role === "assistant")
            return (
              <div
                key={el.timestamp}
                ref={index === length - 1 ? endRef : undefined}
              >
                {el.content}
              </div>
            );
          return (
            <div
              key={el.timestamp}
              className="user-message-wrap"
              ref={index === length - 1 ? endRef : undefined}
            >
              <div className="user-message">{el.content}</div>
            </div>
          );
        })}
      </div>
    </>
  );
};
