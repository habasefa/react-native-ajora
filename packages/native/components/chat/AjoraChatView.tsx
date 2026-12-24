import React, { useMemo } from "react";
import {
  View,
  StyleProp,
  ViewStyle,
  StyleSheet,
  Pressable,
  ActivityIndicator,
  Text,
} from "react-native";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import {
  KeyboardProvider,
  useReanimatedKeyboardAnimation,
} from "react-native-keyboard-controller";
import { WithSlots, renderSlot } from "../../lib/slots";
import AjoraChatInput, { AjoraChatInputProps } from "./AjoraChatInput";
import { Suggestion } from "../../../core";
import { AssistantMessage, Message } from "@ag-ui/core";
import AjoraChatSuggestionView from "./AjoraChatSuggestionView";
import {
  AjoraChatScrollToBottomButton,
  AjoraChatScrollView,
} from "./AjoraChatScrollView";
import AjoraChatMessageView, {
  type AjoraChatMessageViewProps,
  dedupeMessagesById,
  useRenderMessage,
} from "./AjoraChatMessageView";
import AjoraChatThinkingIndicator from "./AjoraChatThinkingIndicator";
import AjoraChatEmptyState from "./AjoraChatEmptyState";
import AjoraChatLoadingState from "./AjoraChatLoadingState";
import AjoraChatErrorMessage from "./AjoraChatErrorMessage";
import { SheetHost } from "../sheets/SheetHost";
import { useAjoraTheme } from "../../providers/AjoraThemeProvider";
import {
  AjoraChatDefaultLabels,
  useAjoraChatConfiguration,
} from "../../providers/AjoraChatConfigurationProvider";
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
    /** Whether the conversation is being loaded. */
    isLoading?: boolean;
    inputProps?: Partial<Omit<AjoraChatInputProps, "children">>;
    error?: string | null;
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
  isLoading = false,
  error,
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

  // Keyboard animation using react-native-keyboard-controller
  const keyboard = useReanimatedKeyboardAnimation();

  // Animated style that translates content up when keyboard appears
  const keyboardAnimatedStyle = useAnimatedStyle(
    () => ({
      transform: [{ translateY: keyboard.height.value }],
    }),
    [keyboard],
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
        type: "connecting",
      })
    : null;

  // Render history error card (centered when empty, banner when not).
  // Normalize Error → string since AjoraChatErrorMessage accepts
  // `string | AjoraChatError` but useHistory returns raw Error objects.
  const historyErrorMessage =
    historyError instanceof Error ? historyError.message : historyError ?? "";
  const historyErrorNode = hasHistoryError
    ? renderSlot(errorMessage, AjoraChatErrorMessage, {
        message: historyErrorMessage,
        onRetry: onRetryHistory,
      })
    : null;

  const RefreshingIndicator = shouldShowRefreshing ? (
    <View style={styles.refreshingIndicator} pointerEvents="none">
      <ActivityIndicator size="small" color={theme.colors.iconDefault} />
    </View>
  ) : null;

  // Deduplicate messages once for the FlashList path. FlashList requires
  // unique keyExtractor outputs and streaming can briefly emit the same id
  // before settling. Dedup at this level so both `data` and the
  // question tracking inside `useChatScroll` see the same array.
  const dedupedMessages = useMemo(() => dedupeMessagesById(messages), [messages]);

  // Single-message renderer used by FlashList. The hook captures the
  // ag-ui custom-message + activity-message render context plus the
  // textRenderer/onRegenerate callbacks. Keeping this as a hook (not a
  // closure inline) lets renderItem stay referentially stable across
  // renders that don't change its deps.
  const renderMessage = useRenderMessage({
    messages: dedupedMessages,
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
  });

  // The last message decides whether the thinking indicator shows.
  const lastMessage = dedupedMessages[dedupedMessages.length - 1];

  // Thinking indicator gets lifted out of `AjoraChatMessageView` and into
  // FlashList's footer so it doesn't have to live inside an unvirtualized
  // wrapper. Same conditions as before: running + last message isn't a
  // pending tool call.
  const isToolCall =
    lastMessage?.role === "assistant" &&
    Array.isArray((lastMessage as any).toolCalls) &&
    (lastMessage as any).toolCalls.length > 0;
  const shouldShowThinking =
    (messageViewProps.showThinkingIndicator ?? showThinkingIndicator) &&
    isRunning &&
    !isToolCall;
  // Pull live chain-of-thought for the active agent so the indicator can
  // surface streaming title + last reasoning line. agentId comes from the
  // configuration provider so this view doesn't need a new prop; if no
  // provider wraps the view, useLiveThinking falls back to DEFAULT_AGENT_ID.
  const chatConfig = useAjoraChatConfiguration();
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
  const BoundRunErrorMessage = error
    ? renderSlot(
        messageViewProps.errorMessage ?? errorMessage,
        AjoraChatErrorMessage,
        {
          message: error,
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
  // horizontal pill row at the bottom of the sidebar.
  const shouldRenderSuggestions =
    !isRunning && (hasSuggestions || isSuggestionsLoading);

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
      accessibilityLabel="Load earlier messages"
    >
      {isLoadingEarlier ? (
        <ActivityIndicator size="small" color={theme.colors.iconDefault} />
      ) : (
        <Text style={[styles.loadEarlierText, { color: theme.colors.text }]}>
          Load earlier messages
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
  const showDisclaimer =
    inputProps?.disclaimerPlacement === "list" && !isEmpty && !isRunning;
  const ListFooter = (
    <>
      {BoundThinkingIndicator}
      {BoundRunErrorMessage}
      {BoundSuggestionView}
      {showDisclaimer ? (
        <Text
          style={[styles.disclaimer, { color: theme.colors.placeholder }]}
        >
          {(chatConfig?.labels ?? AjoraChatDefaultLabels).chatDisclaimerText}
        </Text>
      ) : null}
    </>
  );

  // Render the scroll view with auto-scroll capability
  const BoundScrollView = renderSlot(scrollView, AjoraChatScrollView, {
    autoScroll,
    isStreaming: isRunning,
    messages: dedupedMessages,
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
      style={[
        styles.container,
        { backgroundColor: theme.colors.background },
        style,
      ]}
      {...props}
    >
      <Animated.View style={[styles.animatedContainer, keyboardAnimatedStyle]}>
        {shouldShowLoading ? (
          <View style={styles.loadingContainer}>{BoundLoadingState}</View>
        ) : hasHistoryError && isEmpty ? (
          <View style={styles.loadingContainer}>{historyErrorNode}</View>
        ) : shouldShowEmpty ? (
          // Wrapper must not use alignItems: "center" — would collapse
          // children that rely on width: "100%" to their intrinsic width.
          <View style={styles.emptyStateContainer}>
            {BoundEmptyState}
            {BoundRunErrorMessage}
          </View>
        ) : (
          <View style={styles.scrollViewHost}>
            {BoundScrollView}
            {RefreshingIndicator}
          </View>
        )}
        <View style={[styles.bottomContainer]}>{BoundInput}</View>
      </Animated.View>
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
    paddingBottom: 12,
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
    marginTop: 12,
    paddingHorizontal: 16,
    opacity: 0.7,
  },
  bottomContainer: {
    backgroundColor: "transparent",
    paddingHorizontal: 8,
    marginBottom: 8,
  },
  loadEarlierButton: {
    alignSelf: "center",
    marginTop: 8,
    marginBottom: 4,
    paddingVertical: 8,
    paddingHorizontal: 16,
    borderRadius: 16,
    borderWidth: 1,
    minHeight: 32,
    minWidth: 160,
    alignItems: "center",
    justifyContent: "center",
  },
  loadEarlierText: {
    fontSize: 13,
    fontWeight: "500",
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
