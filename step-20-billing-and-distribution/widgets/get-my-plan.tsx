import { useState } from "react";
import type { z } from "zod";
import type { PlanView } from "../src/billing";
import { useStockroomApp } from "./shared/app";
import { mount } from "./shared/mount";
import { Header, Notice, Shell } from "./shared/ui";

function CompanyUsage() {
  const [view, setView] = useState<z.infer<typeof PlanView>>();
  const [error, setError] = useState<string>();
  const { app, isConnected } = useStockroomApp("Stockroom company usage", {
    onToolResult(result) { if (result.structuredContent && !result.isError) setView(result.structuredContent as z.infer<typeof PlanView>); },
  });
  async function refresh() {
    try {
      const result = await app!.callServerTool({ name: "get_my_plan", arguments: {} });
      if (result.isError || !result.structuredContent) throw new Error();
      setView(result.structuredContent as z.infer<typeof PlanView>); setError(undefined);
    } catch { setError("Usage unavailable. Try again shortly."); }
  }
  return <Shell><Header title={view?.listingMode ? "Company usage" : "Company plan and usage"} />
    {view ? <>
      {view.plan && !view.listingMode ? <p>Current plan: {view.plan}</p> : null}
      <p>{view.used} / {view.limit} monthly units used · {view.remaining} remaining</p>
      <progress aria-label="Monthly company usage" max={view.limit} value={Math.min(view.used, view.limit)} />
      <p>Resets {new Date(view.resetAt).toLocaleDateString()}</p>
      <Notice>{view.message}</Notice>
      {!view.listingMode && view.upgradeUrl ? <button style={{ minHeight: 44 }} disabled={!isConnected}
        onClick={() => void app?.openLink({ url: view.upgradeUrl! }).catch(() => setError("Ask your company admin to open the billing link from chat."))}>Review billing outside chat</button> : null}
    </> : <Notice>Ask Stockroom to show your company usage.</Notice>}
    <button style={{ minHeight: 44 }} disabled={!isConnected} onClick={() => void refresh()}>Refresh usage</button>
    {error ? <Notice kind="error">{error}</Notice> : null}
  </Shell>;
}
mount(<CompanyUsage />);
