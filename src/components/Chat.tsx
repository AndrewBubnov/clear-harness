import { useCallback, useEffect, useRef, useState } from "react";
import { useModel } from "@/lib/ai/hooks/useModel";
import { useChat } from "@/lib/ai/hooks/useChat";
import { ChatMessage } from "@/lib/ai/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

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
    <div className="flex flex-col gap-4">
      {(ai.provider === "glm" || ai.provider === "nvidia") && (
        <p className="text-sm text-muted-foreground">
          {ai.provider} goes through the gateway — run it first:{" "}
          <code className="rounded bg-muted px-1 py-0.5 text-xs">
            node server/gateway.mjs
          </code>{" "}
          (your key is forwarded, env key optional)
        </p>
      )}

      <div className="flex items-center justify-between">
        <div className="flex gap-3">
          <Input
            className="w-80"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && onSubmit()}
            placeholder="Ask something..."
          />
          <Button onClick={onSubmit} disabled={loading}>
            {loading ? (
              <span className="inline-block size-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
            ) : (
              "Ask"
            )}
          </Button>
        </div>
        <Button variant="ghost" onClick={ai.disconnect}>
          Disconnect
        </Button>
      </div>

      {error && <p className="text-sm text-destructive">{error}</p>}
      {ai.error && <p className="text-sm text-destructive">{ai.error}</p>}

      <div className="flex flex-col gap-3">
        {context.map((el, index, { length }) => {
          const isUser = el.role === "user";
          return (
            <div
              key={el.timestamp}
              ref={index === length - 1 ? endRef : undefined}
              className={isUser ? "flex justify-end" : "flex"}
            >
              <div
                className={
                  isUser
                    ? "max-w-[80%] rounded-xl bg-primary px-3 py-2 text-primary-foreground"
                    : "max-w-[80%] rounded-xl bg-muted px-3 py-2 whitespace-pre-wrap"
                }
              >
                {el.content}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
