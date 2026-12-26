import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { RefObject } from "react";
import type {
  LayoutChangeEvent,
  NativeScrollEvent,
  NativeSyntheticEvent,
} from "react-native";
import type { FlashListRef } from "@shopify/flash-list";
import type { Message } from "../../ag-ui";

/** Within this distance of the end, the scroll-to-bottom button is hidden. */
const AT_BOTTOM_DISTANCE = 100;
/** A gesture that ends this close to the end resumes following. */
const RESUME_FOLLOWING_DISTANCE = 4;
/** Within this distance of the start, earlier messages are requested. */
const NEAR_TOP_DISTANCE = 200;
/** Frames in which a jump that did not arrive is repeated. */
const MAX_SCROLL_RETRIES = 10;
/** The list is shown after this time even if it did not reach its position. */
const MAX_HIDDEN_MS = 500;
/** Frames the list has to rest at its end first: rows are still being measured,
 *  and an end that is right for one frame can move again in the next. */
const SETTLED_FRAMES = 3;

export interface UseChatScrollOptions {
  /** Follow new and growing content. */
  enabled: boolean;
  messages: Message[];
  /** Reading positions are remembered per thread. */
  threadId?: string;
  /** Called once each time the reader comes near the start. */
  onScrolledToTop?: () => void;
  /** Move a new question to the top and leave room below it for the answer. */
  anchorLatestUserMessage?: boolean;
  /** Whether a run is in progress. Room is reserved from the start of a run. */
  isStreaming?: boolean;
  /** Vertical padding of the list content. */
  topInset?: number;
  bottomInset?: number;
  isKeyboardOpen?: () => boolean;
  /** Called with the height that is in view, but empty, below the content. */
  onEmptySpaceChange?: (height: number) => void;
}

export interface UseChatScrollResult {
  scrollViewRef: RefObject<FlashListRef<Message> | null>;
  isAtBottom: boolean;
  /** Whether the list reached its first position. Before that it would be seen
   *  jumping there. */
  isPositioned: boolean;
  /** Height to leave empty after the list footer. */
  bottomSpacer: number;
  scrollToBottom: (animated?: boolean) => void;
  handleScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
  handleLayout: (event: LayoutChangeEvent) => void;
  handleContentSizeChange: (width: number, height: number) => void;
  handleFooterLayout: (event: LayoutChangeEvent) => void;
  handleSpacerLayout: (event: LayoutChangeEvent) => void;
  handleScrollBeginDrag: () => void;
  handleScrollEndDrag: () => void;
  handleMomentumScrollBegin: () => void;
  handleMomentumScrollEnd: () => void;
  handleCommitLayout: () => void;
}

/**
 * Keeps a chat list at its end while content grows.
 *
 * Every scroll is a response to a finished layout, at most one per frame, and
 * never to a timer or a token. Only a real gesture stops the following: scroll
 * events alone also come from the list's own corrections.
 */
