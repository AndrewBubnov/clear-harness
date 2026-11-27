import { ChangeEvent, useEffect, useState } from "react";
import { useModel } from "../lib/ai/hooks/useModel";
import { useChat } from "../lib/ai/hooks/useChat";

type Message = {
  role: "assistant" | "user";
  timestamp: number;
  content: string;
};

export const Chat = ({ ai }: { ai: ReturnType<typeof useModel> }) => {
  const chat = useChat(ai.getModel);
  const [message, setMessage] = useState<string>("");
  const [context, setContext] = useState<Message[]>([]);

  const onSubmit = async () => {
    const newContext = [
      ...context,
      {
        role: "user" as Message["role"],
        content: chat.prompt,
        timestamp: Date.now(),
      },
    ];
    setContext(newContext);
    await chat.ask(newContext);
    setMessage("");
  };

  useEffect(() => {
    if (chat.loading || !chat.answer.trim().length) return;
    setContext((prevState) => [
      ...prevState,
      { role: "assistant", content: chat.answer, timestamp: Date.now() },
    ]);
  }, [chat.answer, chat.loading]);

  const changeHandler = (e: ChangeEvent<HTMLInputElement>) => {
    setMessage(e.target.value);
    chat.setPrompt(e.target.value);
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
          <button onClick={onSubmit} disabled={chat.loading}>
            {chat.loading ? "..." : "Ask"}
          </button>
        </div>
      </div>

      {chat.error && <p className="ai-error">{chat.error}</p>}
      {ai.error && <p className="ai-error">{ai.error}</p>}
      {!!context.length && (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 16,
            marginTop: 20,
          }}
        >
          {context.map((el) => (
            <div
              key={el.timestamp}
              style={{
                display: "flex",
                flexDirection: el.role === "user" ? "row-reverse" : "row",
              }}
            >
              {el.content}
            </div>
          ))}
        </div>
      )}
    </>
  );
};
