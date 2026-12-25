import { describe, expect, it } from "vitest";
import { DEFAULT_MAX_STEPS, createToolBudgetPrepareStep } from "./tool-budget";

const failedResult = (toolName: string) => ({
  content: [
    {
      type: "tool-result",
      toolName,
      output: { ok: false, error: "failed" },
    },
  ],
});

const successfulResult = (toolName: string) => ({
  content: [
    {
      type: "tool-result",
      toolName,
      output: { ok: true, results: [] },
    },
  ],
});

describe("tool-step budget", () => {
  it("keeps only the last step for the answer by default", () => {
    const prepare = createToolBudgetPrepareStep();
    expect(prepare({ stepNumber: DEFAULT_MAX_STEPS - 2 })).toBeUndefined();
    expect(prepare({ stepNumber: DEFAULT_MAX_STEPS - 1 })).toEqual({
      activeTools: [],
      toolChoice: "none",
    });
  });

  it("can stop offering tools earlier", () => {
    const prepare = createToolBudgetPrepareStep(8, 4);
    expect(prepare({ stepNumber: 3, steps: [] })).toBeUndefined();
    expect(prepare({ stepNumber: 4, steps: [] })).toEqual({
      activeTools: [],
      toolChoice: "none",
    });
  });

  it("never lets the tool limit consume the final allowed step", () => {
    const prepare = createToolBudgetPrepareStep(3, 8);
    expect(prepare({ stepNumber: 1, steps: [] })).toBeUndefined();
    expect(prepare({ stepNumber: 2, steps: [] })).toEqual({
      activeTools: [],
      toolChoice: "none",
    });
  });

  it.each([0, -1, 8.5, NaN])("rejects maxSteps %p", (maxSteps) => {
    expect(() => createToolBudgetPrepareStep(maxSteps)).toThrow("maxSteps");
  });

  it("disables tools on the final model step", () => {
    const prepare = createToolBudgetPrepareStep(8, 7);
    expect(prepare({ stepNumber: 6, steps: [] })).toBeUndefined();
    expect(prepare({ stepNumber: 7, steps: [] })).toEqual({
      activeTools: [],
      toolChoice: "none",
    });
  });

  it("forces an answer after the same tool fails twice", () => {
    const prepare = createToolBudgetPrepareStep(8, 4);
    expect(
      prepare({
        stepNumber: 2,
        steps: [failedResult("search")],
      }),
    ).toBeUndefined();
    expect(
      prepare({
        stepNumber: 3,
        steps: [failedResult("search"), failedResult("search")],
      }),
    ).toEqual({
      activeTools: [],
      toolChoice: "none",
    });
  });

  it("does not suppress tools after successful calls", () => {
    const prepare = createToolBudgetPrepareStep(8, 4);
    expect(
      prepare({
        stepNumber: 2,
        steps: [successfulResult("ragTool"), successfulResult("search")],
      }),
    ).toBeUndefined();
  });
});
