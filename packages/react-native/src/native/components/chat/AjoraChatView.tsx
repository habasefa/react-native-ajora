import React, { useCallback, useEffect, useMemo, useRef } from "react";
import {
  View,
  StyleProp,
  ViewStyle,
  StyleSheet,
  Pressable,
  ActivityIndicator,
  Keyboard,
  Platform,
  StatusBar,
  Text,
  useWindowDimensions,
} from "react-native";
import Animated, {
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
} from "react-native-reanimated";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import {
  KeyboardProvider,
  useReanimatedKeyboardAnimation,
} from "react-native-keyboard-controller";
import { WithSlots, renderSlot } from "../../lib/slots";
import AjoraChatInput, { AjoraChatInputProps } from "./AjoraChatInput";
import { Suggestion } from "../../../core";
import { AssistantMessage, Message } from "../../../ag-ui";
import AjoraChatSuggestionView from "./AjoraChatSuggestionView";
import {
  AjoraChatScrollToBottomButton,
  AjoraChatScrollView,
} from "./AjoraChatScrollView";
import { toShownMessages } from "../../lib/shown-messages";
import AjoraChatMessageView, {
  type AjoraChatMessageViewProps,
  useRenderMessage,
} from "./AjoraChatMessageView";
import { TopEdge } from "./TopEdge";
import { ReconnectingNotice } from "./ReconnectingNotice";
import AjoraChatThinkingIndicator from "./AjoraChatThinkingIndicator";
import AjoraChatEmptyState from "./AjoraChatEmptyState";
import AjoraChatLoadingState from "./AjoraChatLoadingState";
import AjoraChatErrorMessage, {
  type AjoraChatRunOutcome,
} from "./AjoraChatErrorMessage";
import {
  ComposerFooterContext,
  InModalContext,
  KeyboardOffsetContext,
  KeyboardProgressContext,
} from "./chat-layout";
import { SheetHost } from "../sheets/SheetHost";
import { useAjoraTheme } from "../../providers/AjoraThemeProvider";
import {
  AjoraChatDefaultLabels,
  useAjoraChatConfiguration,
} from "../../providers/AjoraChatConfigurationProvider";
import { useIsWaiting } from "../../hooks/use-is-waiting";
import { useLiveThinking } from "../../hooks/use-live-thinking";
import type { AjoraTextRenderer } from "../../types";

// ============================================================================
// Types
// ============================================================================

