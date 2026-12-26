import React, { useCallback, useContext, useMemo } from "react";
import {
  Keyboard,
  NativeScrollEvent,
  NativeSyntheticEvent,
  Pressable,
  StyleProp,
  StyleSheet,
  View,
  ViewStyle,
} from "react-native";
import { FlashList, FlashListRef } from "@shopify/flash-list";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
} from "react-native-reanimated";
import type { Message } from "../../../ag-ui";
import Ionicons from "@react-native-vector-icons/ionicons/static";
import { useChatScroll } from "../../hooks/use-chat-scroll";
import { KeyboardOffsetContext } from "./chat-layout";
import { useAjoraTheme } from "../../providers/AjoraThemeProvider";

export interface AjoraChatScrollToBottomButtonProps {
  onPress: () => void;
  visible: boolean;
  style?: StyleProp<ViewStyle>;
}

export function AjoraChatScrollToBottomButton({
  onPress,
  visible,
  style,
}: AjoraChatScrollToBottomButtonProps) {
  const theme = useAjoraTheme();

  if (!visible) return null;

  return (
    <Pressable
      onPress={onPress}
      style={[
        styles.scrollToBottomButton,
        {
          backgroundColor: theme.colors.surface,
          borderColor: theme.colors.border,
        },
        style,
      ]}
      accessibilityLabel="Scroll to bottom"
      accessibilityRole="button"
    >
      <Ionicons
        name="chevron-down"
        size={20}
        color={theme.colors.iconDefault}
      />
    </Pressable>
  );
}

export interface AjoraChatScrollViewProps {
  /** Follow new and growing content until the user scrolls away. */
  autoScroll?: boolean;
  /** Whether a run is in progress. */
  isStreaming?: boolean;
  /** Move each new question to the top and leave room below it for the
   *  answer, instead of keeping the end of the list in view. */
  anchorLatestUserMessage?: boolean;
  /** Called after the list's own handling, for example to hide a header. */
  onScroll?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
  onScrollBeginDrag?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
  onScrollEndDrag?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
  /** The full message array. Used for FlashList virtualization (`data`)
   *  and to detect new questions in `useChatScroll`. */
  messages?: Message[];
  /** Per-message render function. Receives one already-deduped message
   *  plus its index and returns the cell content. The default callsite
   *  produces this via `useRenderMessage` from `AjoraChatMessageView`. */
  renderMessage?: (
    message: Message,
    index: number,
  ) => React.ReactElement | null;
  /** Rendered above the virtualized message list (banners: history error,
   *  load-earlier). Stays visible during scroll like a non-sticky header. */
  listHeaderComponent?: React.ReactElement | null;
  /** Rendered below the virtualized message list (thinking indicator,
   *  run-error, suggestions). */
  listFooterComponent?: React.ReactElement | null;
  scrollToBottomButton?: React.ReactElement | null;
  showScrollToBottomButton?: boolean;
  style?: StyleProp<ViewStyle>;
  contentContainerStyle?: StyleProp<ViewStyle>;
  /** Fired when the user scrolls into the top threshold. Wired by the
   *  parent to `loadEarlierMessages` so pagination is automatic. */
  onScrolledToTop?: () => void;
  /** Active thread id. Enables per-thread scroll-position memory. */
  threadId?: string;
  /** Optional custom scroll component for the underlying FlashList. Used by
   *  BottomSheet-hosted chat views to wire FlashList's scroll events into
   *  @gorhom/bottom-sheet via `useBottomSheetScrollableCreator`, so vertical
   *  pans inside the list scroll the list instead of dragging the sheet. */
  renderScrollComponent?: any;
}

const isKeyboardOpen = () => Keyboard.isVisible();

/** Percentages and animated values cannot be resolved here. */
const toPoints = (value: unknown): number =>
  typeof value === "number" ? value : 0;

