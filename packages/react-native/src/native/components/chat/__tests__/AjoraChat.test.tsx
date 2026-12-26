/**
 * @vitest-environment jsdom
 */
import React from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  HttpAgent,
} from "../../../../ag-ui";
import { delay, Observable, of, Subject } from "rxjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", async () => (await import("./native-mocks")).reactNative);
vi.mock("@shopify/flash-list", async () => (await import("./native-mocks")).flashList);
vi.mock("@gorhom/bottom-sheet", async () => (await import("./native-mocks")).bottomSheet);
vi.mock("react-native-reanimated", async () => (await import("./native-mocks")).reanimated);
vi.mock("react-native-keyboard-controller", async () => (await import("./native-mocks")).keyboardController);
vi.mock("react-native-gesture-handler", async () => (await import("./native-mocks")).gestureHandler);
vi.mock("react-native-safe-area-context", async () => (await import("./native-mocks")).safeArea);
vi.mock("react-native-controlled-mentions", async () => (await import("./native-mocks")).mentions);
vi.mock("@react-native-vector-icons/ionicons/static", async () => (await import("./native-mocks")).icon);
vi.mock("react-native-lightbox-v2", () => ({ default: ({ children }: any) => children }));
const impactAsync = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../../../lib/optional-haptics", () => ({
  haptics: { impactAsync, ImpactFeedbackStyle: { Light: "light" } },
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: vi.fn() }));
vi.mock("../AjoraChatEmptyState", () => ({
  default: () => <div data-testid="empty-state" />,
}));
vi.mock("../AjoraChatThinkingIndicator", () => ({ default: () => null }));
vi.mock("../AjoraChatSuggestionView", () => ({
  default: ({ suggestions }: any) =>
    suggestions.map((s: any) => <i key={s.title}>{s.title}</i>),
}));
vi.mock("../AjoraMentionSuggestions", () => ({
  AjoraMentionSuggestions: () => null,
}));
vi.mock("../../../../markdown/RichText", () => ({
  default: ({ text, onLinkPress, selectable }: any) => (
    <span
      data-selectable={String(selectable)}
      onClick={() => onLinkPress?.("myapp://orders/1")}
    >
      {text}
    </span>
  ),
}));

const pick = vi.hoisted(() => ({
  files: [] as any[],
  deniedPermission: undefined as "camera" | "photos" | undefined,
}));
vi.mock("../../../lib/fileSystem", () => ({
  handleAttachmentSelection: async () => ({
    success: !pick.deniedPermission,
    deniedPermission: pick.deniedPermission,
    attachments: pick.files,
  }),
}));

import { BottomSheetModalProvider } from "@gorhom/bottom-sheet";
import { AjoraChat, type AjoraChatProps } from "../AjoraChat";
import { AjoraChatInput } from "../AjoraChatInput";
import { Keyboard, Linking } from "react-native";
import AjoraChatErrorMessage from "../AjoraChatErrorMessage";
import AjoraChatView from "../AjoraChatView";
import { ReconnectingNotice } from "../ReconnectingNotice";
import { WildcardToolCallRender } from "../WildcardToolCallRender";
import { AjoraPopup } from "../AjoraPopup";
import { AjoraChatUserMessage } from "../AjoraChatUserMessage";
import * as Clipboard from "expo-clipboard";
import { z } from "zod";
import { AjoraError } from "../../../../shared";
import { AjoraCore } from "../../../../core";
import { useHumanInTheLoop } from "../../../hooks/use-human-in-the-loop";
import { AjoraProvider, type AjoraProviderProps } from "../../../providers/AjoraProvider";

type RunScript = (input: any) => Observable<BaseEvent>;

class ScriptedAgent extends AbstractAgent {
  script: RunScript = () => new Subject<BaseEvent>();
  inputs: any[] = [];
  live?: () => Observable<BaseEvent>;

  protected connect(input: any) {
    return this.live ? this.live() : super.connect(input);
  }

  run(input: any) {
    this.inputs.push(input);
    return this.script(input);
  }
}

const failBeforeStart: RunScript = () =>
  new Observable((subscriber) => subscriber.error(new Error("offline")));

let agent: ScriptedAgent;
let agents: Record<string, AbstractAgent>;

const message = (id: string, role: string, content: string) =>
  ({ id, role, content }) as any;

const App = ({
  provider,
  Chat = AjoraChat,
  ...props
}: AjoraChatProps & {
  provider?: Partial<AjoraProviderProps>;
  Chat?: React.ComponentType<any>;
}) => (
  <AjoraProvider agents__unsafe_dev_only={agents} {...provider}>
    <Chat agentId="default" threadId="thread-1" {...props} />
  </AjoraProvider>
);

async function renderChat(ui: React.ReactElement) {
  const result = render(ui);
  await act(async () => {});
  return result;
}

const input = () =>
  screen.getByTestId("ajora-chat-input-text-input") as unknown as {
    value: string;
  };
const type = (text: string) =>
  fireEvent.change(input() as any, { target: { value: text } });
const pressSend = async () => {
  await act(async () => {
    fireEvent.click(screen.getByLabelText("Send message"));
  });
};

