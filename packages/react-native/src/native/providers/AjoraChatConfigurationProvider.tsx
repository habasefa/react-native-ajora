import React, {
  createContext,
  useContext,
  ReactNode,
  useMemo,
  useState,
} from "react";
import { DEFAULT_AGENT_ID, randomUUID } from "../../shared";
import { DEFAULT_MODEL_ID } from "../../shared/constants";
import type { DescribeError } from "../lib/describe-error";

// Default labels
export const AjoraChatDefaultLabels = {
  chatInputPlaceholder: "Type a message...",
  /** @deprecated Not used by any bundled control. */
  chatInputToolbarStartTranscribeButtonLabel: "Transcribe",
  /** @deprecated Not used by any bundled control. */
  chatInputToolbarCancelTranscribeButtonLabel: "Cancel",
  /** @deprecated Not used by any bundled control. */
  chatInputToolbarFinishTranscribeButtonLabel: "Finish",
  chatInputToolbarAddButtonLabel: "Add photos or files",
  chatInputToolbarToolsButtonLabel: "Tools",
  attachmentRetryLabel: "Retry upload",
  assistantMessageToolbarCopyCodeLabel: "Copy",
  assistantMessageToolbarCopyCodeCopiedLabel: "Copied",
  assistantMessageToolbarCopyMessageLabel: "Copy",
  assistantMessageToolbarThumbsUpLabel: "Good response",
  assistantMessageToolbarThumbsDownLabel: "Bad response",
  assistantMessageToolbarReadAloudLabel: "Read aloud",
  assistantMessageToolbarRegenerateLabel: "Regenerate",
  toolCallRunningLabel: "Running",
  toolCallCompleteLabel: "Done",
  toolCallFailedLabel: "Failed",
  toolCallArgumentsLabel: "Arguments",
  toolCallResultLabel: "Result",
  assistantMessageThoughtsLabel: "Thoughts",
  assistantMessageThoughtsDurationLabel: "Thought for",
  userMessageToolbarCopyMessageLabel: "Copy",
  userMessageToolbarEditMessageLabel: "Edit",
  chatDisclaimerText: "AI can make mistakes. Check important info.",
  chatToggleOpenLabel: "Open chat",
  chatToggleCloseLabel: "Close chat",
  modalHeaderTitle: "Ajora Chat",
  // Chat header labels
  chatHeaderTitle: "Chat",
  chatHeaderMenuButtonLabel: "Open menu",
  chatHeaderNewThreadButtonLabel: "New chat",
  // Thread drawer labels
  threadDrawerTitle: "Chats",
  threadDrawerNewButtonLabel: "New Chat",
  threadDrawerEmptyTitle: "No conversations yet",
  threadDrawerEmptySubtitle: "Start a new chat to begin",
  threadDrawerDeleteConfirmTitle: "Delete chat?",
  threadDrawerDeleteConfirmMessage: "This action cannot be undone.",
  threadDrawerDeleteConfirmButton: "Delete",
  threadDrawerDeleteCancelButton: "Cancel",
  // Chat empty state labels
  chatEmptyStateTitle: "How can I help you today?",
  chatEmptyStateSubtitle: "Ask me anything",
  // Chat loading state labels
  chatLoadingConnecting: "Connecting...",
  chatLoadingMessages: "Loading messages...",
  chatLoadingThinking: "Thinking...",
  chatLoadingReconnecting: "Reconnecting...",
  chatLoadEarlierLabel: "Load earlier messages",
  // Error labels, by the `kind` of an AjoraError
  errorNetwork: "Can't reach the server. Check your connection and try again.",
  errorTimeout: "This is taking longer than it should. Try again.",
  errorInterrupted:
    "The connection was lost, so this answer may be incomplete.",
  errorUnauthorized: "Your session has expired. Sign in again to continue.",
  errorForbidden: "You don't have access to this.",
  errorNotFound: "This isn't available anymore.",
  errorRateLimit: "Too many requests right now. Try again in a moment.",
  errorTooLarge:
    "This is too long to process. Shorten your message or start a new chat.",
  errorInvalidRequest:
    "This couldn't be processed. Try changing your message.",
  errorOverloaded: "The assistant is very busy right now. Try again soon.",
  errorConfiguration: "The chat isn't available right now.",
  /** Every other kind */
  errorGeneric: "Something went wrong. Try again.",
  // Error labels, by place
  errorTitle: "Something went wrong",
  errorHistoryTitle: "Couldn't load this chat",
  errorNotSent: "Your message wasn't sent.",
  errorMessageUnavailable: "This message couldn't be displayed.",
  errorRetry: "Try again",
  /** `{time}` becomes e.g. "45s" or "12 min". */
  errorRetryIn: "Try again in {time}",
  /** Only in development builds */
  /** `{count}` becomes the limit. */
  attachmentTooManyError: "You can attach up to {count} files.",
  /** `{name}` becomes the file's name, `{size}` the limit, e.g. "10 MB". */
  attachmentTooLargeError: "{name} is larger than {size}.",
  /** `{name}` becomes the file's name. */
  attachmentTypeError: "{name} isn't a supported file type.",
  attachmentSelectionError: "Couldn't add the file. Try again.",
  attachmentCameraDenied: "Allow camera access in Settings to take a photo.",
  attachmentPhotosDenied: "Allow photo access in Settings to choose a photo.",
  openSettings: "Open Settings",
  errorDismiss: "Dismiss",
};

