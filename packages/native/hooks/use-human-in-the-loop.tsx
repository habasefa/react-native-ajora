import { useFrontendTool } from "./use-frontend-tool";
import { useCallback, useRef, useEffect } from "react";
import React from "react";
import type { ToolCall } from "@ag-ui/core";
import type { FrontendToolContext } from "../../core";
import { useAjora } from "../providers/AjoraProvider";
import {
  ReactFrontendTool,
  ReactHumanInTheLoop,
  ReactToolCallRenderer,
} from "../types";

/**
 * Tool result for a request that ended without an answer. Worded for the
 * model, which must not read silence as approval or refusal.
 */
const HUMAN_IN_THE_LOOP_CANCELLED_RESULT =
  "The user did not answer this request: it was cancelled before they responded. Do not assume that they approved or declined it.";

export function useHumanInTheLoop<
  T extends Record<string, unknown> = Record<string, unknown>,
>(tool: ReactHumanInTheLoop<T>, deps?: ReadonlyArray<unknown>) {
  const { ajora } = useAjora();
  // Unanswered requests by tool call id. They belong to this hook, not to the
  // rendered card, which list virtualization may unmount and mount again.
  const pendingRef = useRef(new Map<string, (result: unknown) => void>());

  const handler = useCallback(
    async (_args: T, toolCall?: ToolCall, context?: FrontendToolContext) => {
      const pending = pendingRef.current;
      const id = toolCall?.id ?? "";
      const signal = context?.signal;
      if (signal?.aborted) return HUMAN_IN_THE_LOOP_CANCELLED_RESULT;

      pending.get(id)?.(HUMAN_IN_THE_LOOP_CANCELLED_RESULT);
      return new Promise<unknown>((resolve) => {
        const cancel = () => settle(HUMAN_IN_THE_LOOP_CANCELLED_RESULT);
        const settle = (result: unknown) => {
          if (pending.get(id) === settle) pending.delete(id);
          signal?.removeEventListener("abort", cancel);
          resolve(result);
        };
        pending.set(id, settle);
        signal?.addEventListener("abort", cancel);
      });
    },
    [],
  );

  const isMountedRef = useRef(false);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      // StrictMode runs this cleanup and then the effect again straight away;
      // only a real unmount is still unmounted a microtask later.
      queueMicrotask(() => {
        if (isMountedRef.current) return;
        for (const settle of [...pendingRef.current.values()]) {
          settle(HUMAN_IN_THE_LOOP_CANCELLED_RESULT);
        }
      });
    };
  }, []);

  const RenderComponent: ReactToolCallRenderer<T>["render"] = useCallback(
    (props) => {
      const ToolComponent = tool.render;

      // Enhance props based on current status
      if (props.status === "inProgress") {
        const enhancedProps = {
          ...props,
          name: tool.name,
          description: tool.description || "",
          respond: undefined,
        };
        return React.createElement(ToolComponent, enhancedProps);
      } else if (props.status === "executing") {
        const enhancedProps = {
          ...props,
          name: tool.name,
          description: tool.description || "",
          respond: async (result: unknown) => {
            const pending = pendingRef.current;
            // Renderers called without an id can only mean the latest request.
            const settle =
              props.toolCallId !== undefined
                ? pending.get(props.toolCallId)
                : [...pending.values()].pop();
            settle?.(result);
          },
        };
        return React.createElement(ToolComponent, enhancedProps);
      } else if (props.status === "complete") {
        const enhancedProps = {
          ...props,
          name: tool.name,
          description: tool.description || "",
          respond: undefined,
        };
        return React.createElement(ToolComponent, enhancedProps);
      }

      // Fallback - just render with original props
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return React.createElement(ToolComponent, props as any);
    },
    [tool.render, tool.name, tool.description],
  );

  const frontendTool: ReactFrontendTool<T> = {
    ...tool,
    handler,
    render: RenderComponent,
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