beforeEach(() => {
  agent = new ScriptedAgent({ agentId: "default", threadId: "thread-1" });
  agents = { default: agent };
  pick.files = [];
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("bottom sheets", () => {
  const longPress = (text: string) =>
    fireEvent.contextMenu(screen.getByText(text));

  it("renders without a BottomSheetModalProvider in the app", async () => {
    agent.messages = [message("u1", "user", "hello")];
    await renderChat(<App />);

    longPress("hello");

    expect(screen.getByText("Message Options")).toBeTruthy();
  });

  it("keeps using the app's own provider when there is one", async () => {
    agent.messages = [message("u1", "user", "hello")];
    await renderChat(
      <BottomSheetModalProvider>
        <App />
      </BottomSheetModalProvider>,
    );

    expect(screen.getAllByTestId("sheet-provider")).toHaveLength(1);
    longPress("hello");
    expect(screen.getAllByTestId("open-sheet")).toHaveLength(1);
  });

  it("hosts the message options inside the popup, not behind it", async () => {
    agent.messages = [message("u1", "user", "hello")];
    await renderChat(<App Chat={AjoraPopup} />);

    longPress("hello");

    const host = screen.getByTestId("open-sheet") as any;
    const chatHost = (screen.getByTestId("ajora-chat-input") as any).closest(
      "[data-testid=sheet-provider]",
    );
    expect(host.getAttribute("data-host")).toBe(chatHost.id);
  });

  it("still shows message options with a chat view that is not AjoraChatView", async () => {
    agent.messages = [message("u1", "user", "hello")];
    const CustomView = ({ messages, onMessageLongPress }: any) => (
      <button onClick={() => onMessageLongPress(messages[0])}>options</button>
    );
    await renderChat(<App chatView={CustomView as any} />);

    fireEvent.click(screen.getByText("options"));

    expect(screen.getByText("Message Options")).toBeTruthy();
  });
});

describe("message view slots", () => {
  beforeEach(() => {
    agent.messages = [
      message("u1", "user", "question"),
      message("a1", "assistant", "answer"),
    ];
  });

  it("renders component slots given through messageView", async () => {
    await renderChat(
      <App
        messageView={{
          assistantMessage: ({ message: m }: any) => <b>bot: {m.content}</b>,
          userMessage: ({ message: m }: any) => <b>me: {m.content}</b>,
        } as any}
      />,
    );

    expect(screen.getByText("bot: answer")).toBeTruthy();
    expect(screen.getByText("me: question")).toBeTruthy();
  });

  it("applies partial props given through messageView", async () => {
    const onThumbsUp = vi.fn();
    await renderChat(
      <App
        messageView={{
          assistantMessage: { onThumbsUp, showCopyButton: false },
        }}
      />,
    );

    fireEvent.click(screen.getByLabelText("Good response"));

    expect(onThumbsUp).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText("Copy")).toBeNull();
  });

  it("passes every link of an assistant message to the app's handler", async () => {
    const onLinkPress = vi.fn();
    await renderChat(
      <App messageView={{ assistantMessage: { onLinkPress } }} />,
    );

    fireEvent.click(screen.getByText("answer"));

    expect(onLinkPress).toHaveBeenCalledWith("myapp://orders/1");
  });

  it("uses the error and thinking slots given through messageView", async () => {
    agent.script = () => new Subject<BaseEvent>();
    await renderChat(
      <App
        messageView={{
          thinkingIndicator: () => <i>custom thinking</i>,
        } as any}
      />,
    );

    type("next");
    await pressSend();

    await waitFor(() => expect(screen.getByText("custom thinking")).toBeTruthy());
  });

  it("regenerates with the model that is selected now", async () => {
    const models: string[] = [];
    agent.script = (run) => {
      models.push(run.forwardedProps.model);
      return failBeforeStart(run);
    };
    const { rerender } = await renderChat(<App modelId="model-a" />);
    rerender(<App modelId="model-b" />);

    await act(async () => {
      fireEvent.click(screen.getByLabelText("Regenerate"));
    });

    expect(models).toEqual(["model-b"]);
  });

  it("keeps the thoughts and buttons of an answer when the next one starts", async () => {
    agent.messages = [
      message("u1", "user", "hello"),
      message("r1", "reasoning", "Hm"),
      message("a1", "assistant", "Hi"),
    ];
    const { rerender } = await renderChat(<App />);
    const expectComplete = () => {
      expect(screen.getByText("Thoughts")).toBeTruthy();
      expect(screen.getByLabelText("Regenerate")).toBeTruthy();
    };
    expectComplete();
    type("next");
    await pressSend();
    expect(screen.getByLabelText(/^Stop/)).toBeTruthy();
    expectComplete();
    // Whatever makes the answer draw again, such as another text renderer.
    rerender(<App textRenderer={({ content }: any) => <p>{content}</p>} />);
    expectComplete();
  });

  it("brings the earlier answer back when regenerating never started", async () => {
    agent.script = failBeforeStart;
    await renderChat(<App />);
    await act(async () => {
      fireEvent.click(screen.getByLabelText("Regenerate"));
    });
    expect(screen.getByText("answer")).toBeTruthy();
    expect(screen.getByLabelText("Regenerate")).toBeTruthy();

    agent.script = () => new Subject<BaseEvent>();
    await act(async () => {
      fireEvent.click(screen.getByText("Try again"));
    });
    expect(screen.queryByText("answer")).toBeNull();
    expect(agent.inputs.map(({ messages }) => messages.length)).toEqual([1, 1]);
  });

  it("tells an own error message what the failed request left", async () => {
    const errorMessage = (({ outcome }: any) => <i>{outcome}</i>) as any;
    const start = { type: EventType.RUN_STARTED, threadId: "thread-1", runId: "r" };
    const text = {
      type: EventType.TEXT_MESSAGE_CHUNK,
      messageId: "a2",
      role: "assistant",
      delta: "Half",
    };
    const failAfter = (...events: object[]) => {
      const run = new Subject<BaseEvent>();
      agent.script = () => run;
      return async () => {
        for (const event of events) await act(async () => run.next(event as any));
        await act(async () => run.error(new Error("failed")));
      };
    };
    await renderChat(<App errorMessage={errorMessage} />);

    agent.script = failBeforeStart;
    await act(async () => {
      fireEvent.click(screen.getByLabelText("Regenerate"));
    });
    expect(screen.getByText("answer-kept")).toBeTruthy();

    type("go");
    await pressSend();
    await screen.findByText("not-sent");

    let fail = failAfter(start);
    await pressSend();
    await fail();
    expect(screen.getByText("no-answer")).toBeTruthy();

    fail = failAfter(start, text);
    type("again");
    await pressSend();
    await fail();
    expect(screen.getByText("partial-answer")).toBeTruthy();
  });

  it("shows the indicator only while no text arrives", async () => {
    const stream = new Subject<BaseEvent>();
    agent.script = () => stream;
    await renderChat(
      <App thinkingIndicator={(() => <i>waiting</i>) as any} />,
    );
    const isShown = () => screen.queryByText("waiting") !== null;
    const say = (delta: string) =>
      act(async () => {
        stream.next({
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: "a2",
          delta,
        } as any);
        await vi.advanceTimersByTimeAsync(600);
      });
    expect(isShown()).toBe(false);
    type("go");
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await pressSend();
      expect(isShown()).toBe(true);
      await act(async () => {
        for (const event of [
          { type: EventType.RUN_STARTED, threadId: "thread-1", runId: "r" },
          {
            type: EventType.TEXT_MESSAGE_START,
            messageId: "a2",
            role: "assistant",
          },
        ]) {
          stream.next(event as any);
        }
      });
      expect(isShown()).toBe(true);
      await say("One");
      expect(isShown()).toBe(false);
      await say(" two");
      expect(isShown()).toBe(false);
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      expect(isShown()).toBe(true);
      await say(" three");
      expect(isShown()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not re-render finished rows for every streamed token", async () => {
    const stream = new Subject<BaseEvent>();
    agent.script = () => stream;
    const renders: string[] = [];
    const slots = {
      assistantMessage: ({ message: m }: any) => {
        renders.push(m.id);
        return <b>{m.content}</b>;
      },
    } as any;
    await renderChat(<App messageView={slots} />);
    type("next");
    await pressSend();
    const emit = (event: any) => act(async () => stream.next(event));
    await emit({ type: EventType.RUN_STARTED, threadId: "thread-1", runId: "r" });
    await emit({
      type: EventType.TEXT_MESSAGE_START,
      messageId: "a2",
      role: "assistant",
    });
    expect(renders).toContain("a1");
    renders.length = 0;

    for (const delta of ["one ", "two ", "three"]) {
      await emit({
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: "a2",
        delta,
      });
    }

    expect(await screen.findByText("one two three")).toBeTruthy();
    expect(renders).not.toContain("a1");
  });
});

describe("failed sends", () => {
  it("returns the text to the composer when the send never started", async () => {
    agent.script = failBeforeStart;
    const onSendError = vi.fn();
    await renderChat(<App onSendError={onSendError} />);

    type("my long question");
    await pressSend();

    await waitFor(() => expect(input().value).toBe("my long question"));
    expect(agent.messages).toEqual([]);
    expect(onSendError).toHaveBeenCalledTimes(1);
    // The library's text for users, not the message of the thrown error.
    expect(screen.getByText(/^Your message wasn't sent\./)).toBeTruthy();
    expect(screen.queryByText("offline")).toBeNull();
    // The composer holds the message, so Send is the retry.
    expect(screen.queryByText("Try again")).toBeNull();

    await pressSend();
    expect(agent.inputs[1].messages).toHaveLength(1);
  });

  it.each([
    ["camera", "Allow camera access in Settings to take a photo."],
    ["photos", "Allow photo access in Settings to choose a photo."],
  ] as const)("offers the settings when %s access is denied", async (permission, text) => {
    const openSettings = vi.spyOn(Linking, "openSettings");
    pick.deniedPermission = permission;
    try {
      await renderChat(<App provider={{ uploadAttachment: vi.fn() }} />);
      fireEvent.click(screen.getByLabelText("Add attachment"));
      await act(async () => {
        fireEvent.click(screen.getByLabelText("Files"));
      });

      expect(screen.getByText(text)).toBeTruthy();
      fireEvent.click(screen.getByLabelText("Open Settings"));
      expect(openSettings).toHaveBeenCalledTimes(1);
    } finally {
      pick.deniedPermission = undefined;
      openSettings.mockRestore();
    }
  });

  it("shows an app's own icon in the error message", () => {
    render(<AjoraChatErrorMessage error="Offline" icon={<b>logo</b>} />);
    expect(screen.getByText("logo")).toBeTruthy();
    expect(screen.getByText("Offline")).toBeTruthy();
  });

  it("returns uploaded attachments to the composer", async () => {
    agent.script = failBeforeStart;
    pick.files = [
      { id: "f1", displayName: "a.pdf", mimeType: "application/pdf", type: "document", uri: "file:///a.pdf" },
    ];
    const uploadAttachment = vi.fn(async () => ({ url: "https://cdn.example/a.pdf" }));
    await renderChat(<App provider={{ uploadAttachment }} />);
    fireEvent.click(screen.getByLabelText("Add attachment"));
    await act(async () => {
      fireEvent.click(screen.getByLabelText("Files"));
    });

    await pressSend();

    await waitFor(() =>
      expect(screen.getByLabelText("Remove attachment")).toBeTruthy(),
    );
    await pressSend();
    expect(uploadAttachment).toHaveBeenCalledTimes(1);
    expect(agent.inputs).toHaveLength(2);
  });

  it("keeps the message in the transcript when the composer is in use again", async () => {
    const run = new Subject<BaseEvent>();
    agent.script = () => run;
    await renderChat(<App />);
    type("first");
    await pressSend();
    type("second");

    await act(async () => run.error(new Error("offline")));

    expect(input().value).toBe("second");
    expect(agent.messages.map((m) => m.content)).toEqual(["first"]);
    expect(screen.getByText("Try again")).toBeTruthy();
  });

  it("keeps the message in the transcript once the run has started", async () => {
    const run = new Subject<BaseEvent>();
    agent.script = () => run;
    await renderChat(<App />);
    type("first");
    await pressSend();
    await act(async () =>
      run.next({ type: EventType.RUN_STARTED, threadId: "thread-1", runId: "r" } as any),
    );

    await act(async () => run.error(new Error("connection lost")));

    expect(input().value).toBe("");
    expect(agent.messages.map((m) => m.content)).toEqual(["first"]);
    expect(screen.getByText("Try again")).toBeTruthy();
  });

  it("keeps the message in the transcript for composers that cannot restore it", async () => {
    agent.script = failBeforeStart;
    const Composer = ({ onSubmitMessage }: any) => (
      <button onClick={() => onSubmitMessage("custom")}>go</button>
    );
    await renderChat(<App input={Composer as any} />);

    await act(async () => {
      fireEvent.click(screen.getByText("go"));
    });

    expect(agent.messages.map((m) => m.content)).toEqual(["custom"]);
    expect(screen.getByText("Try again")).toBeTruthy();
  });
});

describe("error messages", () => {
  const fail = (error: Error): RunScript => () =>
    new Observable((subscriber) => subscriber.error(error));
  // Stays in the transcript, so that "Try again" is offered.
  const Composer = ({ onSubmitMessage }: any) => (
    <button onClick={() => onSubmitMessage("hi")}>go</button>
  );
  const renderFailure = async (error: Error, props?: Partial<AjoraChatProps>) => {
    agent.script = fail(error);
    await renderChat(<App input={Composer as any} {...props} />);
    await act(async () => {
      fireEvent.click(screen.getByText("go"));
    });
  };

  it("offers no retry for a request that would fail again", async () => {
    await renderFailure(new AjoraError("x", { kind: "too_large" }));
    expect(screen.getByText(/too long to process/)).toBeTruthy();
    expect(screen.queryByText("Try again")).toBeNull();
  });

  it("shows a text that the server wrote for the user", async () => {
    await renderFailure(
      new AjoraError("quota row 7", {
        kind: "rate_limit",
        userMessage: "You've used today's messages.",
      }),
    );
    expect(screen.getByText("You've used today's messages.")).toBeTruthy();
  });

  it("counts down until the server accepts another request", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await renderFailure(
        new AjoraError("x", { kind: "rate_limit", retryAfterMs: 2_500 }),
      );
      const button = screen.getByText("Try again in 3s");
      fireEvent.click(button);
      expect(agent.inputs).toHaveLength(1);
      await act(async () => vi.advanceTimersByTimeAsync(3_000));
      expect(screen.getByText("Try again")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("offers a retry at once when there is nothing to wait for", async () => {
    let time = 1_000;
    vi.spyOn(Date, "now").mockImplementation(() => ++time);
    await renderFailure(new AjoraError("x", { kind: "overloaded" }));
    expect(screen.getByText("Try again")).toBeTruthy();
  });

  it("lets the app replace the text and the action", async () => {
    const onPress = vi.fn();
    await renderFailure(new AjoraError("x", { kind: "unauthorized" }), {
      describeError: ({ kind }) =>
        kind === "unauthorized"
          ? { message: "Welcome back.", action: { label: "Sign in", onPress } }
          : undefined,
    });
    expect(screen.getByText("Welcome back.")).toBeTruthy();
    fireEvent.click(screen.getByText("Sign in"));
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Try again")).toBeNull();
  });

  it("reports a failure once to the provider", async () => {
    const onError = vi.fn();
    const error = new AjoraError("x", { kind: "server" });
    await renderFailure(error, { provider: { onError } } as any);
    const runErrors = onError.mock.calls.filter(([e]) => e.error === error);
    expect(runErrors).toHaveLength(1);
    expect(runErrors[0][0].code).toBe("agent_run_failed");
  });

  it("shows a missing agent in place of the chat instead of crashing the app", async () => {
    const onError = vi.fn();
    await renderChat(<App agentId="typo" provider={{ onError }} />);
    expect(screen.getByText("Something went wrong")).toBeTruthy();
    expect(screen.getByText("The chat isn't available right now.")).toBeTruthy();
    expect(onError.mock.calls.map(([e]) => e.code)).toContain("render_failed");
  });

  it("replaces only the message whose renderer throws", async () => {
    agent.messages = [message("1", "user", "one"), message("2", "user", "two")];
    const Broken = ({ message }: any) => {
      if (message.id === "1") throw new Error("bad props");
      return <b>{message.content}</b>;
    };
    await renderChat(<App messageView={{ userMessage: Broken as any }} />);
    expect(screen.getByText("This message couldn't be displayed.")).toBeTruthy();
    expect(screen.getByText("two")).toBeTruthy();
  });
});

describe("tool calls of one message with results between them", () => {
  it("shows all of them", async () => {
    const call = (id: string, name: string) => ({
      id: "a1",
      role: "assistant",
      toolCalls: [
        { id, type: "function", function: { name, arguments: "{}" } },
      ],
    });
    agent.messages = [
      message("u1", "user", "go"),
      call("c1", "first_tool"),
      { id: "t1", role: "tool", toolCallId: "c1", content: "ok" },
      call("c2", "second_tool"),
      { id: "t2", role: "tool", toolCallId: "c2", content: "Error: no" },
    ] as any;
    await renderChat(
      <App provider={{ renderToolCalls: [WildcardToolCallRender] as any }} />,
    );
    expect(screen.getByLabelText("First tool, Done")).toBeTruthy();
    expect(screen.getByLabelText("Second tool, Failed")).toBeTruthy();
  });
});

it("shows and reports the error of an answer that the chat rejoined", async () => {
  const onError = vi.fn();
  agent.setMessages([message("u1", "user", "hi")]);
  (agent as any).connect = () =>
    of(
      { type: EventType.RUN_STARTED, threadId: "thread-1", runId: "r" },
      { type: EventType.RUN_ERROR, message: "x", code: "overloaded" },
    );
  await renderChat(<App provider={{ onError }} />);

  expect(screen.getByText(/very busy/)).toBeTruthy();
  expect(onError).toHaveBeenCalledTimes(1);
});

it("says that it reconnects, unless that is over at once", async () => {
  vi.useFakeTimers();
  try {
    render(<ReconnectingNotice />);
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(screen.queryByText("Reconnecting...")).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(screen.getByText("Reconnecting...")).toBeTruthy();
  } finally {
    vi.useRealTimers();
  }
});

describe("answers that a lost connection interrupts", () => {
  const start = { type: EventType.RUN_STARTED, threadId: "thread-1", runId: "r" };
  const half = [
    { type: EventType.TEXT_MESSAGE_START, messageId: "a1", role: "assistant" },
    { type: EventType.TEXT_MESSAGE_CONTENT, messageId: "a1", delta: "Half" },
  ];
  const interrupted = new AjoraError("cut", { kind: "interrupted" });

  /** Runs the first question until the connection breaks. */
  const breakOff = async (
    connect: () => Promise<any>,
  ) => {
    const run = new Subject<BaseEvent>();
    agent.script = () => run;
    vi.spyOn(agent, "connectAgent").mockImplementation(connect as any);
    await renderChat(
      <App suggestions={[{ title: "Next", message: "n", isLoading: false }]} />,
    );
    type("hi");
    await pressSend();
    await act(async () => [start, ...half].forEach((e) => run.next(e as any)));
    await act(async () => run.error(interrupted));
    expect(screen.getByText("Half")).toBeTruthy();
    expect(screen.getByText(/may be incomplete/)).toBeTruthy();
    // Only the error's own actions are offered.
    expect(screen.queryByLabelText("Good response")).toBeNull();
    expect(screen.queryByText("Next")).toBeNull();
  };
  const retry = () =>
    act(async () => {
      fireEvent.click(screen.getByText("Try again"));
    });

  it("fetches the answer that the server finished instead of asking again", async () => {
    let isFinished = false;
    await breakOff(async () => {
      if (isFinished) agent.addMessage(message("a1", "assistant", "Half and rest"));
      return { newMessages: [] };
    });
    isFinished = true;
    await retry();
    expect(screen.getByText("Half and rest")).toBeTruthy();
    expect(screen.queryByText("Half")).toBeNull();
    expect(agent.inputs).toHaveLength(1);
  });

  it("asks again when the server has no answer", async () => {
    await breakOff(async () => ({ newMessages: [] }));
    await retry();
    expect(agent.inputs).toHaveLength(2);
    expect(agent.inputs[1].messages).toHaveLength(1);
  });

  it("keeps what arrived while the server cannot be reached", async () => {
    await breakOff(async () => {
      throw new AjoraError("x", { kind: "network" });
    });
    await retry();
    expect(screen.getByText("Half")).toBeTruthy();
    expect(screen.getByText(/Can't reach the server/)).toBeTruthy();
    expect(agent.inputs).toHaveLength(1);
  });
});

describe("runs that the server ends with an error", () => {
  const user = { role: "user", content: "go" };
  const start = { type: EventType.RUN_STARTED, threadId: "thread-1", runId: "r" };
  const text = (messageId: string, delta: string) => [
    { type: EventType.TEXT_MESSAGE_START, messageId, role: "assistant" },
    { type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta },
  ];
  const failed = {
    type: EventType.RUN_ERROR,
    message: "The model stopped",
    code: "overloaded",
  };
  const finished = { type: EventType.RUN_FINISHED, threadId: "thread-1", runId: "r" };
  const play = (...events: object[]) => () => of(...(events as BaseEvent[]));
  const send = async () => {
    type("go");
    await pressSend();
  };
  const retry = () =>
    act(async () => {
      fireEvent.click(screen.getByText("Try again"));
    });

  it("shows the error, reports it, and replaces the unfinished answer on retry", async () => {
    const onSendError = vi.fn();
    agent.script = play(start, ...text("a1", "Half an ans"), failed);
    await renderChat(<App onSendError={onSendError} />);
    await send();

    expect(screen.getByText(/The assistant is very busy/)).toBeTruthy();
    expect(screen.getByText("Half an ans")).toBeTruthy();
    expect(onSendError).toHaveBeenCalledTimes(1);
    expect(onSendError.mock.calls[0][0]).toMatchObject({
      message: "The model stopped",
      code: "overloaded",
    });

    agent.script = play(
      start,
      ...text("a2", "Whole answer"),
      { type: EventType.TEXT_MESSAGE_END, messageId: "a2" },
      finished,
    );
    await retry();

    expect(agent.inputs[1].messages).toMatchObject([user]);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("Half an ans")).toBeNull();
    expect(screen.getByText("Whole answer")).toBeTruthy();
  });

  it("returns the text to the composer when the server refuses the run", async () => {
    agent.script = play(failed);
    await renderChat(<App />);
    await send();

    expect(input().value).toBe("go");
    expect(agent.messages).toHaveLength(0);
    expect(screen.getByText(/The assistant is very busy/)).toBeTruthy();
  });

  it("does not execute the tool calls of a failed run, and keeps its history valid", async () => {
    const handler = vi.fn();
    const tools = [{ name: "pay", description: "", handler }] as any;
    agent.script = play(
      start,
      { type: EventType.TOOL_CALL_START, toolCallId: "c1", toolCallName: "pay" },
      { type: EventType.TOOL_CALL_ARGS, toolCallId: "c1", delta: '{"amou' },
      failed,
    );
    await renderChat(<App provider={{ frontendTools: tools }} />);
    await send();

    expect(handler).not.toHaveBeenCalled();
    expect(agent.inputs).toHaveLength(1);
    expect(agent.messages.map((m) => m.role)).toEqual(["user", "assistant", "tool"]);

    agent.script = play(start, finished);
    await retry();
    expect(agent.inputs[1].messages).toHaveLength(3);
  });
});

describe("renderers and tools given to the provider", () => {
  it("renders activity messages", async () => {
    const renderActivityMessages = [
      {
        activityType: "progress",
        content: z.object({ percent: z.number() }),
        render: ({ content }: any) => <i>{content.percent}% done</i>,
      },
    ] as any;
    agent.messages = [
      message("u1", "user", "hello"),
      {
        id: "p1",
        role: "activity",
        activityType: "progress",
        content: { percent: 40 },
      } as any,
    ];
    await renderChat(<App provider={{ renderActivityMessages }} />);

    expect(screen.getByText("40% done")).toBeTruthy();
  });

  it("waits for the person's answer to a humanInTheLoop tool", async () => {
    const humanInTheLoop = [
      {
        name: "approve",
        description: "Ask first",
        parameters: z.object({}),
        render: ({ respond, description, result }: any) => (
          <button onClick={() => respond?.("approved")}>
            {result ?? description}
          </button>
        ),
      },
    ] as any;
    const end = { type: EventType.RUN_FINISHED, threadId: "thread-1", runId: "r" };
    const start = { type: EventType.RUN_STARTED, threadId: "thread-1", runId: "r" };
    agent.script = () =>
      agent.inputs.length > 1
        ? (of(start, end) as any)
        : (of(
            start,
            { type: EventType.TOOL_CALL_START, toolCallId: "c1", toolCallName: "approve" },
            { type: EventType.TOOL_CALL_ARGS, toolCallId: "c1", delta: "{}" },
            { type: EventType.TOOL_CALL_END, toolCallId: "c1" },
            end,
          ) as any);
    await renderChat(<App provider={{ humanInTheLoop }} />);
    type("go");
    await pressSend();
    expect(agent.inputs).toHaveLength(1);

    await act(async () => {
      fireEvent.click(screen.getByText("Ask first"));
    });

    expect(agent.messages.find((m) => m.role === "tool")?.content).toBe("approved");
    expect(agent.inputs).toHaveLength(2);
    expect(screen.getByText("approved")).toBeTruthy();
  });
});

describe("copying a user message", () => {
  const parts = [
    { type: "text", text: "look at this" },
    {
      type: "image",
      source: { type: "url", value: "https://x.example/a.png", mimeType: "image/png" },
    },
  ];

  it("copies the text next to attachments from the message options", async () => {
    agent.messages = [message("u1", "user", parts as any)];
    await renderChat(<App />);
    fireEvent.contextMenu(screen.getByText("look at this"));
    await act(async () => {
      fireEvent.click(screen.getByText("Copy Message"));
    });
    expect(Clipboard.setStringAsync).toHaveBeenLastCalledWith("look at this");
  });

  it("shows and copies a mention as text, not as the composer's markup", async () => {
    agent.messages = [message("u1", "user", "ask {@}[Ada](user-1) {x}")];
    await renderChat(<App />);

    fireEvent.contextMenu(screen.getByText("ask @Ada {x}"));
    await act(async () => {
      fireEvent.click(screen.getByText("Copy Message"));
    });

    expect(Clipboard.setStringAsync).toHaveBeenLastCalledWith("ask @Ada {x}");
  });

  it("copies from the message's own copy button, and confirms only then", async () => {
    vi.mocked(Clipboard.setStringAsync).mockRejectedValueOnce(new Error("no"));
    render(
      <AjoraChatUserMessage message={message("u1", "user", parts as any)}>
        {({ copyButton }: any) => copyButton}
      </AjoraChatUserMessage>,
    );
    const press = () =>
      act(async () => {
        fireEvent.click(screen.getByLabelText("Copy"));
      });
    const isConfirmed = () =>
      !!(globalThis as any).document.querySelector('[data-icon="checkmark"]');
    await press();
    expect(isConfirmed()).toBe(false);
    await press();
    expect(Clipboard.setStringAsync).toHaveBeenLastCalledWith("look at this");
    expect(isConfirmed()).toBe(true);
  });
});

describe("stopping", () => {
  const stop = () =>
    act(async () => {
      fireEvent.click(screen.getByLabelText(/^Stop/));
    });
  const sse = (event: object) =>
    new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
  const started = {
    type: EventType.RUN_STARTED,
    threadId: "thread-1",
    runId: "r",
  };

  afterEach(() => vi.unstubAllGlobals());

  // What fetch rejects with on abort differs per implementation: browsers and
  // React Native use "AbortError", other fetch polyfills their own names.
  it.each(["AbortError", "FetchRequestCanceledException"])(
    "shows no error when stopped before the server answers (%s)",
    async (name) => {
      vi.stubGlobal(
        "fetch",
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal!.addEventListener("abort", () =>
              reject(Object.assign(new Error("aborted by user"), { name })),
            );
          }),
      );
      agents = {
        default: new HttpAgent({
          agentId: "default",
          threadId: "thread-1",
          url: "https://runtime.example",
        }),
      };
      const onSendError = vi.fn();
      await renderChat(<App onSendError={onSendError} />);
      type("first");
      await pressSend();

      await stop();

      expect(screen.queryByText("aborted by user")).toBeNull();
      expect(screen.queryByText("Try again")).toBeNull();
      expect(onSendError).not.toHaveBeenCalled();
      expect(screen.getByText("first")).toBeTruthy();
    },
  );

  it("shows no error when stopped while the answer streams", async () => {
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(sse(started));
          init.signal!.addEventListener("abort", () =>
            controller.error(
              Object.assign(new Error("aborted by user"), { name: "AbortError" }),
            ),
          );
        },
      });
      return new Response(body as any, {
        headers: { "content-type": "text/event-stream" },
      });
    });
    agents = {
      default: new HttpAgent({
        agentId: "default",
        threadId: "thread-1",
        url: "https://runtime.example",
      }),
    };
    const onSendError = vi.fn();
    await renderChat(<App onSendError={onSendError} />);
    type("first");
    await pressSend();

    await stop();

    expect(screen.queryByText("Try again")).toBeNull();
    expect(onSendError).not.toHaveBeenCalled();
  });

  it("still shows the error of a run started after the stopped one", async () => {
    const runs: Subject<BaseEvent>[] = [];
    agent.script = () => {
      const run = new Subject<BaseEvent>();
      runs.push(run);
      return run;
    };
    await renderChat(<App />);
    type("first");
    await pressSend();
    await stop();
    await act(async () => runs[0].error(new Error("stopped")));
    expect(screen.queryByText("stopped")).toBeNull();

    type("second");
    await pressSend();
    await act(async () => runs[1].error(new Error("offline")));

    expect(screen.getByText(/Something went wrong/)).toBeTruthy();
  });

  it("gives a stopped approval exactly one result", async () => {
    agent.script = () =>
      of(
        started,
        { type: EventType.TOOL_CALL_START, toolCallId: "c1", toolCallName: "approve" },
        { type: EventType.TOOL_CALL_ARGS, toolCallId: "c1", delta: "{}" },
        { type: EventType.TOOL_CALL_END, toolCallId: "c1" },
        { type: EventType.RUN_FINISHED, threadId: "thread-1", runId: "r" },
      ) as any;
    let answer: ((result: unknown) => Promise<void>) | undefined;
    const Approval = () => {
      useHumanInTheLoop({
        name: "approve",
        description: "",
        render: ({ respond }: any) => {
          answer = respond ?? answer;
          return <i>approve?</i>;
        },
      } as any);
      return null;
    };
    await renderChat(
      <AjoraProvider agents__unsafe_dev_only={agents}>
        <Approval />
        <AjoraChat agentId="default" threadId="thread-1" />
      </AjoraProvider>,
    );
    type("go");
    await pressSend();
    expect(screen.getByText("approve?")).toBeTruthy();
    expect(answer).toBeTruthy();

    await stop();
    await act(async () => answer!("too late"));

    const results = agent.messages.filter((m) => m.role === "tool");
    expect(results).toHaveLength(1);
    expect(results[0].content).toMatch(/stopped/);
    expect(agent.inputs).toHaveLength(1);
  });
});

