/**
 * @vitest-environment node
 */
import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Message } from "../../../ag-ui";
import {
  useChatScroll,
  type UseChatScrollOptions,
  type UseChatScrollResult,
} from "../use-chat-scroll";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const VIEWPORT = 600;

const user = (id: string): Message => ({ id, role: "user", content: id });
const answer = (id: string): Message => ({
  id,
  role: "assistant",
  content: id,
});
const layout = (height: number) =>
  ({ nativeEvent: { layout: { height } } }) as any;
const scrolled = (y: number, height = 1000) =>
  ({
    nativeEvent: {
      contentOffset: { y },
      contentSize: { height },
      layoutMeasurement: { height: VIEWPORT },
    },
  }) as any;

const scrollToOffset = vi.fn();
const scrollToIndex = vi.fn();
let rows: { y: number; height: number }[];
let current: UseChatScrollResult;
let renderer: ReturnType<typeof TestRenderer.create> | null = null;

function Probe(props: UseChatScrollOptions) {
  current = useChatScroll(props);
  return null;
}

const run = (action: () => void) => act(() => action());
const frame = () => run(() => vi.advanceTimersByTime(17));

function setup(options: Partial<UseChatScrollOptions> = {}, content = 1000) {
  let props: UseChatScrollOptions = {
    enabled: true,
    messages: [user("q1"), answer("a1")],
    threadId: "thread-1",
    ...options,
  };
  run(() => {
    renderer = TestRenderer.create(<Probe {...props} />);
  });
  run(() => {
    (current.scrollViewRef as any).current = {
      getLayout: (index: number) => rows[index],
      getFirstItemOffset: () => 0,
      scrollToOffset,
      scrollToIndex,
    };
    current.handleLayout(layout(VIEWPORT));
    current.handleContentSizeChange(390, content);
  });
  frame();
  return (next: Partial<UseChatScrollOptions>) => {
    props = { ...props, ...next };
    run(() => renderer!.update(<Probe {...props} />));
  };
}

/** Moves the list with a finger and lets go. */
const drag = (to: number, content = 1000) =>
  run(() => {
    current.handleScrollBeginDrag();
    current.handleScroll(scrolled(to, content));
    current.handleScrollEndDrag();
  });

const commitSpacer = (content: number) => {
  run(() => {
    current.handleSpacerLayout(layout(current.bottomSpacer));
    current.handleContentSizeChange(390, content);
  });
  frame();
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("requestAnimationFrame", (callback: (time: number) => void) =>
    setTimeout(() => callback(0), 16),
  );
  vi.stubGlobal("cancelAnimationFrame", (id: any) => clearTimeout(id));
  scrollToOffset.mockReset();
  scrollToIndex.mockReset().mockResolvedValue(undefined);
  rows = [
    { y: 0, height: 80 },
    { y: 80, height: 200 },
  ];
});

