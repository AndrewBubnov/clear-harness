import { useCallback, useState } from "react";
import type { AiModel, GenerateInput } from "../types";

export function useChat(getModel: () => Promise<AiModel>) {
  const [prompt, setPrompt] = useState("");
  const [answer, setAnswer] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ask = useCallback(
    async (input: GenerateInput = [], onSuccess: (arg: string) => void) => {
      if ((Array.isArray(input) && !input.length) || loading) return;
      setLoading(true);
      setError(null);
      setAnswer("");
      try {
        const m = await getModel();
        if (m.stream) {
          let acc = "";
          for await (const chunk of m.stream(input)) {
            acc += chunk;
            setAnswer(acc);
          }
          onSuccess(acc);
        } else {
          const response = await m.generate(input);
          setAnswer(response);
          onSuccess(response);
        }
      } catch (e) {
        setError(String((e as Error)?.message ?? e));
      } finally {
        setLoading(false);
      }
    },
    [getModel, prompt, loading],
  );

  return { prompt, setPrompt, answer, loading, error, ask };
}