describe("failed uploads", () => {
  it("offers a retry that uploads the same file again", async () => {
    pick.files = [
      { id: "f1", displayName: "a.pdf", mimeType: "application/pdf", type: "document", uri: "file:///a.pdf" },
    ];
    const uploadAttachment = vi
      .fn()
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce({ url: "https://cdn.example/a.pdf" });
    await renderChat(
      <App
        provider={{ uploadAttachment }}
        labels={{ attachmentRetryLabel: "Send file again" }}
      />,
    );
    fireEvent.click(screen.getByLabelText("Add attachment"));
    await act(async () => {
      fireEvent.click(screen.getByLabelText("Files"));
    });

    await act(async () => {
      fireEvent.click(screen.getByLabelText("Send file again"));
    });

    expect(uploadAttachment).toHaveBeenCalledTimes(2);
    expect(screen.queryByLabelText("Send file again")).toBeNull();
    expect(
      (screen.getByLabelText("Send message") as any).hasAttribute("disabled"),
    ).toBe(false);
  });
});

describe("voice placeholder", () => {
  it("does not render the unfinished recorder", async () => {
    await renderChat(<App inputProps={{ mode: "transcribe" }} />);

    expect(screen.queryByText(/TODO/)).toBeNull();
    expect((input() as any).readOnly).toBe(false);
  });

  it("still renders a recorder supplied by the app", async () => {
    await renderChat(
      <App
        inputProps={{ mode: "transcribe", audioRecorder: <b>my recorder</b> }}
      />,
    );

    expect(screen.getByText("my recorder")).toBeTruthy();
  });

  it("is no longer part of AjoraChatInput", () => {
    expect("AudioRecorder" in AjoraChatInput).toBe(false);
    expect(AjoraChatView).toBeTruthy();
  });
});

