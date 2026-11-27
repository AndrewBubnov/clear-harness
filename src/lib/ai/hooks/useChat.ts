import { useCallback, useState } from "react";
import type { AiModel, GenerateInput } from "../types";

export function useChat(getModel: () => Promise<AiModel>) {
  const [prompt, setPrompt] = useState("");
  const [answer, setAnswer] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ask = useCallback(
    async (input: GenerateInput) => {
      if ((typeof input === "string" && !(input ?? prompt).trim()) || loading)
        return;
      setLoading(true);
      setError(null);
      setAnswer("");
      try {
        const m = await getModel();
        console.log(m);
        // stream if the provider supports it, otherwise plain generate
        if (m.stream) {
          let acc = "";
          for await (const chunk of m.stream(input)) {
            acc += chunk;
            setAnswer(acc);
          }
        } else {
          setAnswer(await m.generate(input));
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
