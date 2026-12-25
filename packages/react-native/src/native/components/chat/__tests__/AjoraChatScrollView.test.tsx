/**
 * @vitest-environment node
 */
import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const stripRnProps = ({
  style: _style,
  contentContainerStyle: _contentContainerStyle,
  keyboardShouldPersistTaps: _keyboardShouldPersistTaps,
  showsVerticalScrollIndicator: _showsVerticalScrollIndicator,
  scrollEventThrottle: _scrollEventThrottle,
  maintainVisibleContentPosition: _maintainVisibleContentPosition,
  renderScrollComponent: _renderScrollComponent,
  accessibilityRole: _accessibilityRole,
  accessibilityLabel: _accessibilityLabel,
  ...rest
}: Record<string, unknown>) => rest;

const flashListRef = {
  scrollToOffset: vi.fn(),
  scrollToIndex: vi.fn(async () => {}),
  getLayout: (index: number) => ({ y: index * 200, height: 200 }),
  getFirstItemOffset: () => 0,
};

let latestFlashListProps: any = null;

vi.mock("react-native", () => ({
  View: ({ children, ...props }: any) =>
    React.createElement("div", stripRnProps(props), children),
  Text: ({ children, ...props }: any) =>
    React.createElement("span", stripRnProps(props), children),
  Pressable: ({ children, onPress, ...props }: any) =>
    React.createElement(
      "button",
      { ...stripRnProps(props), onClick: onPress },
      children,
    ),
  ActivityIndicator: () => React.createElement("span", null),
  ScrollView: ({ children, ...props }: any) =>
    React.createElement("div", stripRnProps(props), children),
  StyleSheet: {
    create: (s: Record<string, unknown>) => s,
    flatten: (s: unknown) => s,
    hairlineWidth: 1,
  },
}));

vi.mock("@shopify/flash-list", () => ({
  FlashList: React.forwardRef((props: any, ref: any) => {
    latestFlashListProps = props;
    React.useImperativeHandle(ref, () => flashListRef);
    return React.createElement("div", { "data-testid": "flash-list" });
  }),
}));

vi.mock("@gorhom/bottom-sheet", () => ({
  BottomSheetModalProvider: ({ children }: any) => children,
  useBottomSheetModalInternal: () => null,
}));

vi.mock("@react-native-vector-icons/ionicons/static", () => ({
  default: ({ name }: { name: string }) =>
    React.createElement("i", { "data-icon": name }, null),
}));

vi.mock("react-native-reanimated", () => ({
  default: {
    View: ({ children, ...props }: any) =>
      React.createElement("div", stripRnProps(props), children),
  },
  useAnimatedStyle: (fn: () => unknown) => fn(),
  useSharedValue: (value: unknown) => ({ value }),
  useDerivedValue: (fn: () => unknown) => ({ value: fn() }),
}));

vi.mock("react-native-keyboard-controller", () => ({
  KeyboardProvider: ({ children }: any) => React.createElement(React.Fragment, null, children),
  useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }),
}));

vi.mock("../../../providers/AjoraThemeProvider", () => ({
  useAjoraTheme: () => ({
    colors: {
      surface: "#fff",
      border: "#eee",
      iconDefault: "#888",
      text: "#111",
      textSecondary: "#666",
      assistantBubble: "#f4f4f5",
      userBubble: "#111",
    },
  }),
}));

vi.mock("../../../providers/AjoraChatConfigurationProvider", () => ({
  useAjoraChatConfiguration: () => null,
  AjoraChatDefaultLabels: {},
}));

vi.mock("../../../hooks/use-live-thinking", () => ({
  useLiveThinking: () => null,
}));

vi.mock("../AjoraChatInput", () => ({
  default: () => null,
}));

vi.mock("../AjoraChatSuggestionView", () => ({
  default: () => null,
}));

vi.mock("../AjoraChatMessageView", () => ({
  default: () => null,
  dedupeMessagesById: (messages: unknown[]) => messages,
  useRenderMessage: () => null,
}));

vi.mock("../AjoraChatThinkingIndicator", () => ({
  default: () => null,
}));

vi.mock("../AjoraChatEmptyState", () => ({
  default: () => null,
}));

vi.mock("../AjoraChatLoadingState", () => ({
  default: () => null,
}));