describe("chat options", () => {
  const disclaimer = "check the answers";
  const history = () => [
    message("u1", "user", "question"),
    message("a1", "assistant", "answer"),
  ];

  it("shows the app's own suggestions", async () => {
    agent.messages = history();
    const suggestion = { title: "Go on", message: "go on", isLoading: false };
    await renderChat(<App suggestions={[suggestion]} />);

    expect(screen.getByText("Go on")).toBeTruthy();
  });

  it("offers to stop a run that the app started itself", async () => {
    agent.messages = history();
    const onStop = vi.fn();
    await renderChat(<App inputProps={{ isRunning: true, onStop }} />);

    fireEvent.click(screen.getByLabelText("Stop processing"));

    expect(onStop).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText("Send message")).toBeNull();
  });

  it("applies textSelectable to both sides of the conversation", async () => {
    // Plain questions are drawn without the markdown renderer.
    agent.messages = [
      message("u1", "user", "**question**"),
      message("a1", "assistant", "answer"),
    ];
    await renderChat(<App textSelectable={false} />);

    for (const text of ["**question**", "answer"]) {
      const node = screen.getByText(text) as any;
      expect(node.getAttribute("data-selectable")).toBe("false");
    }
  });

  it("ticks while an answer to a question is written, if haptics are on", async () => {
    await renderChat(<App provider={{ preferences: { hapticsEnabled: true } }} />);
    impactAsync.mockClear();
    const stream = new Subject<BaseEvent>();
    agent.script = () => stream;
    type("hi");
    await pressSend();
    expect(impactAsync).not.toHaveBeenCalled();
    await act(async () => {
      for (const event of [
        { type: EventType.RUN_STARTED, threadId: "thread-1", runId: "r" },
        { type: EventType.TEXT_MESSAGE_START, messageId: "a1", role: "assistant" },
      ]) {
        stream.next(event as any);
      }
    });
    await waitFor(() => expect(impactAsync).toHaveBeenCalledWith("light"));
  });

  it("tells a custom text renderer when the answer is still being written", async () => {
    const stream = new Subject<BaseEvent>();
    agent.script = () => stream;
    await renderChat(
      <App
        assistantTextRenderer={({ content, streaming }) => (
          <b>{`${content}${streaming ? "…" : ""}`}</b>
        )}
      />,
    );
    type("hi");
    await pressSend();
    await act(async () => {
      for (const event of [
        { type: EventType.RUN_STARTED, threadId: "thread-1", runId: "r" },
        { type: EventType.TEXT_MESSAGE_START, messageId: "a1", role: "assistant" },
        { type: EventType.TEXT_MESSAGE_CONTENT, messageId: "a1", delta: "hello" },
      ]) {
        stream.next(event as any);
      }
    });
    expect(await screen.findByText("hello…")).toBeTruthy();

    await act(async () => {
      stream.next({ type: EventType.TEXT_MESSAGE_END, messageId: "a1" } as any);
      stream.next({
        type: EventType.RUN_FINISHED,
        threadId: "thread-1",
        runId: "r",
      } as any);
      stream.complete();
    });
    expect(screen.getByText("hello")).toBeTruthy();
  });

  it("moves the disclaimer from the composer to the end of the conversation", async () => {
    const options = {
      labels: { chatDisclaimerText: disclaimer },
      inputProps: { disclaimerPlacement: "list" as const },
    };
    await renderChat(<App {...options} />);
    expect(screen.queryByText(disclaimer)).toBeNull();
    cleanup();

    agent.messages = history();
    await renderChat(<App {...options} />);

    const node = screen.getByText(disclaimer) as any;
    const composer = screen.getByTestId("ajora-chat-input") as any;
    expect(composer.contains(node)).toBe(false);
  });

  it("opens a new thread on the greeting, any other on the loading state", async () => {
    const pending = vi
      .spyOn(AjoraCore.prototype, "loadHistory")
      .mockReturnValue(new Promise(() => {}));
    const slots = {
      emptyState: () => <b>greeting</b>,
      loadingState: () => <b>loading</b>,
    };
    await renderChat(<App threadId="t1" {...slots} />);
    expect(screen.getByText("loading")).toBeTruthy();
    expect(screen.queryByText("greeting")).toBeNull();
    cleanup();

    await renderChat(<App threadId="t1" isNewThread {...slots} />);
    expect(screen.getByText("greeting")).toBeTruthy();
    pending.mockRestore();
  });

  it("keeps the disclaimer above the composer while answers come and go", async () => {
    agent.script = failBeforeStart;
    agent.messages = history();
    await renderChat(
      <App
        labels={{ chatDisclaimerText: disclaimer }}
        inputProps={{ disclaimerPlacement: "above" }}
      />,
    );
    expect(screen.getByText(disclaimer)).toBeTruthy();

    type("next");
    await pressSend();
    expect(screen.getByText(disclaimer)).toBeTruthy();
  });

  it("shows the disclaimer of the conversation only below an answer", async () => {
    agent.script = failBeforeStart;
    agent.messages = history();
    await renderChat(
      <App
        labels={{ chatDisclaimerText: disclaimer }}
        inputProps={{ disclaimerPlacement: "list" }}
      />,
    );
    expect(screen.getByText(disclaimer)).toBeTruthy();

    type("next");
    await pressSend();
    expect(screen.queryByText(disclaimer)).toBeNull();
  });

  it("hides the toolbar of a compact composer until it is used", async () => {
    await renderChat(
      <App
        inputProps={{
          compactWhenIdle: true,
          agents: [{ id: "default", name: "Default" }] as any,
          settingsButton: <b>my agents</b>,
        }}
      />,
    );
    const field = input() as any;
    const isToolbarHidden = () =>
      !!(screen.getByText("my agents") as any).closest("[aria-hidden=true]");
    expect(isToolbarHidden()).toBe(true);

    fireEvent.focus(field);
    expect(isToolbarHidden()).toBe(false);
    // A remounted input would drop the keyboard.
    expect(input()).toBe(field);

    type("draft");
    fireEvent.blur(field);
    expect(isToolbarHidden()).toBe(false);

    type("");
    expect(isToolbarHidden()).toBe(true);
  });

  it("uploads what a custom attachment picker chooses", async () => {
    pick.files = [
      { id: "f1", displayName: "a.heic", mimeType: "image/heic", type: "image", uri: "file:///a.heic" },
    ];
    const uploadAttachment = vi.fn(async () => ({
      url: "https://cdn.example/a.jpg",
      mimeType: "image/jpeg",
      displayName: "a.jpg",
    }));
    const Picker = ({ visible, onSelect }: any) =>
      visible ? <button onClick={() => onSelect("gallery")}>my photos</button> : null;
    await renderChat(
      <App
        provider={{ uploadAttachment }}
        inputProps={{ attachmentPicker: Picker }}
      />,
    );
    expect(screen.queryByText("my photos")).toBeNull();

    fireEvent.click(screen.getByLabelText("Add attachment"));
    await act(async () => {
      fireEvent.click(screen.getByText("my photos"));
    });
    expect(screen.queryByText("my photos")).toBeNull();
    await pressSend();

    // The stored file was converted: the message describes that one.
    expect(agent.messages[0].content).toEqual([
      {
        type: "image",
        source: {
          type: "url",
          value: "https://cdn.example/a.jpg",
          mimeType: "image/jpeg",
        },
        metadata: { filename: "a.jpg" },
      },
    ]);
  });

  it("says why a file was refused until the user dismisses it", async () => {
    pick.files = [
      { id: "f1", displayName: "a.zip", mimeType: "application/zip", type: "file", uri: "file:///a.zip" },
    ];
    const Picker = ({ visible, onSelect }: any) =>
      visible ? <button onClick={() => onSelect("files")}>my files</button> : null;
    await renderChat(
      <App
        provider={{ uploadAttachment: vi.fn() }}
        inputProps={{ attachmentPicker: Picker }}
      />,
    );

    fireEvent.click(screen.getByLabelText("Add attachment"));
    await act(async () => {
      fireEvent.click(screen.getByText("my files"));
    });
    expect(screen.getByText("a.zip isn't a supported file type.")).toBeTruthy();

    fireEvent.click(screen.getByLabelText("Dismiss"));
    expect(screen.queryByText(/supported file type/)).toBeNull();
  });

  it("opens its own agent picker only when the app does not handle the button", async () => {
    const agents = [{ id: "default", name: "Default" }] as any;
    const onSettingsPress = vi.fn();
    await renderChat(<App inputProps={{ agents, onSettingsPress }} />);
    fireEvent.click(screen.getByLabelText("Settings"));
    expect(onSettingsPress).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("open-sheet")).toBeNull();
  });

  it("closes the keyboard when a message is sent", async () => {
    const dismiss = vi.spyOn(Keyboard, "dismiss");
    await renderChat(<App />);
    type("hello");
    await pressSend();
    expect(dismiss).toHaveBeenCalled();
    dismiss.mockRestore();
  });

  it("offers only the given attachment options", async () => {
    await renderChat(
      <App
        provider={{ uploadAttachment: vi.fn() }}
        inputProps={{
          attachmentOptions: [
            { id: "gallery", label: "Gallery", icon: "image-outline" },
          ],
        }}
      />,
    );

    fireEvent.click(screen.getByLabelText("Add attachment"));

    expect(screen.getByLabelText("Gallery")).toBeTruthy();
    expect(screen.queryByLabelText("Files")).toBeNull();
  });

  it("draws replaced icons in the composer's own buttons", async () => {
    await renderChat(
      <App
        provider={{ uploadAttachment: vi.fn() }}
        inputProps={{
          agents: [{ id: "default", name: "Default" }] as any,
          icons: {
            attachment: <b>clip</b>,
            settings: ({ size }) => <b>{`gear ${size}`}</b>,
            send: ({ size }) => <b>{`plane ${size}`}</b>,
          },
        }}
      />,
    );

    const button = (label: string) =>
      (screen.getByLabelText(label) as any).textContent;
    expect(button("Add attachment")).toBe("clip");
    expect(button("Settings")).toBe("gear 22");
    expect(button("Send message")).toBe("plane 20");
  });
});