export type AjoraChatLabels = typeof AjoraChatDefaultLabels;

// Define the full configuration interface
export interface AjoraChatConfigurationValue {
  labels: AjoraChatLabels;
  agentId: string;
  threadId: string;
  modelId: string;

  isModalOpen: boolean;
  setModalOpen: (open: boolean) => void;

  /** See `textSelectable` on `AjoraChat`. */
  textSelectable?: boolean;

  /** See `describeError` on `AjoraChat`. */
  describeError?: DescribeError;
}

// Create the configuration context
const AjoraChatConfiguration =
  createContext<AjoraChatConfigurationValue | null>(null);

// Provider props interface
export interface AjoraChatConfigurationProviderProps {
  children: ReactNode;
  labels?: Partial<AjoraChatLabels>;

  agentId?: string;
  threadId?: string;
  modelId?: string;

  isModalDefaultOpen?: boolean;
  textSelectable?: boolean;
  /**
   * What to show for an error, e.g. a "Sign in" button for an expired session.
   * Return `undefined` to keep the default.
   */
  describeError?: DescribeError;
}

// Provider component
export const AjoraChatConfigurationProvider: React.FC<
  AjoraChatConfigurationProviderProps
> = ({
  children,
  labels,
  agentId,
  threadId,
  modelId,
  isModalDefaultOpen,
  textSelectable,
  describeError,
}) => {
  const parentConfig = useContext(AjoraChatConfiguration);
  const resolvedTextSelectable = textSelectable ?? parentConfig?.textSelectable;

  const resolvedDescribeError = describeError ?? parentConfig?.describeError;

  const mergedLabels: AjoraChatLabels = useMemo(
    () => ({
      ...AjoraChatDefaultLabels,
      ...(parentConfig?.labels ?? {}),
      ...(labels ?? {}),
    }),
    [labels, parentConfig?.labels],
  );

  const resolvedAgentId = agentId ?? parentConfig?.agentId ?? DEFAULT_AGENT_ID;

  const resolvedModelId = modelId ?? parentConfig?.modelId ?? DEFAULT_MODEL_ID;

  const resolvedThreadId = useMemo(() => {
    if (threadId) {
      return threadId;
    }
    if (parentConfig?.threadId) {
      return parentConfig.threadId;
    }
    return randomUUID();
  }, [threadId, parentConfig?.threadId]);

  const [internalModalOpen, setInternalModalOpen] = useState<boolean>(
    parentConfig?.isModalOpen ?? isModalDefaultOpen ?? true,
  );

  const resolvedIsModalOpen = parentConfig?.isModalOpen ?? internalModalOpen;
  const resolvedSetModalOpen =
    parentConfig?.setModalOpen ?? setInternalModalOpen;

  const configurationValue: AjoraChatConfigurationValue = useMemo(
    () => ({
      labels: mergedLabels,
      agentId: resolvedAgentId,
      threadId: resolvedThreadId,
      modelId: resolvedModelId,
      isModalOpen: resolvedIsModalOpen,
      setModalOpen: resolvedSetModalOpen,
      textSelectable: resolvedTextSelectable,
      describeError: resolvedDescribeError,
    }),
    [
      mergedLabels,
      resolvedAgentId,
      resolvedThreadId,
      resolvedModelId,
      resolvedIsModalOpen,
      resolvedSetModalOpen,
      resolvedTextSelectable,
      resolvedDescribeError,
    ],
  );

  return (
    <AjoraChatConfiguration.Provider value={configurationValue}>
      {children}
    </AjoraChatConfiguration.Provider>
  );
};

// Hook to use the full configuration
export const useAjoraChatConfiguration =
  (): AjoraChatConfigurationValue | null => {
    const configuration = useContext(AjoraChatConfiguration);
    return configuration;
  };
