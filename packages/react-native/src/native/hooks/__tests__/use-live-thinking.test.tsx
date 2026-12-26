/**
 * @vitest-environment jsdom
 */
import React from "react";
import { render, cleanup, act, waitFor } from "@testing-library/react";
import { useLiveThinking } from "../use-live-thinking";
import { useAjora } from "../../providers/AjoraProvider";
import { AjoraCoreRuntimeConnectionStatus } from "../../../core";
import type { AgentSubscriber } from "../../../ag-ui";

vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("../../providers/AjoraProvider", () => ({
  useAjora: vi.fn(),
}));

vi.mock("expo-haptics", () => ({
  impactAsync: vi.fn(),
  ImpactFeedbackStyle: { Light: "light" },
}));

const mockUseAjora = useAjora as ReturnType<typeof vi.fn>;

function createMockAgent() {
  const subscribers: AgentSubscriber[] = [];
  const fakeAgent = {
    agentId: "default",
    messages: [] as any[],
    isRunning: false,
    subscribe: vi.fn((handlers: AgentSubscriber) => {
      subscribers.push(handlers);
      return { unsubscribe: () => {} };
    }),
    show(...messages: any[]) {
      fakeAgent.messages = messages;
      for (const s of subscribers) s.onMessagesChanged?.({ messages } as any);
    },
  };
  return fakeAgent;
}

describe("useLiveThinking", () => {
  let agent: ReturnType<typeof createMockAgent>;
  let renderedState: any;

  const TestComponent: React.FC = () => {
    renderedState = useLiveThinking();
    return null;
  };

  beforeEach(() => {
    agent = createMockAgent();
    mockUseAjora.mockReturnValue({
      ajora: {
        getAgent: vi.fn(() => agent),
        agents: { default: agent },
        runtimeConnectionStatus: AjoraCoreRuntimeConnectionStatus.Connected,
        runtimeUrl: undefined,
        runtimeTransport: undefined,
        headers: {},
        subscribe: vi.fn(),
      },
    });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  const thought = (content: string, metadata: object) => ({
    id: "r",
    role: "reasoning",
    content,
    metadata,
  });

  it("shows what the agent thinks until its answer starts", async () => {
    render(<TestComponent />);
    expect(renderedState).toEqual({ text: "", isActive: false });

    agent.isRunning = true;
    act(() => agent.show(thought("", { title: "Plan", startedAt: 1 })));
    expect(renderedState).toEqual({ title: "Plan", text: "", isActive: true });

    act(() => agent.show(thought("hi", { title: "Plan", startedAt: 1 })));
    await waitFor(() =>
      expect(renderedState).toMatchObject({ text: "hi", isActive: true }),
    );

    const done = thought("hi", { title: "Plan", startedAt: 1, endedAt: 2 });
    act(() => agent.show(done));
    await waitFor(() =>
      expect(renderedState).toMatchObject({ text: "hi", isActive: false }),
    );

    act(() => agent.show(done, { id: "x", role: "assistant", content: "" }));
    await waitFor(() =>
      expect(renderedState).toEqual({ text: "", isActive: false }),
    );
  });

  it("shows nothing when the run ended while the agent was thinking", () => {
    agent.messages = [thought("hi", { startedAt: 1 })];
    render(<TestComponent />);
    expect(renderedState).toEqual({ text: "", isActive: false });
  });
});
