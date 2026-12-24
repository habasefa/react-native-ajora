import { z } from "zod";
import { ToolCallStatus } from "../../core";

export interface ReactToolCallRenderer<T> {
  name: string;
  args: z.ZodSchema<T>;
  /**
   * Optional agent ID to constrain this tool renderer to a specific agent.
   * If specified, this renderer will only be used for the specified agent.
   */
  agentId?: string;
  render: React.ComponentType<
    | {
        name: string;
        toolCallId?: string;
        args: Partial<T>;
        status: ToolCallStatus.InProgress;
        result: undefined;
      }
    | {
        name: string;
        toolCallId?: string;
        args: T;
        status: ToolCallStatus.Executing;
        result: undefined;
      }
    | {
        name: string;
        toolCallId?: string;
        args: T;
        status: ToolCallStatus.Complete;
        result: string;
      }
  >;
}
