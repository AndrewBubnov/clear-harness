import { AgentPanel } from "./components/AgentPanel.tsx";

// The old plain-chat playground (src/lib/ai) is no longer rendered;
// the page is the local agent server panel only.
export default function App() {
  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-8 pb-16">
      <AgentPanel />
    </div>
  );
}