afterEach(() => {
  run(() => renderer?.unmount());
  renderer = null;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("following", () => {
  it("scrolls once per frame to the measured end while content grows", () => {
    setup();
    scrollToOffset.mockClear();
    run(() => {
      current.handleScroll(scrolled(400));
      current.handleContentSizeChange(390, 1100);
      current.handleCommitLayout();
      current.handleContentSizeChange(390, 1200);
    });
    frame();
    expect(scrollToOffset.mock.calls).toEqual([
      [{ offset: 600, animated: false }],
    ]);
  });

  it("is positioned once it rests at the end", () => {
    setup();
    run(() => current.handleScroll(scrolled(400)));
    frame();
    expect(current.isPositioned).toBe(false);

    // Rows were measured again, so the end moved.
    run(() => current.handleContentSizeChange(390, 1200));
    frame();
    frame();
    expect(current.isPositioned).toBe(false);

    run(() => current.handleScroll(scrolled(600, 1200)));
    for (let i = 0; i < 5; i++) frame();
    expect(current.isPositioned).toBe(true);
  });

  it("counts as positioned after a while even if it never gets there", () => {
    setup();
    run(() => vi.advanceTimersByTime(500));
    expect(current.isPositioned).toBe(true);
  });

  it("does not take the list's own scrolling for a gesture", () => {
    setup();
    scrollToOffset.mockClear();
    run(() => {
      current.handleMomentumScrollBegin();
      current.handleScroll(scrolled(200));
      current.handleScroll(scrolled(190));
      current.handleContentSizeChange(390, 1100);
    });
    frame();
    expect(scrollToOffset).toHaveBeenCalledWith({
      offset: 500,
      animated: false,
    });
  });

  it("keeps the measured size when a late scroll event has an older one", () => {
    setup();
    scrollToOffset.mockClear();
    run(() => {
      current.handleContentSizeChange(390, 1044);
      current.handleScroll(scrolled(400, 1000));
    });
    frame();
    expect(scrollToOffset).toHaveBeenCalledWith({
      offset: 444,
      animated: false,
    });
  });

  it("returns to the end after the platform moves the list", () => {
    setup();
    run(() => current.handleScroll(scrolled(400)));
    frame();
    scrollToOffset.mockClear();
    run(() => current.handleScroll(scrolled(357)));
    frame();
    expect(scrollToOffset.mock.calls).toEqual([
      [{ offset: 400, animated: false }],
    ]);
  });

  it("repeats a jump that did not arrive, but not forever", () => {
    setup();
    run(() => current.handleScroll(scrolled(400)));
    frame();
    scrollToOffset.mockClear();
    run(() => current.handleContentSizeChange(390, 1045));
    frame();
    frame();
    expect(scrollToOffset.mock.calls).toEqual([
      [{ offset: 445, animated: false }],
      [{ offset: 445, animated: false }],
    ]);
    run(() => current.handleScroll(scrolled(445, 1045)));
    for (let i = 0; i < 5; i++) frame();
    expect(scrollToOffset).toHaveBeenCalledTimes(2);

    run(() => current.handleContentSizeChange(390, 1100));
    for (let i = 0; i < 60; i++) frame();
    expect(scrollToOffset).toHaveBeenCalledTimes(2 + 11);
  });

  it("finishes an animated scroll that was interrupted", () => {
    setup();
    run(() => current.handleScroll(scrolled(100)));
    run(() => current.scrollToBottom());
    frame();
    scrollToOffset.mockClear();
    run(() => {
      current.handleScroll(scrolled(200));
      current.handleMomentumScrollEnd();
    });
    frame();
    expect(scrollToOffset).toHaveBeenCalledWith({
      offset: 400,
      animated: false,
    });
  });

  it("does not restart a scroll that is still on its way", () => {
    setup();
    scrollToOffset.mockClear();
    run(() => current.scrollToBottom());
    frame();
    run(() => current.handleScroll(scrolled(200)));
    frame();
    run(() => current.handleScroll(scrolled(300)));
    frame();
    expect(scrollToOffset).toHaveBeenCalledTimes(1);
  });

  it("brings a growing footer, such as a run error, into view", () => {
    setup();
    run(() => current.handleScroll(scrolled(400)));
    scrollToOffset.mockClear();
    run(() => {
      current.handleFooterLayout(layout(120));
      current.handleContentSizeChange(390, 1120);
    });
    frame();
    expect(scrollToOffset).toHaveBeenCalledWith({
      offset: 520,
      animated: false,
    });
  });

  it("stays at the end when the visible area shrinks", () => {
    setup();
    run(() => current.handleScroll(scrolled(400)));
    scrollToOffset.mockClear();
    run(() => current.handleLayout(layout(500)));
    frame();
    expect(scrollToOffset).toHaveBeenCalledWith({
      offset: 500,
      animated: false,
    });
  });

  it("stops on a drag and resumes from the button", () => {
    setup();
    scrollToOffset.mockClear();
    drag(150);
    run(() => {
      current.handleMomentumScrollBegin();
      current.handleScroll(scrolled(100));
      current.handleMomentumScrollEnd();
      current.handleContentSizeChange(390, 1400);
    });
    frame();
    expect(scrollToOffset).not.toHaveBeenCalled();
    expect(current.isAtBottom).toBe(false);

    run(() => current.scrollToBottom());
    frame();
    expect(scrollToOffset).toHaveBeenCalledWith({
      offset: 800,
      animated: true,
    });
  });

  it("resumes when the reader drags back to the end", () => {
    setup();
    drag(150);
    drag(400);
    scrollToOffset.mockClear();
    run(() => current.handleContentSizeChange(390, 1300));
    frame();
    expect(scrollToOffset).toHaveBeenCalledWith({
      offset: 700,
      animated: false,
    });
  });

  it("keeps following after a drag on content too short to move", () => {
    setup({}, 300);
    run(() => {
      current.handleScrollBeginDrag();
      current.handleScrollEndDrag();
    });
    run(() => current.handleContentSizeChange(390, 900));
    frame();
    expect(scrollToOffset).toHaveBeenCalledWith({
      offset: 300,
      animated: false,
    });
  });

  it("only scrolls on request when disabled", () => {
    setup({ enabled: false });
    run(() => current.handleContentSizeChange(390, 1300));
    frame();
    expect(scrollToOffset).not.toHaveBeenCalled();
    run(() => current.scrollToBottom(false));
    frame();
    expect(scrollToOffset).toHaveBeenCalledWith({
      offset: 700,
      animated: false,
    });
  });
});

describe("messages and threads", () => {
  it("returns to the end for a new question, not for earlier messages", () => {
    const update = setup();
    drag(100);
    scrollToOffset.mockClear();

    const earlier = [user("q0"), answer("a0"), user("q1"), answer("a1")];
    rows = Array.from({ length: 5 }, (_, i) => ({ y: i * 200, height: 200 }));
    update({ messages: earlier });
    run(() => current.handleContentSizeChange(390, 1800));
    frame();
    expect(scrollToOffset).not.toHaveBeenCalled();

    update({ messages: [...earlier, user("q2")] });
    frame();
    expect(scrollToOffset).toHaveBeenCalledWith({
      offset: 1200,
      animated: true,
    });
  });

  it("keeps the reading position when an unsent question is taken back", () => {
    const update = setup({
      messages: [user("q1"), answer("a1"), user("q2")],
    });
    drag(100);
    scrollToOffset.mockClear();
    update({ messages: [user("q1"), answer("a1")] });
    frame();
    expect(scrollToOffset).not.toHaveBeenCalled();
  });

  it("restores the reading position of a thread", () => {
    const update = setup();
    drag(150);
    update({ threadId: "thread-2", messages: [user("q2")] });
    frame();
    scrollToOffset.mockClear();
    update({ threadId: "thread-1", messages: [user("q1"), answer("a1")] });
    frame();
    expect(scrollToOffset.mock.calls).toEqual([
      [{ offset: 150, animated: false }],
    ]);
  });

  it("goes to rows that have no layout yet, then to the measured end", async () => {
    rows = [];
    let finish!: () => void;
    scrollToIndex.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    setup();
    run(() => current.handleCommitLayout());
    frame();
    expect(scrollToIndex.mock.calls).toEqual([
      [{ index: 1, viewPosition: 1, viewOffset: 0, animated: false }],
    ]);

    rows = [
      { y: 0, height: 80 },
      { y: 80, height: 200 },
    ];
    await act(async () => finish());
    frame();
    expect(scrollToOffset).toHaveBeenCalledWith({
      offset: 400,
      animated: false,
    });
  });

  it("reports the top once per visit", () => {
    const onScrolledToTop = vi.fn();
    setup({ onScrolledToTop });
    run(() => {
      current.handleScroll(scrolled(150));
      current.handleScroll(scrolled(50));
    });
    expect(onScrolledToTop).toHaveBeenCalledTimes(1);
    run(() => {
      current.handleScroll(scrolled(300));
      current.handleScroll(scrolled(100));
    });
    expect(onScrolledToTop).toHaveBeenCalledTimes(2);
  });
});

describe("anchoring the latest question", () => {
  const anchored = {
    anchorLatestUserMessage: true,
    isStreaming: true,
    topInset: 92,
    bottomInset: 16,
  };

  it("reserves room, then moves the question to the top", () => {
    rows = [
      { y: 0, height: 80 },
      { y: 80, height: 200 },
      { y: 800, height: 80 },
    ];
    setup(
      { ...anchored, messages: [user("q1"), answer("a1"), user("q2")] },
      900,
    );
    // 600 - 92 - 16 - 80
    expect(current.bottomSpacer).toBe(412);
    expect(scrollToOffset).not.toHaveBeenCalled();
    commitSpacer(1312);
    expect(scrollToOffset.mock.calls).toEqual([
      [{ offset: 708, animated: false }],
    ]);
  });

  it("gives the room to the answer, the footer and the keyboard", () => {
    setup(anchored);
    expect(current.bottomSpacer).toBe(212);
    run(() => current.handleFooterLayout(layout(50)));
    frame();
    expect(current.bottomSpacer).toBe(162);
    commitSpacer(1000);
    run(() => current.handleLayout(layout(450)));
    frame();
    expect(current.bottomSpacer).toBe(12);
  });

  it("keeps the room after a short answer, until another thread opens", () => {
    const update = setup(anchored);
    commitSpacer(1000);
    update({ isStreaming: false });
    frame();
    expect(current.bottomSpacer).toBe(212);
    update({ threadId: "thread-2" });
    frame();
    expect(current.bottomSpacer).toBe(0);
  });

  it("reserves no room in a conversation that was only opened", () => {
    setup({ ...anchored, isStreaming: false });
    expect(current.bottomSpacer).toBe(0);
  });

  it("moves the question to the top again when its answer is regenerated", () => {
    rows = [
      { y: 0, height: 80 },
      { y: 80, height: 200 },
      { y: 800, height: 80 },
      { y: 880, height: 900 },
    ];
    const question = [user("q1"), answer("a1"), user("q2")];
    const update = setup(
      {
        ...anchored,
        isStreaming: false,
        messages: [...question, answer("a2")],
      },
      1780,
    );
    drag(300, 1780);
    scrollToOffset.mockClear();
    update({ isStreaming: true, messages: question });
    run(() => current.handleContentSizeChange(390, 900));
    frame();
    expect(current.bottomSpacer).toBe(412);
    commitSpacer(1312);
    expect(scrollToOffset).toHaveBeenLastCalledWith({
      offset: 708,
      animated: false,
    });
  });
});

describe("the empty space that an open keyboard may cover", () => {
  let isOpen: boolean;
  let emptySpace: number;
  const options = {
    isKeyboardOpen: () => isOpen,
    onEmptySpaceChange: (height: number) => {
      emptySpace = height;
    },
  };
  beforeEach(() => {
    isOpen = false;
    emptySpace = 0;
  });

  it("is what a short conversation leaves free", () => {
    setup(options, 280);
    expect(emptySpace).toBe(VIEWPORT - 280);
  });

  it("is nothing at the end of a long conversation", () => {
    setup(options);
    expect(emptySpace).toBe(0);
  });

  it("counts the room below the latest question only while in view", () => {
    setup(
      { ...options, anchorLatestUserMessage: true, isStreaming: true },
      280,
    );
    const room = current.bottomSpacer;
    commitSpacer(280 + room);
    expect(emptySpace).toBe(room);
    rows = [
      { y: 0, height: 80 },
      { y: 80, height: 200 },
    ];
    run(() => current.handleContentSizeChange(390, 900 + room));
    frame();
    expect(emptySpace).toBe(room);
    drag(200, 900 + room);
    frame();
    expect(emptySpace).toBe(0);
  });

  it("does not change while the reader scrolls with the keyboard open", () => {
    setup(options, 280);
    isOpen = true;
    drag(-40, 280);
    frame();
    expect(emptySpace).toBe(VIEWPORT - 280);
  });

  it("shrinks when content fills it", () => {
    setup(options, 280);
    isOpen = true;
    run(() => current.handleContentSizeChange(390, 500));
    frame();
    expect(emptySpace).toBe(VIEWPORT - 500);
  });
});
