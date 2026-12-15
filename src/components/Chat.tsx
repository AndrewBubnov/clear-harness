import { useCallback, useEffect, useRef, useState } from 'react';
import { useModel } from '@/lib/ai/hooks/useModel';
import { useChat } from '@/lib/ai/hooks/useChat';
import { ChatMessage } from '@/lib/ai/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

type Message = ChatMessage & { id: string; timestamp: number };

// crypto.randomUUID needs a secure context; fall back for plain-http LAN dev.
const newId = () =>
  crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;

export const Chat = ({ ai }: { ai: ReturnType<typeof useModel> }) => {
  const { call, error, loading } = useChat(ai.getModel);
  const [context, setContext] = useState<Message[]>([]);
  const [prompt, setPrompt] = useState('');
  const endRef = useRef<HTMLDivElement | null>(null);

  // The stream reports the accumulated text on every chunk. The last assistant
  // message keeps its id, so React updates that bubble instead of remounting it
  // on each chunk (a new key would drop text selection and restart the node).
  const onSuccess = useCallback(
    (content: string) =>
      setContext((prev) => {
        const last = prev.at(-1);
        if (last?.role === 'assistant') {
          return [...prev.slice(0, -1), { ...last, content }];
        }
        return [
          ...prev,
          { id: newId(), role: 'assistant', content, timestamp: Date.now() },
        ];
      }),
    [],
  );

  const onSubmit = async () => {
    const content = prompt.trim();
    if (!content || loading) return;
    setPrompt('');
    const newContext: Message[] = [
      ...context,
      { id: newId(), role: 'user', content, timestamp: Date.now() },
    ];
    setContext(newContext);
    await call(newContext, onSuccess);
  };

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [context.length]);

  return (
    <div className="flex flex-col gap-4">
      {(ai.provider === 'glm' || ai.provider === 'nvidia') && (
        <p className="text-sm text-muted-foreground">
          {ai.provider} goes through the gateway — run it first:{' '}
          <code className="rounded bg-muted px-1 py-0.5 text-xs">
            node server/gateway.mjs
          </code>{' '}
          (your key is forwarded, env key optional)
        </p>
      )}

      <div className="flex items-center justify-between">
        <div className="flex gap-3">
          <Input
            className="w-80"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) onSubmit();
            }}
            placeholder="Ask something..."
          />
          <Button onClick={onSubmit} disabled={loading || !prompt.trim()}>
            {loading ? (
              <span className="inline-block size-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
            ) : (
              'Ask'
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
          const isUser = el.role === 'user';
          return (
            <div
              key={el.id}
              ref={index === length - 1 ? endRef : undefined}
              className={isUser ? 'flex justify-end' : 'flex'}
            >
              <div
                className={
                  isUser
                    ? 'max-w-[80%] rounded-xl bg-primary px-3 py-2 break-words whitespace-pre-wrap text-primary-foreground'
                    : 'max-w-[80%] rounded-xl bg-muted px-3 py-2 break-words whitespace-pre-wrap'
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
