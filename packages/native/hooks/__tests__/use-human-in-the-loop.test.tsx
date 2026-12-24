/**
 * @vitest-environment jsdom
 */
import React from "react";
import { render, cleanup, act, fireEvent } from "@testing-library/react";
import { useHumanInTheLoop } from "../use-human-in-the-loop";
import { useAjora } from "../../providers/AjoraProvider";

vi.mock("../../providers/AjoraProvider", () => ({
  useAjora: vi.fn(),
}));

const mockUseAjora = useAjora as ReturnType<typeof vi.fn>;

describe("useHumanInTheLoop", () => {
  let addToolMock: ReturnType<typeof vi.fn>;
  let removeToolMock: ReturnType<typeof vi.fn>;
  let getToolMock: ReturnType<typeof vi.fn>;
  let setRenderToolCallsMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    addToolMock = vi.fn();
    removeToolMock = vi.fn();
    getToolMock = vi.fn(() => undefined);
    setRenderToolCallsMock = vi.fn();

    mockUseAjora.mockReturnValue({
      ajora: {
        addTool: addToolMock,
        removeTool: removeToolMock,
        getTool: getToolMock,
        setRenderToolCalls: setRenderToolCallsMock,
        renderToolCalls: [],
      },
    });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  describe("tool registration", () => {
    it("registers a tool with a promise-based handler via useFrontendTool", () => {
      const RenderComp = (props: any) => <div>HITL</div>;

      const TestComponent: React.FC = () => {
        useHumanInTheLoop({
          name: "hitlTool",
          description: "Human approval",
          render: RenderComp,
        });
        return null;
      };

      render(<TestComponent />);

      expect(addToolMock).toHaveBeenCalledTimes(1);
      expect(addToolMock).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "hitlTool",
          description: "Human approval",
        }),
      );
    });

    it("registered handler creates a pending promise", async () => {
      const RenderComp = (props: any) => <div>HITL</div>;

      const TestComponent: React.FC = () => {
        useHumanInTheLoop({
          name: "pendingTool",
          description: "Waits for user",
          render: RenderComp,
        });
        return null;
      };

      render(<TestComponent />);

      // The handler that was registered should return a promise
      const registeredTool = addToolMock.mock.calls[0][0];
      expect(registeredTool.handler).toBeDefined();

      // Calling the handler should return a promise (won't resolve until respond is called)
      const handlerPromise = registeredTool.handler();
      expect(handlerPromise).toBeInstanceOf(Promise);
    });
  });

  describe("render registration", () => {
    it("registers a render function via setRenderToolCalls", () => {
      const RenderComp = (props: any) => <div>Rendered</div>;

      const TestComponent: React.FC = () => {
        useHumanInTheLoop({
          name: "renderHitl",
          description: "HITL with render",
          render: RenderComp,
        });
        return null;
      };

      render(<TestComponent />);

      expect(setRenderToolCallsMock).toHaveBeenCalled();
      const renderToolCalls = setRenderToolCallsMock.mock.calls[0][0];
      expect(renderToolCalls).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "renderHitl" }),
        ]),
      );
    });
  });

  describe("cleanup on unmount", () => {
    it("removes tool and renderer on unmount", () => {
      const RenderComp = (props: any) => <div>HITL</div>;

      const TestComponent: React.FC = () => {
        useHumanInTheLoop({
          name: "cleanupHitl",
          description: "Cleanup test",
          render: RenderComp,
        });
        return null;
      };

      const { unmount } = render(<TestComponent />);

      expect(addToolMock).toHaveBeenCalledTimes(1);

      unmount();

      // Tool removal via useFrontendTool
      expect(removeToolMock).toHaveBeenCalledWith("cleanupHitl", undefined);

      // Renderer removal via the useEffect cleanup in useHumanInTheLoop
      // setRenderToolCalls is called on unmount with the tool filtered out
      const lastCall =
        setRenderToolCallsMock.mock.calls[
          setRenderToolCallsMock.mock.calls.length - 1
        ];
      expect(lastCall).toBeDefined();
      const filtered = lastCall[0] as any[];
      expect(
        filtered.find((rc: any) => rc.name === "cleanupHitl"),
      ).toBeUndefined();
    });
  });

  describe("answering", () => {
    const CANCELLED = /did not answer.*do not assume/i;
    const Card = ({ respond }: any) => (
      <button onClick={() => respond("approved")}>approve</button>
    );
    const Host: React.FC = () => {
      useHumanInTheLoop({ name: "approve", description: "", render: Card });
      return null;
    };
    const registered = () => addToolMock.mock.lastCall![0];
    const start = (id: string, signal?: AbortSignal): Promise<unknown> =>
      registered().handler(
        {},
        { id },
        { signal: signal ?? new AbortController().signal },
      );
    const cardFor = (toolCallId?: string) => {
      const Rendered = registered().render;
      return render(
        <Rendered
          name="approve"
          args={{}}
          status="executing"
          result={undefined}
          toolCallId={toolCallId}
        />,
      );
    };
    const isSettled = async (promise: Promise<unknown>) => {
      const open = Symbol("open");
      await act(async () => {});
      return (await Promise.race([promise, Promise.resolve(open)])) !== open;
    };

    it("answers the call its card was rendered for", async () => {
      render(<Host />);
      const first = start("call-1");
      const second = start("call-2");

      fireEvent.click(cardFor("call-1").getByText("approve"));

      await expect(first).resolves.toBe("approved");
      expect(await isSettled(second)).toBe(false);
    });

    it("answers the latest call from a card without an id", async () => {
      render(<Host />);
      const call = start("call-1");

      fireEvent.click(cardFor().getByText("approve"));

      await expect(call).resolves.toBe("approved");
    });

    it("tells the model nobody answered when the run is stopped", async () => {
      render(<Host />);
      const controller = new AbortController();
      const stopped = start("call-1", controller.signal);
      const other = start("call-2");

      controller.abort();

      await expect(stopped).resolves.toMatch(CANCELLED);
      expect(await isSettled(other)).toBe(false);
      await expect(start("call-3", controller.signal)).resolves.toMatch(
        CANCELLED,
      );
    });

    it("settles unanswered calls when the hook unmounts", async () => {
      const { unmount } = render(<Host />);
      const call = start("call-1");

      unmount();

      await expect(call).resolves.toMatch(CANCELLED);
    });

    it("keeps waiting when only the card unmounts and mounts again", async () => {
      render(<Host />);
      const call = start("call-1");
      cardFor("call-1").unmount();
      expect(await isSettled(call)).toBe(false);

      fireEvent.click(cardFor("call-1").getByText("approve"));

      await expect(call).resolves.toBe("approved");
    });

    it("keeps waiting through StrictMode's effect replay", async () => {
      // A call already pending while effects replay, as with a tool that
      // starts as soon as it is registered.
      let call: Promise<unknown> | undefined;
      addToolMock.mockImplementation((tool: any) => {
        call ??= tool.handler({}, { id: "call-1" });
      });
      render(
        <React.StrictMode>
          <Host />
        </React.StrictMode>,
      );

      expect(await isSettled(call!)).toBe(false);
      fireEvent.click(cardFor("call-1").getByText("approve"));
      await expect(call).resolves.toBe("approved");
    });
  });

  describe("agent-scoped HITL", () => {
    it("registers tool with agentId", () => {
      const RenderComp = (props: any) => <div>Agent HITL</div>;

      const TestComponent: React.FC = () => {
        useHumanInTheLoop({
          name: "agentHitl",
          description: "Agent-scoped HITL",
          agentId: "myAgent",
          render: RenderComp,
        });
        return null;
      };

      render(<TestComponent />);

      expect(addToolMock).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "agentHitl",
          agentId: "myAgent",
        }),
      );
    });

    it("removes agent-scoped tool on unmount", () => {
      const RenderComp = (props: any) => <div>Agent HITL</div>;

      const TestComponent: React.FC = () => {
        useHumanInTheLoop({
          name: "agentHitl",
          description: "Agent-scoped HITL",
          agentId: "myAgent",
          render: RenderComp,
        });
        return null;
      };

      const { unmount } = render(<TestComponent />);
      unmount();

      expect(removeToolMock).toHaveBeenCalledWith("agentHitl", "myAgent");
    });
  });
});
