import { useAgent } from "../../hooks/use-agent";
import { useAgentMessages } from "../../hooks/use-agent-messages";
import { useDraft } from "../../hooks/use-draft";
import { useAjoraHaptics } from "../../hooks/use-haptics";
import { useIsReconnecting } from "../../hooks/use-is-reconnecting";
import { useHistory } from "../../hooks/use-history";
import { useSuggestions } from "../../hooks/use-suggestions";
import { AjoraChatView, AjoraChatViewProps } from "./AjoraChatView";
import { AjoraChatInputProps } from "./AjoraChatInput";
import {
  AjoraChatConfigurationProvider,
  AjoraChatLabels,
  useAjoraChatConfiguration,
} from "../../providers/AjoraChatConfigurationProvider";
import { AjoraError, DEFAULT_AGENT_ID, randomUUID } from "../../../shared";
import { AjoraCoreErrorCode, Suggestion, toRunError } from "../../../core";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { StyleSheet, View } from "react-native";
import { merge } from "ts-deepmerge";
import { useAjora } from "../../providers/AjoraProvider";
import { useAjoraTheme } from "../../providers/AjoraThemeProvider";
import type { AjoraCoreReact } from "../../lib/react-core";
import {
  mediaPart,
  type AbstractAgent,
  type UserMessage,
} from "../../../ag-ui";
import { renderSlot, SlotValue } from "../../lib/slots";
import {
  computeRegenerateSlice,
  dropFailedAnswer,
  untilLastQuestion,
} from "../../lib/regenerate-slice";
import { getUserMessageText, toPlainMentions } from "../../lib/message-text";
import { ChatSheetProvider } from "../sheets/SheetHost";
import UserMessageActionSheet from "../sheets/UserMessageActionSheet";
import { BottomSheetModal } from "@gorhom/bottom-sheet";
import * as Clipboard from "expo-clipboard";
import { DEFAULT_MODEL_ID } from "../../../shared/constants";
import { AjoraRenderBoundary } from "../AjoraRenderBoundary";
import AjoraChatErrorMessage from "./AjoraChatErrorMessage";
import type { DescribeError } from "../../lib/describe-error";
import type { FileAttachment } from "../../lib/fileSystem";
import type { AjoraTextRenderer } from "../../types";

type UserMessageContent = UserMessage["content"];
type UserMessageContentPart = Exclude<UserMessageContent, string>[number];

/**
 * Build the ag-ui multimodal `content` for a user message. Text-only inputs
 * stay as a plain string (simpler wire format, no backend re-work); any
 * attachments upgrade the payload to an array with a part for each of them.
 *
 * Callers must guarantee every attachment has `remoteUrl` set — the chat
 * input's `canSend` gate blocks send while any upload is in flight or errored,
 * so every attachment reaching this helper should already be terminal. Any
 * attachment still missing a URL is dropped defensively rather than sending a
 * half-formed payload.
 */
function buildUserMessageContent(
  text: string,
  attachments: FileAttachment[] | undefined,
): UserMessageContent {
  if (!attachments || attachments.length === 0) return text;

  const parts: UserMessageContentPart[] = [];
  if (text.length > 0) {
    parts.push({ type: "text", text });
  }
  for (const a of attachments) {
    if (!a.remoteUrl) continue;
    parts.push(
      mediaPart(
        { type: "url", value: a.remoteUrl, mimeType: a.mimeType },
        { id: a.remoteKey, filename: a.displayName },
      ),
    );
  }
  // Fallback if every attachment was somehow URL-less.
  return parts.length > 0 ? parts : text;
}

export type AjoraChatProps = Omit<
  AjoraChatViewProps,
  | "messages"
  | "isRunning"
  | "suggestions"
  | "suggestionLoadingIndexes"
  | "onSelectSuggestion"