export type AjoraChatViewProps = WithSlots<
  {
    messageView: typeof AjoraChatMessageView;
    scrollView: typeof AjoraChatScrollView;
    input: typeof AjoraChatInput;
    suggestionView: typeof AjoraChatSuggestionView;
    thinkingIndicator: typeof AjoraChatThinkingIndicator;
    scrollToBottomButton: typeof AjoraChatScrollToBottomButton;
    emptyState: typeof AjoraChatEmptyState;
    loadingState: typeof AjoraChatLoadingState;
    errorMessage: typeof AjoraChatErrorMessage;
  },
  {
    messages?: Message[];
    /** Whether a run is in progress. */
    isRunning?: boolean;
    /** Whether the connection of the answer in progress is being repaired. */
    isReconnecting?: boolean;
    /** Whether the conversation is being loaded. */
    isLoading?: boolean;
    inputProps?: Partial<Omit<AjoraChatInputProps, "children">>;
    /** What failed. A plain string is shown as it is. */
    error?: Error | string | null;
    /** The failed message went back to the composer. */
    isDraftRestored?: boolean;
    /** Regenerating failed, and the earlier answer is shown again. */
    isAnswerRestored?: boolean;
    /** Callback to retry the agent run upon an error */
    onRetryError?: () => void;
    /** Whether to show the thinking indicator when isRunning is true */
    showThinkingIndicator?: boolean;
    /** Whether to show the empty state when there are no messages */
    showEmptyState?: boolean;
    /** Whether to show the loading state when isLoading is true */
    showLoadingState?: boolean;
    /** Whether to auto-scroll to bottom when new messages arrive or content is streaming */
    autoScroll?: boolean;
    /** Starter suggestions to show in the empty state */
    starterSuggestions?: Suggestion[];
    suggestions?: Suggestion[];
    suggestionLoadingIndexes?: ReadonlyArray<number>;
    /** When true and `suggestions` is empty, the suggestion view renders
     *  shimmer placeholders to signal that generation is in-flight. */
    isSuggestionsLoading?: boolean;
    onSelectSuggestion?: (suggestion: Suggestion, index: number) => void;
    onRegenerate?: (message: AssistantMessage) => void;

    onMessageLongPress?: (message: Message) => void;
    /** Renderer applied to both user and assistant messages unless a
        side-specific renderer is provided. */
    textRenderer?: AjoraTextRenderer;
    /** Overrides `textRenderer` for user messages only. */
    userTextRenderer?: AjoraTextRenderer;
    /** Overrides `textRenderer` for assistant messages only. */
    assistantTextRenderer?: AjoraTextRenderer;
    /**
     * The edges of the screen that the chat reaches, for a chat without a
     * `SafeAreaView` around it: `["top", "bottom"]` for one that fills the
     * screen. Its background then continues behind the system bars.
     */
    safeAreaEdges?: ReadonlyArray<"top" | "right" | "bottom" | "left">;
    style?: StyleProp<ViewStyle>;

    // ========================================================================
    // History Pagination
    // ========================================================================

    /** True while a "load earlier" page is in flight. */
    isLoadingEarlier?: boolean;
    /** Whether there are older messages available beyond the current page. */
    hasEarlierMessages?: boolean;
    /** Called when the user taps the "Load earlier" affordance. */
    onLoadEarlier?: () => void;
    /** Error from the history load (initial or reload). When set, the view
     *  surfaces a retry affordance: as a full card replacing the empty state
     *  when the thread is empty, or as a banner above the message list when
     *  messages are already shown. */
    historyError?: Error | string | null;
    /** Called when the user taps "Try again" on a history error. Typically
     *  wired to `useHistory.reload`. */
    onRetryHistory?: () => void;
    /** Active thread id. When provided, the scroll view auto-pages
     *  `onLoadEarlier` on scroll-to-top and remembers per-thread scroll
     *  position across thread switches. */
    threadId?: string;
  }
>;

const CHAT_PADDING_BOTTOM = 12;
const COMPOSER_MARGIN_BOTTOM = 8;
/** Between the composer and an open keyboard. */
const KEYBOARD_GAP = 8;

function hasAnswerStarted(lastMessage: Message | undefined): boolean {
  if (lastMessage?.role === "tool") return true;
  if (lastMessage?.role !== "assistant") return false;
  return !!lastMessage.content?.trim() || !!lastMessage.toolCalls?.length;
}

// ============================================================================
// Inner Component (with keyboard animation)
// ============================================================================

/**
 * Inner component that uses keyboard animation
 * Must be used within KeyboardProvider
 */