export function AjoraChatScrollView({
  autoScroll = true,
  isStreaming = false,
  anchorLatestUserMessage = false,
  onScroll,
  onScrollBeginDrag,
  onScrollEndDrag,
  messages = [],
  renderMessage,
  listHeaderComponent,
  listFooterComponent,
  scrollToBottomButton,
  showScrollToBottomButton = true,
  style,
  contentContainerStyle,
  onScrolledToTop,
  threadId,
  renderScrollComponent,
}: AjoraChatScrollViewProps) {
  const contentStyle = StyleSheet.flatten<ViewStyle>([
    styles.content,
    contentContainerStyle,
  ]);
  const verticalPadding =
    contentStyle.paddingVertical ?? contentStyle.padding ?? 0;

  // An open keyboard moves the whole chat up. It covers the empty space below
  // the content first, or a short answer would leave the screen.
  const keyboardOffset = useContext(KeyboardOffsetContext);
  const emptySpace = useSharedValue(0);
  const setEmptySpace = useCallback(
    (height: number) => {
      emptySpace.value = height;
    },
    [emptySpace],
  );
  const listStyle = useAnimatedStyle(
    () => ({
      transform: [
        {
          translateY: Math.min(-(keyboardOffset?.value ?? 0), emptySpace.value),
        },
      ],
    }),
    [keyboardOffset, emptySpace],
  );

  const {
    scrollViewRef,
    isAtBottom,
    isPositioned,
    bottomSpacer,
    scrollToBottom,
    handleScroll,
    handleContentSizeChange,
    handleLayout,
    handleFooterLayout,
    handleSpacerLayout,
    handleScrollBeginDrag,
    handleScrollEndDrag,
    handleMomentumScrollBegin,
    handleMomentumScrollEnd,
    handleCommitLayout,
  } = useChatScroll({
    enabled: autoScroll,
    isStreaming,
    messages,
    onScrolledToTop,
    threadId,
    anchorLatestUserMessage,
    topInset: toPoints(contentStyle.paddingTop ?? verticalPadding),
    bottomInset: toPoints(contentStyle.paddingBottom ?? verticalPadding),
    isKeyboardOpen,
    onEmptySpaceChange: setEmptySpace,
  });

  // Measured apart from the messages: an indicator, an error or suggestions
  // must also scroll into view, and they take up some of the reserved room.
  const footer = useMemo(
    () => (
      <View>
        <View onLayout={handleFooterLayout}>{listFooterComponent}</View>
        <View style={{ height: bottomSpacer }} onLayout={handleSpacerLayout} />
      </View>
    ),
    [bottomSpacer, handleFooterLayout, handleSpacerLayout, listFooterComponent],
  );

  const shouldShowButton = showScrollToBottomButton && !isAtBottom;

  // FlashList requires a stable per-item key. Message ids are unique after
  // dedup at the callsite, but we guard with the index fallback in case a
  // consumer's renderMessage handles non-Message data.
  const keyExtractor = useCallback(
    (item: Message, index: number) =>
      (item && (item.id as string)) ?? `idx-${index}`,
    [],
  );

  // FlashList's renderItem unwraps the `{item, index}` wrapper for the
  // upstream renderMessage signature. Returns null if no renderer is wired
  // — defensive, since AjoraChatViewInner always provides one.
  const renderItem = useCallback(
    ({ item, index }: { item: Message; index: number }) =>
      renderMessage ? renderMessage(item, index) : null,
    [renderMessage],
  );

  return (
    <View
      style={[styles.scrollViewWrapper, !isPositioned && styles.hidden, style]}
    >
      <Animated.View style={[styles.list, listStyle]}>
        <FlashList
          ref={scrollViewRef as React.RefObject<FlashListRef<Message>>}
          data={messages}
          renderItem={renderItem}
          keyExtractor={keyExtractor}
          ListHeaderComponent={listHeaderComponent ?? undefined}
          ListFooterComponent={footer}
          contentContainerStyle={contentStyle as any}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator
          onScroll={(event: NativeSyntheticEvent<NativeScrollEvent>) => {
            handleScroll(event);
            onScroll?.(event);
          }}
          onScrollBeginDrag={(
            event: NativeSyntheticEvent<NativeScrollEvent>,
          ) => {
            handleScrollBeginDrag();
            onScrollBeginDrag?.(event);
          }}
          onScrollEndDrag={(event: NativeSyntheticEvent<NativeScrollEvent>) => {
            handleScrollEndDrag();
            onScrollEndDrag?.(event);
          }}
          onMomentumScrollBegin={handleMomentumScrollBegin}
          onMomentumScrollEnd={handleMomentumScrollEnd}
          onContentSizeChange={handleContentSizeChange}
          onLayout={handleLayout}
          onCommitLayoutEffect={handleCommitLayout}
          scrollEventThrottle={16}
          renderScrollComponent={renderScrollComponent}
          // Both start at the latest message; `useChatScroll` follows it from
          // there. `startRenderingFromBottom` also moves a short conversation to
          // the end of the list, which is wrong when questions go to the top.
          initialScrollIndex={
            anchorLatestUserMessage && messages.length > 0
              ? messages.length - 1
              : undefined
          }
          maintainVisibleContentPosition={{
            startRenderingFromBottom: !anchorLatestUserMessage,
          }}
        />
      </Animated.View>

      {/* Scroll to bottom button */}
      {scrollToBottomButton ? (
        React.cloneElement(
          scrollToBottomButton as React.ReactElement<AjoraChatScrollToBottomButtonProps>,
          {
            onPress: () => scrollToBottom(true),
            visible: shouldShowButton,
          },
        )
      ) : (
        <AjoraChatScrollToBottomButton
          onPress={() => scrollToBottom(true)}
          visible={shouldShowButton}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingBottom: 16,
  },
  scrollViewWrapper: {
    flex: 1,
    overflow: "hidden",
    position: "relative",
  },
  list: {
    flex: 1,
  },
  hidden: {
    opacity: 0,
  },
  scrollToBottomButton: {
    position: "absolute",
    bottom: 16,
    right: 16,
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 4,
    elevation: 2,
    borderWidth: StyleSheet.hairlineWidth,
  },
});
