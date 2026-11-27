import { useCallback, useState } from "react";
import type { AiModel, GenerateInput } from "../types";

export function useChat(getModel: () => Promise<AiModel>) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const call = useCallback(
    async (input: GenerateInput = [], onSuccess: (arg: string) => void) => {
      if ((Array.isArray(input) && !input.length) || loading) return;
      setLoading(true);
      setError(null);
      try {
        const m = await getModel();
        if (m.stream) {
          let acc = "";
          for await (const chunk of m.stream(input)) {
            acc += chunk;
            onSuccess(acc);
          }
        } else {
          const response = await m.generate(input);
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