function AjoraChatViewInner({
  messageView,
  input,
  scrollView,
  suggestionView,
  thinkingIndicator,
  scrollToBottomButton,
  emptyState,
  loadingState,
  errorMessage,
  messages = [],
  inputProps,
  isRunning = false,
  isReconnecting = false,
  isLoading = false,
  error,
  isDraftRestored = false,
  isAnswerRestored = false,
  showThinkingIndicator = true,
  showEmptyState = true,
  showLoadingState = true,
  autoScroll = true,
  starterSuggestions,
  suggestions,
  suggestionLoadingIndexes,
  isSuggestionsLoading = false,
  onSelectSuggestion,
  onRetryError,
  isLoadingEarlier = false,
  hasEarlierMessages = false,
  onLoadEarlier,
  historyError,
  onRetryHistory,
  threadId,

  onRegenerate,
  onMessageLongPress,
  textRenderer,
  userTextRenderer,
  assistantTextRenderer,
  children,
  safeAreaEdges,
  style,
  ...props
}: AjoraChatViewProps) {
  // Get theme colors
  const theme = useAjoraTheme();

  // The list below renders rows, indicator and error itself instead of going
  // through AjoraChatMessageView, so partial `messageView` props are applied
  // here. They win over the view's own props, as in every other slot.
  const messageViewProps: Partial<AjoraChatMessageViewProps> =
    messageView && typeof messageView === "object" ? messageView : {};
  const isMessageViewIgnored = typeof messageView === "function" && !children;
  React.useEffect(() => {
    if (process.env.NODE_ENV !== "production" && isMessageViewIgnored) {
      console.warn(
        "[ajora] A component given as `messageView` is only rendered through `children`. " +
          "Pass `messageView={{ assistantMessage, userMessage }}` to change the rows, or use `chatView`.",
      );
    }
  }, [isMessageViewIgnored]);

  // Null without a provider, which only `safeAreaEdges` needs.
  const insets = React.useContext(SafeAreaInsetsContext);
  const insetOf = (edge: "top" | "right" | "bottom" | "left") =>
    safeAreaEdges?.includes(edge) ? (insets?.[edge] ?? 0) : 0;
  const topInset = insetOf("top");
  const paddingBottom = Math.max(CHAT_PADDING_BOTTOM, insetOf("bottom"));

  // Keyboard animation using react-native-keyboard-controller
  const keyboard = useReanimatedKeyboardAnimation();
  const { height: windowHeight } = useWindowDimensions();
  const containerRef = useRef<View>(null);
  const isInModal = React.useContext(InModalContext);
  // What the keyboard may cover: safe area, tab bar, margins and disclaimer.
  const spaceBelowChat = useSharedValue(0);
  const composerFooterHeight = useSharedValue(0);
  const measureSpaceBelow = useCallback(() => {
    const update = (top: number, height: number) => {
      spaceBelowChat.value = Math.max(0, windowHeight - (top + height));
    };
    if (Platform.OS === "android" && isInModal) {
      containerRef.current?.measure((_x, _y, _width, height, _pageX, pageY) =>
        update(pageY, height),
      );
    } else if (Platform.OS === "android") {
      // Counted from below the status bar, while the window includes it.
      containerRef.current?.measureInWindow((_x, y, _width, height) =>
        update(y + (StatusBar.currentHeight ?? 0), height),
      );
    } else {
      containerRef.current?.measureInWindow((_x, y, _width, height) =>
        update(y, height),
      );
    }
  }, [isInModal, spaceBelowChat, windowHeight]);
  const setComposerFooterHeight = useCallback(
    (height: number) => {
      composerFooterHeight.value = height;
    },
    [composerFooterHeight],
  );
  // The chat can have moved since its layout, for example inside a sheet.
  useEffect(() => {
    const subscription = Keyboard.addListener(
      Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow",
      measureSpaceBelow,
    );
    return () => subscription.remove();
  }, [measureSpaceBelow]);

  const chatOffset = useDerivedValue(() => {
    const covered =
      spaceBelowChat.value +
      composerFooterHeight.value +
      paddingBottom +
      COMPOSER_MARGIN_BOTTOM -
      KEYBOARD_GAP;
    return Math.min(
      0,
      keyboard.height.value + covered * keyboard.progress.value,
    );
  }, [keyboard, spaceBelowChat, composerFooterHeight, paddingBottom]);
  const keyboardAnimatedStyle = useAnimatedStyle(
    () => ({ transform: [{ translateY: chatOffset.value }] }),
    [chatOffset],
  );
  // The greeting stays where it is, or its title would leave the screen.
  const emptyStateAnimatedStyle = useAnimatedStyle(
    () => ({ transform: [{ translateY: -chatOffset.value }] }),
    [chatOffset],
  );

  // Half way: the middle of what the keyboard leaves free.
  const errorPageAnimatedStyle = useAnimatedStyle(
    () => ({ transform: [{ translateY: -chatOffset.value / 2 }] }),
    [chatOffset],
  );

  // Determine if chat is empty (no messages)
  const isEmpty = messages.length === 0;

  // History-load error takes priority over the loading and empty states:
  //   - empty + error → replace the empty state with a retry card so the
  //     user isn't left staring at "How can I help you today?" after a
  //     failed history fetch
  //   - !empty + error → surface a top banner above the message list so the
  //     partial content is still usable and the retry stays out of the way
  const hasHistoryError = !!historyError && !isLoading;

  // Should show loading state (suppressed when a history error takes the
  // empty slot — "loading" and "failed to load" shouldn't both claim it).
  const shouldShowLoading =
    showLoadingState && isLoading && isEmpty && !hasHistoryError;

  // Should show empty state (when not loading, not errored, no messages)
  const shouldShowEmpty =
    showEmptyState && isEmpty && !isLoading && !hasHistoryError;

  // Should show a non-blocking "refreshing" indicator: a reload is in
  // flight but we already have messages to show. The full-screen loading
  // state only fires on empty threads, so without this the UI looks frozen
  // during a reload of a populated thread.
  const shouldShowRefreshing = isLoading && !isEmpty;

  // Render empty state
  const BoundEmptyState = shouldShowEmpty
    ? renderSlot(emptyState, AjoraChatEmptyState, {
        suggestions: starterSuggestions,
        onSelectSuggestion: onSelectSuggestion
          ? (suggestion) => onSelectSuggestion(suggestion, -1)
          : undefined,
      })
    : null;

  // Render loading state
  const BoundLoadingState = shouldShowLoading
    ? renderSlot(loadingState, AjoraChatLoadingState, {
        type: "loading",
        layout: "skeleton",
      })
    : null;

  // Render history error card (centered when empty, banner when not).
  const chatConfig = useAjoraChatConfiguration();
  const labels = chatConfig?.labels ?? AjoraChatDefaultLabels;
  const historyErrorNode = hasHistoryError
    ? renderSlot(errorMessage, AjoraChatErrorMessage, {
        error: historyError,
        variant: isEmpty ? ("page" as const) : ("banner" as const),
        title: labels.errorHistoryTitle,
        onRetry: onRetryHistory,
      })
    : null;

  const RefreshingIndicator = shouldShowRefreshing ? (
    <View style={styles.refreshingIndicator} pointerEvents="none">
      <ActivityIndicator size="small" color={theme.colors.iconDefault} />
    </View>
  ) : null;

  // The list and the scrolling have to go by the same messages.
  const shownMessages = useMemo(() => toShownMessages(messages), [messages]);

  // Single-message renderer used by FlashList. The hook captures the
  // ag-ui custom-message + activity-message render context plus the
  // textRenderer/onRegenerate callbacks. Keeping this as a hook (not a
  // closure inline) lets renderItem stay referentially stable across
  // renders that don't change its deps.
  const renderMessage = useRenderMessage({
    messages: shownMessages,
    isRunning,
    onRegenerate: messageViewProps.onRegenerate ?? onRegenerate,
    onMessageLongPress:
      messageViewProps.onMessageLongPress ?? onMessageLongPress,
    textRenderer: messageViewProps.textRenderer ?? textRenderer,
    userTextRenderer: messageViewProps.userTextRenderer ?? userTextRenderer,
    assistantTextRenderer:
      messageViewProps.assistantTextRenderer ?? assistantTextRenderer,
    assistantMessage: messageViewProps.assistantMessage,
    userMessage: messageViewProps.userMessage,
    // A message that went back to the composer leaves complete answers behind.
    isLastAnswerCutOff: !!error && !isDraftRestored && !isAnswerRestored,
  });

  // The last message decides whether the thinking indicator shows.
  const lastMessage = shownMessages[shownMessages.length - 1];

  // Thinking indicator gets lifted out of `AjoraChatMessageView` and into
  // FlashList's footer so it doesn't have to live inside an unvirtualized
  // wrapper.
  const isWaiting = useIsWaiting(lastMessage, isRunning);
  const shouldShowThinking =
    (messageViewProps.showThinkingIndicator ?? showThinkingIndicator) &&
    isWaiting;
  // Pull live chain-of-thought for the active agent so the indicator can
  // surface streaming title + last reasoning line. agentId comes from the
  // configuration provider so this view doesn't need a new prop; if no
  // provider wraps the view, useLiveThinking falls back to DEFAULT_AGENT_ID.
  const liveThinking = useLiveThinking({ agentId: chatConfig?.agentId });
  const BoundThinkingIndicator = shouldShowThinking
    ? renderSlot(
        messageViewProps.thinkingIndicator ?? thinkingIndicator,
        AjoraChatThinkingIndicator,
        {
          isThinking: true,
          title: liveThinking.title,
          text: liveThinking.text,
        },
      )
    : null;

  // Run-error message (the "agent failed mid-stream" case) — also footer
  // content, after the thinking indicator's slot. `historyError` is a
  // separate concept rendered as a header banner.
  const outcome: AjoraChatRunOutcome = isDraftRestored
    ? "not-sent"
    : isAnswerRestored
      ? "answer-kept"
      : hasAnswerStarted(lastMessage)
        ? "partial-answer"
        : "no-answer";
  const BoundRunErrorMessage = error
    ? renderSlot(
        messageViewProps.errorMessage ?? errorMessage,
        AjoraChatErrorMessage,
        {
          error,
          outcome,
          prefix: isDraftRestored ? labels.errorNotSent : undefined,
          onRetry: onRetryError,
        },
      )
    : null;

  // Legacy slot for the function-children API path. Kept so consumers that
  // pass a `children` render-fn still receive a `messageView` element.
  // The default rendered output (FlashList) doesn't use this.
  const BoundMessageView = renderSlot(messageView, AjoraChatMessageView, {
    messages,
    isRunning,
    error,
    onRetryError,
    showThinkingIndicator,
    thinkingIndicator,
    errorMessage,

    onRegenerate,
    onMessageLongPress,
    textRenderer,
    userTextRenderer,
    assistantTextRenderer,
  });

  const BoundInput = renderSlot(input, AjoraChatInput, {
    ...(inputProps ?? {}),
  } as AjoraChatInputProps);

  const hasSuggestions = Array.isArray(suggestions) && suggestions.length > 0;
  // Suppress the footer suggestion view while the consumer agent is streaming.
  // Otherwise stale `before-first-message` suggestions (which only clear at the
  // end of a run via reloadSuggestions) leak into the post-send render as a
  // horizontal pill row at the bottom of the sidebar. Next to an error they
  // would compete with its retry.
  const shouldRenderSuggestions =
    !isRunning && !error && (hasSuggestions || isSuggestionsLoading);

  // Note: AjoraChatSuggestionView expects an array of suggestions
  const BoundSuggestionView = shouldRenderSuggestions
    ? renderSlot(suggestionView, AjoraChatSuggestionView, {
        suggestions: suggestions ?? [],
        onSelectSuggestion,
        loadingIndexes: suggestionLoadingIndexes,
        isLoading: isSuggestionsLoading,
      })
    : null;

  // Render scroll to bottom button slot
  const BoundScrollToBottomButton = scrollToBottomButton
    ? renderSlot(scrollToBottomButton, AjoraChatScrollToBottomButton, {
        onPress: () => {},
        visible: false,
      })
    : null;

  // "Load earlier messages" banner — only shown when there are older
  // persisted messages beyond the current page AND we're not in the empty/
  // loading/error states (those replace or override the message list).
  const showLoadEarlier =
    !shouldShowLoading &&
    !shouldShowEmpty &&
    !hasHistoryError &&
    hasEarlierMessages &&
    !!onLoadEarlier;

  const LoadEarlierBanner = showLoadEarlier ? (
    <Pressable
      onPress={isLoadingEarlier ? undefined : onLoadEarlier}
      disabled={isLoadingEarlier}
      style={[
        styles.loadEarlierButton,
        {
          backgroundColor: theme.colors.surface,
          borderColor: theme.colors.border,
          opacity: isLoadingEarlier ? 0.6 : 1,
        },
      ]}
      accessibilityRole="button"
      accessibilityLabel={labels.chatLoadEarlierLabel}
    >
      {isLoadingEarlier ? (
        <ActivityIndicator size="small" color={theme.colors.iconDefault} />
      ) : (
        <Text style={[styles.loadEarlierText, { color: theme.colors.text }]}>
          {labels.chatLoadEarlierLabel}
        </Text>
      )}
    </Pressable>
  ) : null;

  // History error banner for non-empty threads — rendered above the
  // message list so partial content stays usable.
  const HistoryErrorBanner =
    hasHistoryError && !isEmpty ? (
      <View style={styles.historyErrorBanner}>{historyErrorNode}</View>
    ) : null;

  // Auto-page earlier messages when the user scrolls near the top. Only
  // wire the callback when a page actually exists and no load is in flight
  // — otherwise the edge-trigger would fire `onLoadEarlier` as an empty
  // no-op and silently re-arm on every top visit.
  const autoPageOnTop =
    hasEarlierMessages && !isLoadingEarlier && onLoadEarlier
      ? onLoadEarlier
      : undefined;

  // FlashList header: history-error banner + load-earlier affordance.
  // Wrapped in a Fragment so passing `null` for either branch produces no
  // DOM node — FlashList accepts a single ReactElement here.
  const ListHeader = (
    <>
      {HistoryErrorBanner}
      {LoadEarlierBanner}
    </>
  );

  // FlashList footer: thinking indicator → run-error → suggestions.
  // Order matches the previous DOM order inside `AjoraChatMessageView` so
  // visual behavior is unchanged.
  const disclaimerPlacement = inputProps?.disclaimerPlacement;
  const showDisclaimerInList =
    disclaimerPlacement === "list" &&
    lastMessage?.role === "assistant" &&
    !isRunning &&
    !error;
  const ListFooter = (
    <>
      {BoundThinkingIndicator}
      {isReconnecting ? <ReconnectingNotice /> : null}
      {BoundRunErrorMessage}
      {BoundSuggestionView}
      {showDisclaimerInList ? (
        <Text
          style={[
            styles.disclaimer,
            styles.disclaimerInList,
            { color: theme.colors.placeholder },
          ]}
        >
          {labels.chatDisclaimerText}
        </Text>
      ) : null}
    </>
  );

  // Render the scroll view with auto-scroll capability
  const BoundScrollView = renderSlot(scrollView, AjoraChatScrollView, {
    autoScroll,
    isStreaming: isRunning,
    messages: shownMessages,
    renderMessage,
    listHeaderComponent: ListHeader,
    listFooterComponent: ListFooter,
    scrollToBottomButton: BoundScrollToBottomButton,
    showScrollToBottomButton: true,
    onScrolledToTop: autoPageOnTop,
    threadId,
  });

  if (children) {
    return children({
      messageView: BoundMessageView,
      input: BoundInput,
      scrollView: BoundScrollView,
      suggestionView: BoundSuggestionView ?? <></>,
      emptyState: BoundEmptyState ?? <></>,
      loadingState: BoundLoadingState ?? <></>,
      thinkingIndicator: BoundThinkingIndicator ?? <></>,
      scrollToBottomButton: BoundScrollToBottomButton ?? <></>,
      errorMessage: BoundRunErrorMessage ?? <></>,
    });
  }

  return (
    <View
      ref={containerRef}
      onLayout={measureSpaceBelow}
      style={[
        styles.container,
        {
          backgroundColor: theme.colors.background,
          paddingTop: topInset,
          paddingRight: insetOf("right"),
          paddingBottom,
          paddingLeft: insetOf("left"),
        },
        style,
      ]}
      {...props}
    >
      <Animated.View style={[styles.animatedContainer, keyboardAnimatedStyle]}>
        {shouldShowLoading ? (
          <View style={styles.loadingContainer}>{BoundLoadingState}</View>
        ) : hasHistoryError && isEmpty ? (
          <Animated.View
            style={[styles.loadingContainer, errorPageAnimatedStyle]}
          >
            {historyErrorNode}
          </Animated.View>
        ) : shouldShowEmpty ? (
          // Wrapper must not use alignItems: "center" — would collapse
          // children that rely on width: "100%" to their intrinsic width.
          <View style={styles.emptyStateContainer}>
            <Animated.View
              style={[styles.emptyStateContainer, emptyStateAnimatedStyle]}
            >
              <KeyboardProgressContext.Provider value={keyboard.progress}>
                {BoundEmptyState}
              </KeyboardProgressContext.Provider>
            </Animated.View>
            {BoundRunErrorMessage}
          </View>
        ) : (
          <View style={styles.scrollViewHost}>
            <KeyboardOffsetContext.Provider value={chatOffset}>
              {BoundScrollView}
            </KeyboardOffsetContext.Provider>
            {RefreshingIndicator}
          </View>
        )}
        <View style={styles.bottomContainer}>
          {disclaimerPlacement === "above" && !isEmpty ? (
            <Text
              style={[
                styles.disclaimer,
                styles.disclaimerAbove,
                { color: theme.colors.placeholder },
              ]}
            >
              {labels.chatDisclaimerText}
            </Text>
          ) : null}
          <ComposerFooterContext.Provider value={setComposerFooterHeight}>
            {BoundInput}
          </ComposerFooterContext.Provider>
        </View>
      </Animated.View>
      {topInset > 0 ? <TopEdge height={topInset} /> : null}
    </View>
  );
}