> & {
  agentId?: string;
  modelId?: string;
  threadId?: string;
  /**
   * The thread has no messages yet, so the chat opens with the empty state
   * instead of the loading state. Defaults to `true` without a `threadId`.
   */
  isNewThread?: boolean;
  labels?: Partial<AjoraChatLabels>;
  chatView?: SlotValue<typeof AjoraChatView>;
  isModalDefaultOpen?: boolean;
  isLoading?: boolean;
  starterSuggestions?: Suggestion[];
  /** Shown after the last answer instead of the configured suggestions. Pass
   *  an empty array to show none. */
  suggestions?: Suggestion[];
  /** Whether message text can be selected with a long press. Defaults to the
   *  markdown renderer's own setting. */
  textSelectable?: boolean;

  // ========================================================================
  // Behavior Callbacks
  // ========================================================================

  /** Called when a message is long pressed */
  onMessageLongPress?: (message: any) => void;
  /** Called once when a message could not be sent or answered. */
  onSendError?: (error: AjoraError) => void;
  /**
   * What to show for an error, e.g. a "Sign in" button for an expired session.
   * Return `undefined` to keep the default.
   */
  describeError?: DescribeError;
  /** Renderer applied to both user and assistant messages unless a
      side-specific renderer is provided. */
  textRenderer?: AjoraTextRenderer;
  /** Overrides `textRenderer` for user messages only. */
  userTextRenderer?: AjoraTextRenderer;
  /** Overrides `textRenderer` for assistant messages only. */
  assistantTextRenderer?: AjoraTextRenderer;
};

/** Why the last answer is missing or incomplete, and what "Try again" does. */
interface ChatFailure {
  error: AjoraError;
  /**
   * - `run`: ask again.
   * - `resume`: the connection broke, but the server may have finished the
   *   answer. Fetch it, and ask again only if there is none.
   * - `draft`: the message is back in the composer, so Send is the only retry.
   * - `regenerate`: the earlier answer is back. Regenerate this message again.
   */
  recovery: "run" | "resume" | "draft" | { regenerate: string };
}

/**
 * A chat with an agent. Whatever fails inside, down to a missing agent or a
 * component that throws, is shown in place of the chat and reported to
 * `onError` of the provider; it does not reach the app around it.
 */
export function AjoraChat(props: AjoraChatProps) {
  const { ajora } = useAjora();
  const config = useAjoraChatConfiguration();
  const agentId = props.agentId ?? config?.agentId ?? DEFAULT_AGENT_ID;
  const threadId = props.threadId ?? config?.threadId;

  return (
    <AjoraRenderBoundary
      resetKey={[agentId, threadId, ...Object.keys(ajora.agents)].join()}
      onError={(error, componentStack) =>
        void ajora.emitError({
          error,
          code: AjoraCoreErrorCode.RENDER_FAILED,
          context: { agentId, componentStack },
        })
      }
      fallback={(error, retry) => (
        <AjoraChatConfigurationProvider
          labels={props.labels}
          describeError={props.describeError}
        >
          <CrashedChat error={error} onRetry={retry} />
        </AjoraChatConfigurationProvider>
      )}
    >
      <AjoraChatInner {...props} />
    </AjoraRenderBoundary>
  );
}

function CrashedChat({
  error,
  onRetry,
}: {
  error: unknown;
  onRetry: () => void;
}) {
  const { colors } = useAjoraTheme();
  return (
    <View style={[styles.crashed, { backgroundColor: colors.background }]}>
      <AjoraChatErrorMessage
        variant="page"
        error={AjoraError.from(error)}
        onRetry={onRetry}
      />
    </View>
  );
}

