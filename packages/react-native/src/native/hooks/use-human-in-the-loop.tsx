import { useFrontendTool } from "./use-frontend-tool";
import { useEffect, useMemo, useRef } from "react";
import {
  createHumanInTheLoopRenderer,
  createHumanRequests,
  type HumanRequests,
} from "../lib/human-in-the-loop";
import { useAjora } from "../providers/AjoraProvider";
import {
  ReactFrontendTool,
  ReactHumanInTheLoop,
  ReactToolCallRenderer,
} from "../types";

export function useHumanInTheLoop<
  T extends Record<string, unknown> = Record<string, unknown>,
>(tool: ReactHumanInTheLoop<T>, deps?: ReadonlyArray<unknown>) {
  const { ajora } = useAjora();
  const requestsRef = useRef<HumanRequests | null>(null);
  const requests = (requestsRef.current ??= createHumanRequests());

  const isMountedRef = useRef(false);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      // StrictMode runs this cleanup and then the effect again straight away;
      // only a real unmount is still unmounted a microtask later.
      queueMicrotask(() => {
        if (isMountedRef.current) return;
        requests.cancelAll();
      });
    };
  }, [requests]);

  const render = useMemo(
    () =>
      createHumanInTheLoopRenderer<T>(
        {
          name: tool.name,
          description: tool.description,
          render: tool.render,
        },
        requests,
      ),
    [requests, tool.render, tool.name, tool.description],
  );

  const frontendTool: ReactFrontendTool<T> = {
    ...tool,
    handler: requests.handler,
    waitsForUser: true,
    render,
  };

  useFrontendTool(frontendTool, deps);

  // Human-in-the-loop tools should remove their renderer on unmount
  // since they can't respond to user interactions anymore
  useEffect(() => {
    return () => {
      const keyOf = (rc: ReactToolCallRenderer<any>) =>
        `${rc.agentId ?? ""}:${rc.name}`;
      const currentRenderToolCalls =
        ajora.renderToolCalls as ReactToolCallRenderer<any>[];
      const filtered = currentRenderToolCalls.filter(
        (rc) =>
          keyOf(rc) !==
          keyOf({ name: tool.name, agentId: tool.agentId } as any),
      );
      ajora.setRenderToolCalls(filtered);
    };
  }, [ajora, tool.name, tool.agentId]);
}
