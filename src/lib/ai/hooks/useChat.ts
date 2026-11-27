import { useCallback, useState } from "react";
import type { AiModel, ChatMessage } from "../types";

export function useChat(getModel: () => Promise<AiModel>) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const call = useCallback(
    async (input: ChatMessage[], onSuccess: (arg: string) => void) => {
      if (!input.length || loading) return;
      setLoading(true);
      setError(null);
      try {
        const model = await getModel();
        if (model.stream) {
          let acc = "";
          for await (const chunk of model.stream(input)) {
            acc += chunk;
            onSuccess(acc);
          }
        } else {
          const response = await model.generate(input);
          onSuccess(response);
        }
      } catch (e) {
        setError(String((e as Error)?.message ?? e));
      } finally {
        setLoading(false);
      }
    },
    [getModel, loading],
  );

  return { loading, error, call };
}