function AjoraChatInner({
  agentId,
  modelId,
  threadId,
  labels,
  chatView,
  isModalDefaultOpen,
  isLoading = false,
  isNewThread,
  starterSuggestions,
  suggestions: controlledSuggestions,
  textSelectable,
  describeError,
  ...props
}: AjoraChatProps) {
  // Check for existing configuration provider
  const existingConfig = useAjoraChatConfiguration();

  // Apply priority: props > existing config > defaults
  const resolvedAgentId =
    agentId ?? existingConfig?.agentId ?? DEFAULT_AGENT_ID;

  const resolvedThreadId = useMemo(
    () => threadId ?? existingConfig?.threadId ?? randomUUID(),
    [threadId, existingConfig?.threadId],
  );

  const { agent } = useAgent({ agentId: resolvedAgentId });
  const messages = useAgentMessages({ agentId: resolvedAgentId });
  const isReconnecting = useIsReconnecting({ agentId: resolvedAgentId });
  const { ajora } = useAjora();

  // Resolve a real model id. Consumers commonly initialise
  // their model selection state to the placeholder string `"default"` and
  // rely on us to fall back to a real registered model. A naive
  // `modelId ?? DEFAULT_MODEL_ID` chain returns `"default"` verbatim — which
  // gets forwarded to the runtime as `model: "default"` and silently fails
  // the request, manifesting as "click does nothing" in the chat UI.
  //
  // Prefer a FREE model in the fallback: a paid default invites the backend
  // to rate-limit free-plan users on their very first message (the model id
  // is propagated back to the parent via onModelSelect, then forwarded as
  // forwardedProps.model, then refused because it needs a paid plan).
  // Paid users will always pick their preferred model explicitly, so a free
  // default costs them nothing.
  const resolvedModelId = useMemo(() => {
    const candidate = modelId ?? existingConfig?.modelId;
    if (candidate && candidate !== DEFAULT_MODEL_ID) return candidate;

    const freeModel = ajora.models?.find(
      (m) => m.tier === "free" || m.tier?.toLowerCase() === "free",
    );
    return (
      freeModel?.id ?? ajora.models?.[0]?.id ?? candidate ?? DEFAULT_MODEL_ID
    );
  }, [modelId, existingConfig?.modelId, ajora.models]);

  // Load persisted messages for the active thread. The hook handles initial
  // load on threadId change, pagination via loadMore, and stale-thread races.
  const {
    isLoading: isLoadingHistory,
    isLoadingMore: isLoadingMoreHistory,
    hasMore: hasMoreHistory,
    loadMore: loadEarlierMessages,
    error: historyError,
    retry: retryHistory,
  } = useHistory({
    agentId: resolvedAgentId,
    threadId: resolvedThreadId,
  });

  const { suggestions: autoSuggestions, isLoading: isSuggestionsLoading } =
    useSuggestions({
      agentId: resolvedAgentId,
    });

  const {
    inputProps: providedInputProps,
    messageView: providedMessageView,
    suggestionView: providedSuggestionView,
    textRenderer,
    userTextRenderer,
    assistantTextRenderer,
    ...restProps
  } = props;

  // Sheet ref
  const userMessageSheetRef = React.useRef<BottomSheetModal>(null);
  const [selectedUserMessage, setSelectedUserMessage] = React.useState<
    UserMessage | undefined
  >();
  const [failure, setFailure] = useState<ChatFailure | null>(null);
  const clearFailure = useCallback(() => setFailure(null), []);

  // Tracks whether the user has an in-flight message send. Distinct from
  // `agent.isRunning`, which also flips true while `connectAgent` holds an
  // SSE stream open during thread attach — that would incorrectly surface a
  // stop button when simply opening a thread.
  const [isSending, setIsSending] = useState(false);
  /** The thread whose live answer, if it had one, is complete. */
  const [connection, setConnection] = useState<{
    agent: AbstractAgent;
    threadId: string;
  }>();

  useEffect(() => {
    if (
      (!modelId || modelId === "default") &&
      resolvedModelId &&
      providedInputProps?.onModelSelect
    ) {
      if (providedInputProps.selectedModelId !== resolvedModelId) {
        const fallbackModel = ajora.models?.find(
          (m) => m.id === resolvedModelId,
        );
        if (fallbackModel) {
          providedInputProps.onModelSelect(fallbackModel);
        }
      }
    }
    // NOTE: `ajora.models` is intentionally excluded — it's a getter whose
    // reference changes whenever the internal array is replaced.
    // `resolvedModelId` already depends on `ajora.models` via its own useMemo,
    // so changes propagate through `resolvedModelId` without needing the
    // unstable getter here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    modelId,
    resolvedModelId,
    providedInputProps?.selectedModelId,
    providedInputProps?.onModelSelect,
  ]);

  // Use a ref for resolvedModelId so the connect effect reads the latest
  // value without re-firing when the user picks a different model. Model
  // changes only matter for `runAgent`, not `connectAgent`.
  const resolvedModelIdRef = React.useRef(resolvedModelId);
  resolvedModelIdRef.current = resolvedModelId;

  /**
   * Join an answer that the server is still writing for this thread, e.g. after
   * the app was closed. Most threads have none, and not every server supports
   * it, so a request that fails is only reported to the app. An answer that
   * arrived in part and then broke off is shown as such.
   *
   * A server may send an empty run if there is none, so that a run has started
   * says nothing. `done` resolves when it is complete.
   */
  const connectToLiveAnswer = useCallback(() => {
    let isIgnored = false;
    let hasStarted = false;
    let isShown = false;
    const show = (error: AjoraError, recovery: ChatFailure["recovery"]) => {
      if (!isIgnored && hasStarted && error.kind !== "aborted") {
        isShown = true;
        setFailure({ error, recovery });
      }
    };
    const subscription = agent.subscribe({
      onRunStartedEvent: () => {
        hasStarted = true;
        // The run that failed is not the last one of the thread.
        if (!isIgnored) setFailure(null);
      },
      onRunErrorEvent: ({ event }) => show(toRunError(event), "run"),
    });
    const ignore = () => {
      isIgnored = true;
      subscription.unsubscribe();
    };
    const done = ajora
      .connectAgent({ agent, modelId: resolvedModelIdRef.current })
      .then(
        () => undefined,
        (cause) => {
          const error = AjoraError.from(cause);
          show(error, "resume");
          return error;
        },
      )
      .then((error) => ({ error, isShown }))
      .finally(ignore);
    return { done, ignore };
  }, [agent, ajora]);

  useEffect(() => {
    const knownAgents = Object.keys(ajora.agents ?? {});
    const isRegistered = knownAgents.includes(resolvedAgentId);
    if (!isRegistered && knownAgents.length === 0 && ajora.runtimeUrl) {
      // Agents not populated yet — the effect will re-fire when they arrive
      // (via the `agent` dep flipping from provisional to real).
      return;
    }

    agent.threadId = resolvedThreadId;
    setFailure(null);
    const connection = connectToLiveAnswer();
    let isCurrent = true;
    void connection.done.then(({ isShown }) => {
      // After an answer that broke off, the server may still be writing.
      if (isCurrent && !isShown) {
        setConnection({ agent, threadId: resolvedThreadId });
      }
    });

    return () => {
      isCurrent = false;
      setConnection(undefined);
      connection.ignore();
      // Detach the active run so the in-flight stream stops pushing events
      // into an agent we're about to swap out. `detachActiveRun` is the
      // ag-ui idiomatic way to cancel a running subscription without
      // tearing down the agent itself.
      void agent.detachActiveRun?.().catch(() => {
        /* swallow: detach races are benign on unmount */
      });
    };
    // NOTE: `connectToLiveAnswer` only depends on `agent` and `ajora`.
    //
    // NOTE: resolvedModelId is intentionally excluded — it's read via ref.
    // Re-connecting on model change is wasteful (model only matters for
    // runAgent) and causes isRunning to stay true, blocking input.
    //
    // NOTE: `ajora.agents` and `ajora.runtimeUrl` are intentionally excluded.
    // They are getters whose references change when the internal object is
    // replaced (e.g. after runtime /info). The `agent` dep already captures
    // the agents-populated transition because useAgent recalculates its memo
    // on `ajora.agents` change, returning a new (real) agent instance. Adding
    // the raw getters here creates a duplicate trigger that races the connect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolvedThreadId, agent, ajora, resolvedAgentId]);

  // An app that passes its own `value` keeps the text itself.
  const consumerControlsInput = providedInputProps?.value !== undefined;
  const isUpToDate =
    connection?.agent === agent &&
    connection.threadId === resolvedThreadId &&
    !isLoadingHistory &&
    !historyError;
  const isNew = isNewThread ?? !(threadId ?? existingConfig?.threadId);
  const { drafts } = useAjora();
  const { slot, draft, setText, setAttachments } = useDraft({
    agent,
    agentId: resolvedAgentId,
    threadId: resolvedThreadId,
    isNew: isNew && messages.length === 0,
    isUpToDate,
  });
  const slotRef = useRef(slot);
  slotRef.current = slot;

  // Runs awaited below, newest included. Stopping removes them, which marks
  // their rejection as the user's doing: fetch implementations reject an
  // aborted request with different errors, so the error itself cannot tell.
  const pendingRunsRef = useRef(new Set<object>());
  const { onSendError } = props;

  const awaitRun = useCallback(
    async (
      start: () => Promise<unknown>,
      onFailure?: (error: AjoraError) => ChatFailure["recovery"] | undefined,
    ) => {
      const run = {};
      pendingRunsRef.current.add(run);
      setIsSending(true);
      // A server that fails partway sends RUN_ERROR and ends the stream
      // normally, so the run itself does not reject.
      let runError: AjoraError | undefined;
      const errorSubscription = agent.subscribe({
        onRunErrorEvent: ({ event }) => {
          runError = toRunError(event);
        },
      });
      try {
        await start();
        if (runError) throw runError;
      } catch (cause) {
        if (!pendingRunsRef.current.has(run)) return;
        const error = AjoraError.from(cause);
        if (error.kind === "aborted") return;
        const recovery =
          onFailure?.(error) ??
          (error.kind === "interrupted" ? "resume" : "run");
        setFailure({ error, recovery });
        onSendError?.(error);
      } finally {
        errorSubscription.unsubscribe();
        pendingRunsRef.current.delete(run);
        setIsSending(pendingRunsRef.current.size > 0);
      }
    },
    [agent, onSendError],
  );

  const runCurrentAgent = useCallback(
    /** @param onNotStarted The runtime never took the request. */
    (onNotStarted?: () => ChatFailure["recovery"] | undefined) => {
      let hasStarted = false;
      const start = async () => {
        const { unsubscribe } = agent.subscribe({
          onRunStartedEvent: () => {
            hasStarted = true;
            drafts.confirm(new Set(agent.messages.map(({ id }) => id)));
          },
        });
        try {
          await ajora.runAgent({ agent, modelId: resolvedModelId });
        } finally {
          unsubscribe();
        }
      };
      return awaitRun(start, () =>
        hasStarted ? undefined : onNotStarted?.(),
      );
    },
    [agent, ajora, awaitRun, drafts, resolvedModelId],
  );

  // An approval that was open when the app was closed can be given again.
  useEffect(() => {
    if (!isUpToDate) return;
    const resumed = ajora.resumeToolCalls({
      agent,
      modelId: resolvedModelIdRef.current,
    });
    if (resumed) void awaitRun(() => resumed);
  }, [agent, ajora, awaitRun, isUpToDate]);

  const activeThreadIdRef = useRef(resolvedThreadId);
  activeThreadIdRef.current = resolvedThreadId;

  const onSubmitInput = useCallback(
    async (
      value: string,
      attachments?: FileAttachment[],
      restore?: () => boolean,
    ) => {
      clearFailure();
      const messageId = consumerControlsInput
        ? randomUUID()
        : drafts.send(slot, resolvedThreadId, {
            text: value,
            attachments: attachments ?? [],
          });
      const putBack = () => {
        // A composer without it may not show the draft.
        if (!restore) return false;
        if (consumerControlsInput) return restore();
        if (!drafts.isBlank(slotRef.current)) return false;
        drafts.takeBack(slot, messageId);
        return true;
      };
      agent.addMessage({
        id: messageId,
        role: "user",
        content: buildUserMessageContent(value, attachments),
      });
      await runCurrentAgent(() => {
        // The message lives in exactly one place: back in the composer if the
        // runtime never took it and the composer is free, else the transcript.
        if (
          activeThreadIdRef.current === resolvedThreadId &&
          putBack()
        ) {
          agent.setMessages(agent.messages.filter((m) => m.id !== messageId));
          return "draft";
        }
        return undefined;
      });
      drafts.endSending(messageId);
    },
    [
      agent,
      clearFailure,
      runCurrentAgent,
      consumerControlsInput,
      drafts,
      resolvedThreadId,
      slot,
    ],
  );

  const handleSelectSuggestion = useCallback(
    async (suggestion: Suggestion) => {
      clearFailure();
      agent.addMessage({
        id: randomUUID(),
        role: "user",
        content: suggestion.message,
      });

      await runCurrentAgent();
    },
    [agent, clearFailure, runCurrentAgent],
  );

  const stopCurrentRun = useCallback(() => {
    pendingRunsRef.current.clear();
    try {
      ajora.stopAgent({ agent });
    } catch (error) {
      console.error("AjoraChat: stopAgent failed", error);
      try {
        agent.abortRun();
      } catch (abortError) {
        console.error("AjoraChat: abortRun fallback failed", abortError);
      }
    }
  }, [agent, ajora]);

  const handleRegenerate = useCallback(
    async (messageToRegenerate: { id: string }) => {
      clearFailure();
      const slice = computeRegenerateSlice(
        agent.messages,
        messageToRegenerate.id,
      );
      if (!slice) {
        console.warn(
          "AjoraChat: cannot regenerate — message id not found or no user anchor",
        );
        return;
      }

      const earlierMessages = [...agent.messages];
      const { threadId } = agent;
      // setMessages (not in-place mutation) so onMessagesChanged fires and
      // the UI clears the stale assistant bubble before the new run streams.
      agent.setMessages(slice.messagesToKeep);

      await runCurrentAgent(() => {
        const isUnchanged =
          agent.threadId === threadId &&
          agent.messages.at(-1)?.id === slice.messagesToKeep.at(-1)?.id;
        if (!isUnchanged) return undefined;
        // The runtime still has the earlier answer too.
        agent.setMessages(earlierMessages);
        return { regenerate: messageToRegenerate.id };
      });
    },
    [agent, clearFailure, runCurrentAgent],
  );

  const recovery = failure?.recovery;
  const handleRetryError = useCallback(async () => {
    if (typeof recovery === "object") {
      return handleRegenerate({ id: recovery.regenerate });
    }
    clearFailure();
    const shownMessages = agent.messages;

    if (recovery === "resume") {
      // Asking again right away could do things twice that the agent did after
      // the connection broke.
      const threadId = agent.threadId;
      const attempt = {};
      pendingRunsRef.current.add(attempt);
      setIsSending(true);
      const result = await fetchMissedAnswer(ajora, agent, connectToLiveAnswer);
      const isCurrent =
        pendingRunsRef.current.delete(attempt) && agent.threadId === threadId;
      setIsSending(pendingRunsRef.current.size > 0);
      if (!isCurrent || result.isShown) return;
      if (result.error) {
        agent.setMessages(shownMessages);
        setFailure({ error: result.error, recovery });
        return;
      }
      const last = agent.messages
        .filter(({ role }) => role !== "reasoning")
        .at(-1);
      if (last?.role !== "user") return;
    }

    // Otherwise the model would continue the unfinished answer, or its provider
    // reject a conversation that ends with one.
    agent.setMessages(dropFailedAnswer(shownMessages));
    await runCurrentAgent();
  }, [
    agent,
    ajora,
    clearFailure,
    connectToLiveAnswer,
    handleRegenerate,
    recovery,
    runCurrentAgent,
  ]);

  const handleMessageLongPress = useCallback((message: any) => {
    if (message.role === "user") {
      setSelectedUserMessage(message as UserMessage);
      userMessageSheetRef.current?.present();
    }
  }, []);

  const handleCopyMessage = useCallback(async (message: UserMessage) => {
    const text = toPlainMentions(getUserMessageText(message.content));
    if (text) await Clipboard.setStringAsync(text);
    userMessageSheetRef.current?.dismiss();
  }, []);

  const handleActionRegenerate = useCallback(
    (message: UserMessage) => {
      handleRegenerate(message);
      userMessageSheetRef.current?.dismiss();
    },
    [handleRegenerate],
  );

  const mergedProps = merge(
    {
      isRunning: agent.isRunning,
      isReconnecting,
      // Surface initial-load progress to the chat view so it can show a
      // loading indicator instead of an empty-state flash on thread switch.
      isLoading: isLoading || (isLoadingHistory && !isNew),
      isLoadingEarlier: isLoadingMoreHistory,
      hasEarlierMessages: hasMoreHistory,
      onLoadEarlier: hasMoreHistory ? loadEarlierMessages : undefined,
      historyError,
      onRetryHistory: retryHistory,
      threadId: resolvedThreadId,
      suggestions: controlledSuggestions ?? autoSuggestions,
      isSuggestionsLoading: isSuggestionsLoading && !controlledSuggestions,
      starterSuggestions,
      onSelectSuggestion: handleSelectSuggestion,
      suggestionView: providedSuggestionView,

      onRegenerate: handleRegenerate,
      onMessageLongPress: handleMessageLongPress,
      textRenderer,
      userTextRenderer,
      assistantTextRenderer,
      error: failure?.error,
      isDraftRestored: failure?.recovery === "draft",
      isAnswerRestored: typeof failure?.recovery === "object",
      onRetryError:
        failure?.recovery === "draft" ? undefined : handleRetryError,
    },
    {
      ...restProps,
      // Adapt messageView if string (className) - RN doesn't support className strings for Views directly
      // but we keep the logic for consistency if user passes custom components
      ...(providedMessageView !== undefined
        ? { messageView: providedMessageView }
        : {}),
    },
  );

  const providedStopHandler = providedInputProps?.onStop;
  const hasMessages = messages.length > 0;
  // Gate the stop button on user-initiated sends only. `agent.isRunning`
  // also flips true during `connectAgent`'s thread-attach stream, which is
  // not something the user should be able to "stop" from the input.
  // An app that starts a run itself declares it with `inputProps.isRunning`.
  const isResponding = isSending || providedInputProps?.isRunning === true;
  const shouldAllowStop = isResponding && hasMessages;
  const { impactLight } = useAjoraHaptics();
  useEffect(() => {
    if (isResponding && messages.at(-1)?.role === "assistant") impactLight();
  }, [isResponding, messages, impactLight]);

  const effectiveStopHandler = shouldAllowStop
    ? (providedStopHandler ?? stopCurrentRun)
    : providedStopHandler;

  const finalInputProps = {
    ...providedInputProps,
    onSubmitMessage: onSubmitInput,
    onStop: effectiveStopHandler,
    isRunning: isResponding,
    ...(consumerControlsInput
      ? {}
      : {
          value: draft.text,
          onChange: setText,
          attachmentDraft: {
            key: `${slot} ${draft.revision}`,
            attachments: draft.attachments,
            onChange: setAttachments,
          },
        }),
  } as Partial<AjoraChatInputProps> & {
    onSubmitMessage: NonNullable<AjoraChatInputProps["onSubmitMessage"]>;
  };

  finalInputProps.mode = isResponding
    ? "processing"
    : (finalInputProps.mode ?? "input");

  const finalProps = {
    ...mergedProps,
    messages,
    inputProps: finalInputProps,
  } as AjoraChatViewProps;

  // Always create a provider with merged values
  // This ensures priority: props > existing config > defaults
  const RenderedChatView = renderSlot(chatView, AjoraChatView, finalProps);

  return (
    <AjoraChatConfigurationProvider
      agentId={resolvedAgentId}
      threadId={resolvedThreadId}
      labels={labels}
      isModalDefaultOpen={isModalDefaultOpen}
      textSelectable={textSelectable}
      describeError={describeError}
    >
      <ChatSheetProvider
        sheet={
          <UserMessageActionSheet
            ref={userMessageSheetRef}
            message={selectedUserMessage}
            onRegenerate={handleActionRegenerate}
            onCopy={handleCopyMessage}
          />
        }
      >
        {RenderedChatView}
      </ChatSheetProvider>
    </AjoraChatConfigurationProvider>
  );
}

interface ConnectionResult {
  error?: AjoraError;
  /** The user sees why it failed already. */
  isShown: boolean;
}

/**
 * After a broken connection: load what the server has saved since, and join the
 * answer if it is still being written. The result has an error if the server
 * could not be reached, so that it is unknown whether there is an answer.
 */
async function fetchMissedAnswer(
  ajora: AjoraCoreReact,
  agent: AbstractAgent,
  connect: () => { done: Promise<ConnectionResult> },
): Promise<ConnectionResult> {
  const isInconclusive = ({ kind }: AjoraError) =>
    kind === "network" || kind === "interrupted";

  // The server sends the whole answer again. Merged into the part that arrived,
  // it would show up twice.
  agent.setMessages(untilLastQuestion(agent.messages));
  try {
    await ajora.loadHistory({ agent, threadId: agent.threadId });
  } catch (cause) {
    const error = AjoraError.from(cause);
    // Anything else means that the server keeps no history.
    if (isInconclusive(error)) return { error, isShown: false };
  }
  const { error, isShown } = await connect().done;
  return {
    error: error && isInconclusive(error) ? error : undefined,
    isShown,
  };
}

const styles = StyleSheet.create({
  crashed: {
    flex: 1,
    justifyContent: "center",
  },
});

export namespace AjoraChat {
  export const View = AjoraChatView;
}