/**
 * Main AjoraChatView component with keyboard handling
 * Wraps content in KeyboardProvider for proper keyboard animation
 */
export function AjoraChatView(props: AjoraChatViewProps) {
  return (
    <SheetHost ownsChatSheet>
      <KeyboardProvider>
        <AjoraChatViewInner {...props} />
      </KeyboardProvider>
    </SheetHost>
  );
}

// ============================================================================
// Styles
// ============================================================================

const styles = StyleSheet.create({
  container: {
    flex: 1,
    overflow: "hidden",
  },
  animatedContainer: {
    flex: 1,
  },
  loadingContainer: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyStateContainer: {
    flex: 1,
  },
  disclaimer: {
    fontSize: 12,
    paddingHorizontal: 16,
    textAlign: "center",
  },
  disclaimerInList: {
    marginTop: 12,
  },
  disclaimerAbove: {
    paddingVertical: 6,
  },
  bottomContainer: {
    backgroundColor: "transparent",
    paddingHorizontal: 8,
    marginBottom: COMPOSER_MARGIN_BOTTOM,
  },
  loadEarlierButton: {
    alignSelf: "center",
    marginTop: 8,
    marginBottom: 4,
    paddingVertical: 8,
    paddingHorizontal: 16,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    minHeight: 40,
    minWidth: 160,
    alignItems: "center",
    justifyContent: "center",
  },
  loadEarlierText: {
    fontSize: 14,
  },
  scrollViewHost: {
    flex: 1,
    position: "relative",
  },
  refreshingIndicator: {
    position: "absolute",
    top: 8,
    alignSelf: "center",
    paddingVertical: 4,
    paddingHorizontal: 12,
  },
  historyErrorBanner: {
    paddingTop: 4,
    paddingBottom: 4,
  },
});

export default AjoraChatView;