describe("closing the app", () => {
  let values: Map<string, string>;
  let storage: AjoraProviderProps["storage"];
  beforeEach(() => {
    values = new Map();
    storage = {
      getItem: async (key) => values.get(key) ?? null,
      setItem: async (key, value) => void values.set(key, value),
      removeItem: async (key) => void values.delete(key),
    };
  });
  /** Nothing in memory is left; `history` is what the server has. */
  const restart = async (history: any[], ui: (() => React.ReactElement) = open) => {
    cleanup();
    agent = new ScriptedAgent({ agentId: "default", threadId: "thread-1" });
    agent.messages = history;
    agent.live = () => connected();
    agents = { default: agent };
    await renderChat(ui());
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  };
  const open = (props?: any) => <App {...props} provider={{ storage }} />;
  const run = { threadId: "thread-1", runId: "connect" };
  /** Like the server, which sends an empty run if there is nothing to join. */
  const connected = (...events: any[]) =>
    of(
      { type: EventType.RUN_STARTED, ...run },
      ...events,
      { type: EventType.RUN_FINISHED, ...run },
    ).pipe(delay(5)) as Observable<BaseEvent>;
  const neverStarts: RunScript = () => new Observable(() => {});

  it("keeps the draft, and only in its own thread", async () => {
    await renderChat(open());
    type("not finished");
    await restart([], () => open({ threadId: "thread-2" }));
    expect(input().value).toBe("");
    await restart([]);
    expect(input().value).toBe("not finished");
  });

  it("puts a message back that the server never got", async () => {
    await renderChat(open());
    agent.script = neverStarts;
    type("important");
    await pressSend();
    expect(input().value).toBe("");

    await restart([]);
    expect(input().value).toBe("important");
    expect(agent.inputs).toHaveLength(0);
  });

  it("does not put a message back that the server has", async () => {
    await renderChat(open());
    agent.script = neverStarts;
    type("important");
    await pressSend();
    const sent = agent.messages.at(-1)!;

    await restart([sent]);
    expect(input().value).toBe("");
    await restart([]);
    expect(input().value).toBe("");
  });

  it("is not fooled by the empty run of a server without a live answer", async () => {
    await renderChat(open());
    agent.script = neverStarts;
    type("important");
    await pressSend();
    // The chat is opened again without closing the app, then the app is closed.
    cleanup();
    agent.live = () => connected();
    vi.spyOn(AjoraCore.prototype, "hasMessage").mockResolvedValue(false);
    await renderChat(open());
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(input().value).toBe("important");
    expect(agent.messages).toEqual([]);
    await restart([]);
    expect(input().value).toBe("important");
  });

  it("forgets a message as soon as its run has started", async () => {
    await renderChat(open());
    agent.script = () =>
      new Observable((subscriber) =>
        subscriber.next({
          type: EventType.RUN_STARTED,
          threadId: "thread-1",
          runId: "r",
        } as any),
      );
    type("hi");
    await pressSend();
    await restart([]);
    expect(input().value).toBe("");
  });

  it("offers the draft of a new chat in the next new chat", async () => {
    const newChat = (threadId: string) => () =>
      open({ threadId, isNewThread: true });
    await renderChat(newChat("random-1")());
    type("a question");
    await restart([], newChat("random-2"));
    expect(input().value).toBe("a question");

    agent.script = neverStarts;
    await pressSend();
    await restart([], newChat("random-3"));
    expect(input().value).toBe("a question");
  });

  it("puts a failed first message back into the new chat", async () => {
    await renderChat(open({ isNewThread: true }));
    agent.script = () =>
      new Observable((subscriber) => subscriber.error(new Error("offline")));
    type("hi");
    await pressSend();
    expect(input().value).toBe("hi");
    expect(agent.messages).toHaveLength(0);
  });

  it("does not take attachments along to another thread", async () => {
    pick.files = [
      { id: "f1", displayName: "a.pdf", mimeType: "application/pdf", type: "document", uri: "file:///a.pdf" },
    ];
    const uploadAttachment = async () => ({ url: "https://cdn.example/a.pdf" });
    const chat = (threadId: string) => (
      <App threadId={threadId} provider={{ storage, uploadAttachment }} />
    );
    const { rerender } = await renderChat(chat("thread-1"));
    fireEvent.click(screen.getByLabelText("Add attachment"));
    await act(async () => {
      fireEvent.click(screen.getByLabelText("Files"));
    });
    expect(screen.getByLabelText("Remove attachment")).toBeTruthy();

    await act(async () => rerender(chat("thread-2")));
    expect(screen.queryByLabelText("Remove attachment")).toBeNull();
    await act(async () => rerender(chat("thread-1")));
    expect(screen.getByLabelText("Remove attachment")).toBeTruthy();

    await restart([], () => chat("thread-1"));
    expect(screen.getByLabelText("Remove attachment")).toBeTruthy();
  });

  describe("while an approval is open", () => {
    const Approval = () => {
      useHumanInTheLoop({
        name: "approve",
        description: "",
        render: ({ respond, status, result }: any) =>
          respond ? (
            <button onClick={() => respond("yes")}>approve</button>
          ) : (
            <i>{`${status} ${result ?? ""}`}</i>
          ),
      } as any);
      return null;
    };
    const withApproval = () => (
      <AjoraProvider agents__unsafe_dev_only={agents}>
        <Approval />
        <AjoraChat agentId="default" threadId="thread-1" />
      </AjoraProvider>
    );
    const call = (id: string, name: string) => ({
      id,
      type: "function",
      function: { name, arguments: "{}" },
    });
    const asked = (...toolCalls: any[]) => [
      message("u1", "user", "go"),
      { id: "a1", role: "assistant", content: "", toolCalls },
    ];
    const results = () => agent.messages.filter((m) => m.role === "tool");

    it("can still be given, and the agent goes on", async () => {
      await restart(asked(call("c1", "approve")), withApproval);
      expect(agent.inputs).toHaveLength(0);
      await act(async () => {
        fireEvent.click(screen.getByText("approve"));
      });
      expect(results()).toMatchObject([{ toolCallId: "c1", content: "yes" }]);
      expect(agent.inputs).toHaveLength(1);
      expect(screen.getByText("complete yes")).toBeTruthy();
    });

    it("tells the agent that the outcome of other tools is unknown", async () => {
      await restart(
        asked(call("c1", "approve"), call("c2", "pay")),
        withApproval,
      );
      await act(async () => {
        fireEvent.click(screen.getByText("approve"));
      });
      const pay = results().find((m: any) => m.toolCallId === "c2");
      expect(pay?.content).toMatch(/unknown whether/);
      expect(results()).toHaveLength(2);
    });

    it("asks nothing again after the user went on or answered", async () => {
      await restart(
        [...asked(call("c1", "approve")), message("u2", "user", "never mind")],
        withApproval,
      );
      expect(screen.queryByText("approve")).toBeNull();
      await restart(
        [
          ...asked(call("c1", "approve")),
          { id: "t1", role: "tool", toolCallId: "c1", content: "yes" },
        ],
        withApproval,
      );
      expect(screen.queryByText("approve")).toBeNull();
    });

    it("can be stopped", async () => {
      await restart(asked(call("c1", "approve")), withApproval);
      await act(async () => {
        fireEvent.click(screen.getByLabelText(/^Stop/));
      });
      expect(results()).toHaveLength(1);
      expect(results()[0].content).toMatch(/stopped/);
      expect(agent.inputs).toHaveLength(0);
    });
  });
});