vi.mock("../AjoraChatErrorMessage", () => ({
  default: () => null,
}));

import { AjoraChatScrollView } from "../AjoraChatScrollView";

const message = (id: string, role: "user" | "assistant", content: string) =>
  ({ id, role, content }) as any;

const scrollEvent = (offsetY: number, contentHeight = 1000, viewHeight = 500) =>
  ({
    nativeEvent: {
      contentOffset: { y: offsetY },
      contentSize: { height: contentHeight },
      layoutMeasurement: { height: viewHeight },
    },
  }) as any;

describe("AjoraChatScrollView auto-scroll", () => {
  let renderer: ReturnType<typeof TestRenderer.create> | null = null;

  const render = (props: Record<string, unknown>) =>
    act(() => {
      const element = <AjoraChatScrollView {...(props as any)} />;
      if (renderer) renderer.update(element);
      else renderer = TestRenderer.create(element);
    });
  const grow = (height: number) =>
    act(() => {
      latestFlashListProps.onContentSizeChange(390, height);
      vi.advanceTimersByTime(17);
    });
  const openAtBottom = () => {
    act(() => {
      latestFlashListProps.onLayout({
        nativeEvent: { layout: { height: 500 } },
      });
      latestFlashListProps.onScroll(scrollEvent(500));
      vi.advanceTimersByTime(17);
    });
    flashListRef.scrollToOffset.mockClear();
  };

  beforeEach(() => {
    vi.useFakeTimers();
    flashListRef.scrollToOffset.mockClear();
    latestFlashListProps = null;
    vi.stubGlobal("requestAnimationFrame", (cb: (time: number) => void) =>
      setTimeout(() => cb(0), 16),
    );
    vi.stubGlobal("cancelAnimationFrame", (id: any) => clearTimeout(id));
  });

  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = null;
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("keeps following streaming output while the user remains at bottom", () => {
    render({ isStreaming: true, messages: [message("a1", "assistant", "hi")] });
    openAtBottom();
    grow(1200);
    expect(flashListRef.scrollToOffset).toHaveBeenCalledWith({
      offset: 700,
      animated: false,
    });
  });

  it("does not snap back when the user scrolls up during a stream", () => {
    render({ isStreaming: true, messages: [message("a1", "assistant", "hi")] });
    openAtBottom();
    act(() => {
      latestFlashListProps.onScrollBeginDrag({});
      latestFlashListProps.onScroll(scrollEvent(480));
      latestFlashListProps.onScrollEndDrag({});
    });
    grow(1200);
    grow(1400);
    expect(flashListRef.scrollToOffset).not.toHaveBeenCalled();
  });

  it("passes scroll events on without giving up its own handling", () => {
    const onScroll = vi.fn();
    const onScrollBeginDrag = vi.fn();
    const onScrollEndDrag = vi.fn();
    render({
      messages: [message("a1", "assistant", "hi")],
      onScroll,
      onScrollBeginDrag,
      onScrollEndDrag,
    });
    openAtBottom();
    act(() => {
      latestFlashListProps.onScrollBeginDrag("begin");
      latestFlashListProps.onScroll(scrollEvent(100));
      latestFlashListProps.onScrollEndDrag("end");
    });
    grow(1200);
    expect(onScroll).toHaveBeenCalledTimes(2);
    expect(onScrollBeginDrag).toHaveBeenCalledWith("begin");
    expect(onScrollEndDrag).toHaveBeenCalledWith("end");
    expect(flashListRef.scrollToOffset).not.toHaveBeenCalled();
  });

  it("leaves FlashList bottom autoscroll disabled so user intent has one owner", () => {
    render({ messages: [message("a1", "assistant", "hello")] });
    expect(
      latestFlashListProps.maintainVisibleContentPosition
        .autoscrollToBottomThreshold,
    ).toBeUndefined();
  });

  it("does not bottom-align the list while it reserves room itself", () => {
    const startsFromBottom = () =>
      latestFlashListProps.maintainVisibleContentPosition
        .startRenderingFromBottom;
    const messages = [message("q1", "user", "hello")];
    render({ messages, anchorLatestUserMessage: true, isStreaming: true });
    expect(startsFromBottom()).toBe(false);
    render({ messages, anchorLatestUserMessage: true, isStreaming: false });
    expect(startsFromBottom()).toBe(true);
  });
});
