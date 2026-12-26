import React from "react";
import type { ToolCall } from "../../ag-ui";
import type { FrontendToolContext } from "../../core";
import type { ReactHumanInTheLoop, ReactToolCallRenderer } from "../types";

/**
 * Tool result for a request that ended without an answer. Worded for the
 * model, which must not read silence as approval or refusal.
 */
const CANCELLED_RESULT =
  "The user did not answer this request: it was cancelled before they responded. Do not assume that they approved or declined it.";

export interface HumanRequests {
  /** Tool handler that waits for the user's answer to this call. */
  handler: (
    args: unknown,
    toolCall?: ToolCall,
    context?: FrontendToolContext,
  ) => Promise<unknown>;
  /** Answer a call; without an id, the latest one. */
  respond: (toolCallId: string | undefined, result: unknown) => void;
  cancelAll: () => void;
}

/**
 * The unanswered requests of one human-in-the-loop tool. They must not belong
 * to the rendered card, which list virtualization may unmount and mount again.
 */
export function createHumanRequests(): HumanRequests {
  const pending = new Map<string, (result: unknown) => void>();

  return {
    handler: async (_args, toolCall, context) => {
      const id = toolCall?.id ?? "";
      const signal = context?.signal;
      if (signal?.aborted) return CANCELLED_RESULT;

      pending.get(id)?.(CANCELLED_RESULT);
      return new Promise<unknown>((resolve) => {
        const cancel = () => settle(CANCELLED_RESULT);
        const settle = (result: unknown) => {
          if (pending.get(id) === settle) pending.delete(id);
          signal?.removeEventListener("abort", cancel);
          resolve(result);
        };
        pending.set(id, settle);
        signal?.addEventListener("abort", cancel);
      });
    },
    respond: (toolCallId, result) => {
      const settle =
        toolCallId !== undefined
          ? pending.get(toolCallId)
          : [...pending.values()].pop();
      settle?.(result);
    },
    cancelAll: () => {
      for (const settle of [...pending.values()]) settle(CANCELLED_RESULT);
    },
  };
}

/** Wrap a tool's card so that it gets `respond` while its call is waiting. */
export function createHumanInTheLoopRenderer<T extends Record<string, unknown>>(
  tool: Pick<ReactHumanInTheLoop<T>, "name" | "description" | "render">,
  requests: HumanRequests,
): ReactToolCallRenderer<T>["render"] {
  const ToolComponent = tool.render as React.ComponentType<any>;
  return function HumanInTheLoopCard(props) {
    return (
      <ToolComponent
        {...props}
        name={tool.name}
        description={tool.description || ""}
        respond={
          props.status === "executing"
            ? async (result: unknown) =>
                requests.respond(props.toolCallId, result)
            : undefined
        }
      />
    );
  };
}
