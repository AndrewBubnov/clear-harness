import { useState } from "react";
import { useModel } from "@/lib/ai/hooks/useModel";
import type { ProviderKind } from "@/lib/ai/AiModule";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

const PROVIDER_OPTIONS: { value: ProviderKind; label: string }[] = [
  { value: "gemini", label: "gemini" },
  {
    value: "openai-compat",
    label: "openai-compat (OpenAI / DeepSeek / OpenRouter)",
  },
  { value: "glm", label: "glm (Z.ai, via gateway)" },
  { value: "nvidia", label: "nvidia (NIM, incl. GLM)" },
  { value: "anthropic", label: "anthropic (Claude)" },
];

export const ApiKeyConnect = ({ ai }: { ai: ReturnType<typeof useModel> }) => {
  const [key, setKey] = useState("");

  const providerSelectHandler = (next: ProviderKind | null) => {
    if (!next) return;
    if ((next === "glm" || next === "nvidia") && ai.auth?.kind === "apiKey") {
      // z.ai and NVIDIA NIM do not allow browser calls (no CORS),
      // so glm/nvidia always go through the gateway — reuse the same BYOK key:
      ai.selectProvider(next);
      ai.connectWithGateway(ai.auth.apiKey);
    } else {
      ai.selectProvider(next);
    }
  };

  return (
    <div className="grid gap-4 rounded-xl border bg-card p-4 text-card-foreground">
      <Label>API key (BYOK — the user's own key)</Label>
      <p className="text-sm text-muted-foreground">
        Examples: aistudio.google.com → Get API Key (AIza...),
        platform.openai.com (sk-...)
      </p>

      <div className="flex items-end gap-3">
        <div className="grid w-56 gap-2">
          <Label htmlFor="provider">Provider</Label>
          <Select value={ai.provider} onValueChange={providerSelectHandler}>
            <SelectTrigger id="provider" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PROVIDER_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="grid flex-1 gap-2">
          <Label htmlFor="model">Model</Label>
          <Input
            id="model"
            value={ai.modelName ?? ""}
            onChange={(e) => ai.setModelName(e.target.value || undefined)}
            placeholder="default"
          />
        </div>
      </div>

      <div className="flex gap-3">
        <Input
          className="flex-1"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder="Paste your key..."
          type="password"
        />
        <Button
          onClick={() => ai.connectWithApiKey(key)}
          disabled={!key.trim()}
        >
          Connect (direct)
        </Button>
      </div>

      <p className="text-sm text-muted-foreground">
        Direct calls work only for CORS-friendly providers (gemini,
        openai-compat, anthropic). For glm/nvidia, or to keep the key on the
        server, connect through the backend gateway:
      </p>
      <div>
        <Button
          variant="outline"
          onClick={() => ai.connectWithGateway(key.trim() || undefined)}
        >
          Connect via gateway (/api/ai)
        </Button>
      </div>
    </div>
  );
};