export function useChatScroll({
  enabled,
  messages,
  threadId,
  onScrolledToTop,
  anchorLatestUserMessage = false,
  isStreaming = false,
  topInset = 0,
  bottomInset = 0,
  isKeyboardOpen,
  onEmptySpaceChange,
}: UseChatScrollOptions): UseChatScrollResult {
  const userId = latestUserId(messages);
  /** True from sending or regenerating until the first part of the answer. */
  const isAwaitingAnswer =
    isStreaming && messages[messages.length - 1]?.role === "user";

  const scrollViewRef = useRef<FlashListRef<Message>>(null);
  const [isAtBottom, setIsAtBottom] = useState(true);
  const [isPositioned, setIsPositioned] = useState(false);
  const settled = useRef({ end: -1, frames: 0 });
  const [bottomSpacer, setBottomSpacer] = useState(0);
  const metrics = useRef({
    viewport: 0,
    content: 0,
    offset: 0,
    footer: 0,
    spacer: 0,
  });

  const following = useRef(true);
  /** A finger is dragging the list, or it still moves from that drag. */
  const interacting = useRef(false);
  /** Tells the momentum of a drag from that of an animated scroll. */
  const gestureStarted = useRef(false);

  const animateNext = useRef(false);
  const explicitScroll = useRef(false);
  /** The end being scrolled to, so that it is not requested twice. */
  const requestedEnd = useRef<number | null>(null);
  /**
   * The platform cuts a jump short when it arrives before the new content is
   * mounted, and sends no event for it. So jumps are checked in the next frames.
   */
  const retries = useRef(0);
  const seeding = useRef(false);
  const scrollRevision = useRef(0);

  /** Id of a new question that still has to move to the top. */
  const anchorPending = useRef(
    anchorLatestUserMessage && messages[messages.length - 1]?.role === "user"
      ? userId
      : undefined,
  );

  /** The question that has room below it. It keeps that room after its run, or a
   *  short answer would drop to the end of the list. */
  const roomFor = useRef<string | undefined>(undefined);

  const restoreOffset = useRef<number | null>(null);
  const positions = useRef(
    new Map<string, { offset: number; following: boolean }>(),
  );
  const previous = useRef({ threadId, userId, isStreaming, isAwaitingAnswer });
  const nearTop = useRef(false);

  const frame = useRef<number | null>(null);
  const reconcileRef = useRef<() => void>(() => {});
  const schedule = useCallback(() => {
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      reconcileRef.current();
    });
  }, []);

  const emptySpace = useRef(0);
  const updateEmptySpace = () => {
    const { viewport, content, spacer, offset } = metrics.current;
    // While following, the list is on its way to the end.
    const end = Math.max(0, content - viewport);
    const isOpen = isKeyboardOpen?.() ?? false;
    const bottom = viewport + (following.current || isOpen ? end : offset);
    let height = Math.max(0, bottom - (content - spacer));
    // An open keyboard covers this space already. It may only shrink then, or
    // scrolling would also move the list itself.
    if (isOpen && !following.current) {
      height = Math.min(height, emptySpace.current);
    }
    if (height === emptySpace.current) return;
    emptySpace.current = height;
    onEmptySpaceChange?.(height);
  };

  const reconcile = () => {
    const list = scrollViewRef.current;
    const size = metrics.current;
    if (!list || size.viewport <= 0) return;
    // In between, the height of the content does not have the new space yet.
    if (Math.abs(size.spacer - bottomSpacer) <= 1) updateEmptySpace();

    const lastIndex = messages.length - 1;
    const userIndex = anchorLatestUserMessage
      ? findLatestUserIndex(messages)
      : -1;
    const question = userIndex >= 0 ? list.getLayout(userIndex) : undefined;
    const last = lastIndex >= 0 ? list.getLayout(lastIndex) : undefined;
    const needsLayout =
      lastIndex >= 0 && (!last || (userIndex >= 0 && !question));

    // New rows outside the screen have no layout until the list goes there.
    // Waiting for one without scrolling would wait forever in a long chat.
    if (needsLayout && enabled && following.current && !interacting.current) {
      if (seeding.current) return;
      seeding.current = true;
      const revision = scrollRevision.current;
      const anchoring = Boolean(anchorPending.current && userIndex >= 0);
      void list
        .scrollToIndex({
          index: anchoring ? userIndex : lastIndex,
          viewPosition: anchoring ? 0 : 1,
          viewOffset: anchoring ? -topInset : 0,
          animated: false,
        })
        .finally(() => {
          seeding.current = false;
          if (revision === scrollRevision.current) schedule();
        });
      return;
    }

    let spacer = needsLayout && enabled ? bottomSpacer : 0;
    if (isStreaming) roomFor.current = userId;
    if (enabled && roomFor.current === userId && question && last) {
      const turnHeight = last.y + last.height - question.y + size.footer;
      spacer = Math.max(
        0,
        Math.ceil(size.viewport - topInset - bottomInset - turnHeight),
      );
    }
    if (bottomSpacer !== spacer) {
      // Its layout event schedules the scroll that needs this space.
      setBottomSpacer(spacer);
      return;
    }
    if (Math.abs(size.spacer - spacer) > 1) return;

    const end = Math.max(0, size.content - size.viewport);

    if (anchorPending.current && question && !interacting.current) {
      const target = Math.max(
        0,
        question.y + list.getFirstItemOffset() - topInset,
      );
      if (end + 1 < target) return;
      list.scrollToOffset({ offset: target, animated: false });
      anchorPending.current = undefined;
      animateNext.current = false;
      requestedEnd.current = target;
      retries.current = MAX_SCROLL_RETRIES;
      schedule();
      return;
    }

    const distance = end - size.offset;
    // While following, the list is on its way to the end.
    setIsAtBottom(
      distance <= AT_BOTTOM_DISTANCE || (enabled && following.current),
    );
    if (distance <= 1) requestedEnd.current = null;

    if (restoreOffset.current !== null) {
      if (end < restoreOffset.current) return;
      list.scrollToOffset({ offset: restoreOffset.current, animated: false });
      restoreOffset.current = null;
      return;
    }

    if (!isPositioned && !needsLayout) {
      const isResting =
        !enabled || (distance <= 1 && settled.current.end === end);
      settled.current = {
        end,
        frames: isResting ? settled.current.frames + 1 : 0,
      };
      if (settled.current.frames >= SETTLED_FRAMES) setIsPositioned(true);
      else schedule();
    }

    const shouldFollow =
      enabled &&
      following.current &&
      distance > 1 &&
      (requestedEnd.current !== end || retries.current > 0);
    if (interacting.current) return;
    if (shouldFollow || explicitScroll.current) {
      const animated = animateNext.current;
      if (animated) retries.current = 0;
      else if (requestedEnd.current !== end)
        retries.current = MAX_SCROLL_RETRIES;
      else if (retries.current > 0) retries.current--;
      requestedEnd.current = end;
      gestureStarted.current = false;
      // scrollToEnd may first run an asynchronous scrollToIndex, which can
      // land after a drag or a new question. This offset is already measured.
      list.scrollToOffset({ offset: end, animated });
      if (retries.current > 0) schedule();
    }
    animateNext.current = false;
    explicitScroll.current = false;
  };
  useLayoutEffect(() => {
    reconcileRef.current = reconcile;
  });

  useLayoutEffect(() => {
    const old = previous.current;
    previous.current = { threadId, userId, isStreaming, isAwaitingAnswer };

    if (old.threadId !== threadId) {
      scrollRevision.current++;
      if (old.threadId) {
        positions.current.set(old.threadId, {
          offset: metrics.current.offset,
          following: following.current,
        });
      }
      const saved = threadId ? positions.current.get(threadId) : undefined;
      following.current = saved?.following ?? true;
      restoreOffset.current = saved && !saved.following ? saved.offset : null;
      anchorPending.current = undefined;
      roomFor.current = undefined;
      interacting.current = false;
      animateNext.current = false;
      requestedEnd.current = null;
      nearTop.current = false;
    } else if (
      isNewQuestion(messages, old.userId, isStreaming) ||
      (isAwaitingAnswer && !old.isAwaitingAnswer)
    ) {
      // Sending or regenerating always brings the reader to the question.
      scrollRevision.current++;
      following.current = true;
      restoreOffset.current = null;
      anchorPending.current = anchorLatestUserMessage ? userId : undefined;
      interacting.current = false;
      animateNext.current = true;
    } else if (
      anchorPending.current !== userId ||
      (old.isStreaming && !isStreaming)
    ) {
      // The question was taken back, or its run ended before it moved. It might
      // have no room and never reach the top.
      anchorPending.current = undefined;
    }
    schedule();
    // `messages` is only read when one of the values below changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    anchorLatestUserMessage,
    isAwaitingAnswer,
    isStreaming,
    schedule,
    threadId,
    userId,
  ]);

  useEffect(() => {
    const timer = setTimeout(() => setIsPositioned(true), MAX_HIDDEN_MS);
    return () => {
      clearTimeout(timer);
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    };
  }, []);

  const handleScroll = useCallback(
    ({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
      const { contentOffset, contentSize, layoutMeasurement } = nativeEvent;
      const size = metrics.current;
      size.offset = contentOffset.y;
      // Scroll events can arrive late, with sizes from before the last layout.
      size.content ||= contentSize.height;
      size.viewport ||= layoutMeasurement.height;

      // Negative while iOS bounces past the end, which still counts as the end.
      const distance = Math.max(0, size.content - size.viewport) - size.offset;
      if (interacting.current) {
        following.current = distance <= RESUME_FOLLOWING_DISTANCE;
      }
      setIsAtBottom(
        distance <= AT_BOTTOM_DISTANCE || (enabled && following.current),
      );
      if (interacting.current) {
        // Only the reader moves the list now.
      } else {
        // The platform moves the list by itself when content briefly shrinks.
        schedule();
      }

      const isNearTop =
        size.offset <= NEAR_TOP_DISTANCE && size.content > size.viewport;
      if (isNearTop && !nearTop.current) onScrolledToTop?.();
      nearTop.current = isNearTop;
    },
    [enabled, onScrolledToTop, schedule],
  );

  const handleScrollBeginDrag = useCallback(() => {
    scrollRevision.current++;
    interacting.current = true;
    gestureStarted.current = true;
    following.current = false;
    anchorPending.current = undefined;
    restoreOffset.current = null;
    requestedEnd.current = null;
    animateNext.current = false;
    explicitScroll.current = false;
  }, []);
  const settle = useCallback(() => {
    interacting.current = false;
    // An animated scroll can be interrupted before it arrives.
    requestedEnd.current = null;
    // A drag on content too short to move sends no scroll events.
    const { viewport, content, offset } = metrics.current;
    const distance = Math.max(0, content - viewport) - offset;
    if (distance <= RESUME_FOLLOWING_DISTANCE) following.current = true;
    schedule();
  }, [schedule]);
  const handleMomentumScrollBegin = useCallback(() => {
    interacting.current = gestureStarted.current;
    gestureStarted.current = false;
  }, []);

  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => {
      metrics.current.viewport = event.nativeEvent.layout.height;
      schedule();
    },
    [schedule],
  );
  const handleContentSizeChange = useCallback(
    (_width: number, height: number) => {
      metrics.current.content = height;
      schedule();
    },
    [schedule],
  );
  const handleFooterLayout = useCallback(
    (event: LayoutChangeEvent) => {
      metrics.current.footer = event.nativeEvent.layout.height;
      schedule();
    },
    [schedule],
  );
  const handleSpacerLayout = useCallback(
    (event: LayoutChangeEvent) => {
      metrics.current.spacer = event.nativeEvent.layout.height;
      schedule();
    },
    [schedule],
  );

  const scrollToBottom = useCallback(
    (animated = true) => {
      following.current = true;
      interacting.current = false;
      anchorPending.current = undefined;
      restoreOffset.current = null;
      explicitScroll.current = true;
      animateNext.current = animated;
      schedule();
    },
    [schedule],
  );

  return {
    scrollViewRef,
    isAtBottom,
    isPositioned,
    bottomSpacer,
    scrollToBottom,
    handleScroll,
    handleLayout,
    handleContentSizeChange,
    handleFooterLayout,
    handleSpacerLayout,
    handleScrollBeginDrag,
    handleScrollEndDrag: settle,
    handleMomentumScrollBegin,
    handleMomentumScrollEnd: settle,
    handleCommitLayout: schedule,
  };
}

function findLatestUserIndex(messages: Message[]): number {
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index].role === "user") return index;
  }
  return -1;
}

function latestUserId(messages: Message[]): string | undefined {
  return messages[findLatestUserIndex(messages)]?.id;
}

/**
 * Whether the latest user message was just sent. It can also change because
 * history loaded, or because an unsent message was taken back.
 */
function isNewQuestion(
  messages: Message[],
  oldUserId: string | undefined,
  isStreaming: boolean,
): boolean {
  const index = findLatestUserIndex(messages);
  if (index < 0 || messages[index].id === oldUserId) return false;
  if (oldUserId === undefined) {
    return isStreaming || index === messages.length - 1;
  }
  return messages.some((message) => message.id === oldUserId);
}
