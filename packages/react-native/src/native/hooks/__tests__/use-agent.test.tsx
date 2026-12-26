/**
 * @vitest-environment jsdom
 */
import React from "react";
import { act, render, cleanup } from "@testing-library/react";
import { useAgent, UseAgentUpdate } from "../use-agent";
import { useAjora } from "../../providers/AjoraProvider";
import { AjoraCoreRuntimeConnectionStatus } from "../../../core";

vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("../../providers/AjoraProvider", () => ({
  useAjora: vi.fn(),
}));

// Mock expo-haptics so the dynamic require doesn't blow up in jsdom
vi.mock("expo-haptics", () => ({
  impactAsync: vi.fn(),
  ImpactFeedbackStyle: { Light: "light" },
}));

const mockUseAjora = useAjora as ReturnType<typeof vi.fn>;

describe("useAgent", () => {
  let subscribeMock: ReturnType<typeof vi.fn>;
  let unsubscribeMock: ReturnType<typeof vi.fn>;
  let getAgentMock: ReturnType<typeof vi.fn>;

  const fakeAgent = {
    agentId: "test-agent",
    messages: [],
    isRunning: false,
    subscribe: vi.fn((_handlers: any) => {
      return { unsubscribe: unsubscribeMock };
    }),
  };

  beforeEach(() => {
    unsubscribeMock = vi.fn();
    subscribeMock = vi.fn();
    getAgentMock = vi.fn(() => fakeAgent);

    mockUseAjora.mockReturnValue({
      ajora: {
        getAgent: getAgentMock,
        agents: { "test-agent": fakeAgent },
        runtimeConnectionStatus: AjoraCoreRuntimeConnectionStatus.Connected,
        runtimeUrl: undefined,
        runtimeTransport: undefined,
        headers: {},
        subscribe: subscribeMock,
      },
    });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  let hookResult: ReturnType<typeof useAgent>;

  const TestComponent: React.FC<{
    agentId?: string;
    updates?: UseAgentUpdate[];
  }> = ({ agentId, updates }) => {
    hookResult = useAgent({ agentId, updates });
    return null;
  };

  describe("agent resolution", () => {
    it("returns existing agent when found", () => {
      render(<TestComponent agentId="test-agent" />);

      expect(getAgentMock).toHaveBeenCalledWith("test-agent");
      expect(hookResult.agent).toBe(fakeAgent);
    });

    it("uses DEFAULT_AGENT_ID when no agentId provided", () => {
      render(<TestComponent />);

      expect(getAgentMock).toHaveBeenCalledWith("default");
    });

    it("throws when agent not found and no runtime configured", () => {
      getAgentMock.mockReturnValue(undefined);
      mockUseAjora.mockReturnValue({
        ajora: {
          getAgent: getAgentMock,
          agents: {},
          runtimeConnectionStatus: AjoraCoreRuntimeConnectionStatus.Connected,
          runtimeUrl: undefined,
          runtimeTransport: undefined,
          headers: {},
          subscribe: subscribeMock,
        },
      });

      let caughtError: Error | null = null;

      class ErrorCatcher extends React.Component<
        { children: React.ReactNode },
        { hasError: boolean }
      > {
        state = { hasError: false };
        static getDerivedStateFromError(error: Error) {
          caughtError = error;
          return { hasError: true };
        }
        render() {
          return this.state.hasError ? null : this.props.children;
        }
      }

      // Suppress ALL error output from this render:
      // 1. console.error — React's own "The above error occurred…" messages
      // 2. stderr — jsdom's virtualConsole prints the invokeGuardedCallbackDev
      //    fake-event error via process.stderr before any JS handler runs
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const origStderrWrite = process.stderr.write;
      process.stderr.write = (() => true) as typeof process.stderr.write;

      render(
        <ErrorCatcher>
          <TestComponent agentId="unknown" />
        </ErrorCatcher>,
      );

      process.stderr.write = origStderrWrite;
      errorSpy.mockRestore();

      expect(caughtError).not.toBeNull();
      expect(caughtError!.message).toMatch(/Agent 'unknown' not found/);
    });

    it("creates provisional agent when runtime is connecting", () => {
      getAgentMock.mockReturnValue(undefined);
      mockUseAjora.mockReturnValue({
        ajora: {
          getAgent: getAgentMock,
          agents: {},
          runtimeConnectionStatus:
            AjoraCoreRuntimeConnectionStatus.Connecting,
          runtimeUrl: "https://example.com/runtime",
          runtimeTransport: undefined,
          headers: {},
          subscribe: subscribeMock,
        },
      });

      render(<TestComponent agentId="pending-agent" />);

      // Should not throw — returns a provisional agent
      expect(hookResult.agent).toBeDefined();
      expect(hookResult.agent.agentId).toBe("pending-agent");
    });
  });

  describe("subscriptions", () => {
    it("subscribes to all updates by default", () => {
      render(<TestComponent agentId="test-agent" />);

      expect(fakeAgent.subscribe).toHaveBeenCalled();
      const handlers = fakeAgent.subscribe.mock.calls[0][0];
      expect(handlers.onMessagesChanged).toBeDefined();
      expect(handlers.onStateChanged).toBeDefined();
      expect(handlers.onRunInitialized).toBeDefined();
      expect(handlers.onRunFinalized).toBeDefined();
      expect(handlers.onRunFailed).toBeDefined();
    });

    it("only draws again for the specified updates", () => {
      let draws = 0;
      const Probe = () => {
        draws += 1;
        useAgent({
          agentId: "test-agent",
          updates: [UseAgentUpdate.OnRunStatusChanged],
        });
        return null;
      };
      render(<Probe />);
      const handlers = fakeAgent.subscribe.mock.calls[0][0];
      act(() => handlers.onStateChanged());
      expect(draws).toBe(1);
      act(() => handlers.onRunInitialized());
      expect(draws).toBe(2);
    });

    it("listens to an agent once for all components", () => {
      render(
        <>
          <TestComponent agentId="test-agent" />
          <TestComponent agentId="test-agent" />
        </>,
      );
      expect(fakeAgent.subscribe).toHaveBeenCalledTimes(1);
    });

    it("does not subscribe when updates is empty array", () => {
      render(<TestComponent agentId="test-agent" updates={[]} />);

      expect(fakeAgent.subscribe).not.toHaveBeenCalled();
    });

    it("unsubscribes on unmount", () => {
      const { unmount } = render(<TestComponent agentId="test-agent" />);

      expect(fakeAgent.subscribe).toHaveBeenCalledTimes(1);

      unmount();

      expect(unsubscribeMock).toHaveBeenCalledTimes(1);
    });
  });
});
