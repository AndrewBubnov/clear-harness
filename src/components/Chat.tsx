import { ChangeEvent, useCallback, useState } from "react";
import { useModel } from "../lib/ai/hooks/useModel";
import { useChat } from "../lib/ai/hooks/useChat";
import { ChatMessage } from "../lib/ai/types";

type Message = ChatMessage & { timestamp: number };

export const Chat = ({ ai }: { ai: ReturnType<typeof useModel> }) => {
  const { ask, prompt, answer, setPrompt, error, loading } = useChat(
    ai.getModel,
  );
  const [message, setMessage] = useState<string>("");
  const [context, setContext] = useState<Message[]>([]);

  const onSuccess = useCallback(
    (content: string) =>
      setContext((prevState) => [
        ...prevState,
        { role: "assistant", content, timestamp: Date.now() },
      ]),
    [],
  );

  const onSubmit = async () => {
    const newContext = [
      ...context,
      {
        role: "user" as Message["role"],
        content: prompt,
        timestamp: Date.now(),
      },
    ];
    setContext(newContext);
    await ask(newContext, onSuccess);
    setMessage("");
  };

  const changeHandler = (e: ChangeEvent<HTMLInputElement>) => {
    setMessage(e.target.value);
    setPrompt(e.target.value);
  };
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
            value={message}
            onChange={changeHandler}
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
        {context.map((el) => {
          if (el.role === "assistant")
            return <div key={el.timestamp}>{el.content}</div>;
          return (
            <div key={el.timestamp} className="user-message-wrap">
              <div className="user-message">{el.content}</div>
            </div>
          );
        })}
      </div>
    </>
  );
};
