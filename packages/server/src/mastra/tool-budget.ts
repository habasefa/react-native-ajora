export const DEFAULT_MAX_STEPS = 8;

interface StepContentPart {
  type?: unknown;
  toolName?: unknown;
  output?: unknown;
}

interface CompletedStep {
  content?: unknown;
}

interface PrepareStepArgs {
  stepNumber?: number;
  steps?: CompletedStep[];
}

function failedToolName(step: CompletedStep): string | null {
  if (!Array.isArray(step.content)) return null;

  for (const rawPart of step.content) {
    if (!rawPart || typeof rawPart !== "object") continue;
    const part = rawPart as StepContentPart;
    if (typeof part.toolName !== "string") continue;

    if (part.type === "tool-error") return part.toolName;
    if (part.type !== "tool-result") continue;

    const output =
      part.output && typeof part.output === "object"
        ? (part.output as Record<string, unknown>)
        : null;
    if (
      output &&
      (output.ok === false ||
        output.error === true ||
        (typeof output.error === "string" && output.error.length > 0))
    ) {
      return part.toolName;
    }
  }

  return null;
}

function hasRepeatedToolFailure(steps: CompletedStep[]): boolean {
  const failures = new Map<string, number>();
  for (const step of steps) {
    const toolName = failedToolName(step);
    if (!toolName) continue;
    const count = (failures.get(toolName) ?? 0) + 1;
    if (count >= 2) return true;
    failures.set(toolName, count);
  }
  return false;
}

/**
 * Disable tools on the final model step, and earlier after the same tool has
 * failed twice. This forces the model to synthesize a visible answer instead
 * of silently exhausting the loop on tool calls.
 */
export function createToolBudgetPrepareStep(
  maxSteps = DEFAULT_MAX_STEPS,
  toolStepLimit = maxSteps - 1,
) {
  if (!Number.isInteger(maxSteps) || maxSteps < 1) {
    throw new Error("maxSteps must be a whole number of at least 1");
  }
  const boundedToolSteps = Math.max(1, Math.min(toolStepLimit, maxSteps - 1));
  return ({ stepNumber = 0, steps = [] }: PrepareStepArgs) => {
    if (
      stepNumber >= boundedToolSteps ||
      stepNumber >= maxSteps - 1 ||
      hasRepeatedToolFailure(steps)
    ) {
      return {
        activeTools: [],
        toolChoice: "none" as const,
      };
    }
    return undefined;
  };
}
