import React, { useEffect, useMemo, useState } from "react";
import {
  AccessibilityInfo,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { AjoraIcon } from "../../lib/icons";
import {
  canUserRetry,
  formatWait,
  getErrorText,
  isTemporary,
} from "../../lib/describe-error";
import {
  AjoraChatDefaultLabels,
  useAjoraChatConfiguration,
} from "../../providers/AjoraChatConfigurationProvider";
import { useAjoraTheme } from "../../providers/AjoraThemeProvider";
import { AjoraError, type AjoraErrorKind } from "../../../shared";

/**
 * What a failed request left in the chat:
 * - `not-sent`: the message went back to the composer
 * - `no-answer`: the message stays, without an answer
 * - `partial-answer`: the answer broke off
 * - `answer-kept`: regenerating never started, so the earlier answer is back
 */
export type AjoraChatRunOutcome =
  | "not-sent"
  | "no-answer"
  | "partial-answer"
  | "answer-kept";

export interface AjoraChatErrorMessageProps {
  /** What failed. A plain string is shown as it is. */
  error: Error | string;
  /** Shown as "Try again", unless trying again cannot help. */
  onRetry?: () => void;
  /**
   * - `inline`: below the answer that failed
   * - `banner`: above messages that are still usable
   * - `page`: in place of a chat that could not be shown
   * @default "inline"
   */
  variant?: "inline" | "banner" | "page";
  /** Heading of the `page` variant. */
  title?: string;
  /**
   * What the failed request left in the chat, for a component with its own
   * words. Only with the `inline` variant.
   */
  outcome?: AjoraChatRunOutcome;
  /** Put before the text, e.g. "Your message wasn't sent." */
  prefix?: string;
  /** Replaces the icon, e.g. with your logo. Decorative: it is not read aloud. */
  icon?: React.ReactNode;
}

const ICON_BY_KIND: Partial<Record<AjoraErrorKind, string>> = {
  network: "cloud-offline-outline",
  interrupted: "cloud-offline-outline",
  timeout: "time-outline",
  rate_limit: "time-outline",
  overloaded: "time-outline",
  unauthorized: "lock-closed-outline",
  forbidden: "lock-closed-outline",
};

export default function AjoraChatErrorMessage({
  error: givenError,
  onRetry,
  variant = "inline",
  title,
  prefix,
  icon,
}: AjoraChatErrorMessageProps) {
  const { colors, typography } = useAjoraTheme();
  const config = useAjoraChatConfiguration();
  const labels = config?.labels ?? AjoraChatDefaultLabels;

  const error = useMemo(
    () =>
      typeof givenError === "string"
        ? new AjoraError(givenError, { userMessage: givenError })
        : AjoraError.from(givenError),
    [givenError],
  );
  const custom = config?.describeError?.(error);
  const message = [prefix, custom?.message ?? getErrorText(error, labels)]
    .filter(Boolean)
    .join(" ");
  const heading =
    variant === "page"
      ? (custom?.title ?? title ?? labels.errorTitle)
      : undefined;
  const waitMs = useRemainingWait(error);
  const isWaiting = !custom?.action && waitMs > 0;

  const action =
    custom?.action ??
    (onRetry && canUserRetry(error)
      ? {
          label: isWaiting
            ? labels.errorRetryIn.replace("{time}", formatWait(waitMs))
            : labels.errorRetry,
          onPress: onRetry,
        }
      : undefined);

  // Android reads the live region below. iOS has none.
  const announcement = heading ? `${heading}. ${message}` : message;
  useEffect(() => {
    if (Platform.OS === "ios") {
      AccessibilityInfo.announceForAccessibility(announcement);
    }
  }, [announcement]);

  const isCalm = isTemporary(error);
  const isPage = variant === "page";
  const accent = isCalm ? colors.textSecondary : colors.error;

  return (
    <View
      style={
        isPage
          ? styles.page
          : [
              styles.card,
              variant === "banner" && styles.banner,
              isCalm
                ? {
                    backgroundColor: colors.surface,
                    borderColor: colors.border,
                  }
                : {
                    backgroundColor: colors.errorBackground,
                    borderColor: colors.errorBackground,
                  },
            ]
      }
    >
      <View
        style={isPage ? styles.pageText : styles.row}
        accessible
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        accessibilityLabel={announcement}
      >
        {icon ?? (
          <AjoraIcon
            name={ICON_BY_KIND[error.kind] ?? "alert-circle-outline"}
            size={isPage ? 28 : 18}
            color={accent}
          />
        )}
        {heading ? (
          <Text
            style={[
              styles.title,
              { color: colors.text, fontFamily: typography.reading },
            ]}
          >
            {heading}
          </Text>
        ) : null}
        <Text
          style={[
            styles.message,
            isPage
              ? [styles.pageMessage, { color: colors.textSecondary }]
              : { color: isCalm ? colors.text : colors.error },
          ]}
        >
          {message}
        </Text>
      </View>
      {action ? (
        <Pressable
          onPress={action.onPress}
          disabled={isWaiting}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel={action.label}
          accessibilityState={{ disabled: isWaiting }}
          style={({ pressed }) => [
            styles.button,
            isPage ? styles.pageButton : styles.cardButton,
            {
              borderColor: isCalm || isPage ? colors.border : accent,
              backgroundColor: pressed ? colors.itemSelected : "transparent",
            },
          ]}
        >
          <Text
            style={[
              styles.buttonText,
              {
                color: isWaiting
                  ? colors.textSecondary
                  : isCalm || isPage
                    ? colors.text
                    : accent,
              },
            ]}
          >
            {action.label}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** Milliseconds until the server accepts the next attempt. */
function useRemainingWait(error: AjoraError): number {
  const [now, setNow] = useState(0);
  // `now` may be from the time of an earlier error, or not set yet.
  const { receivedAt } = useMemo(
    () => ({ error, receivedAt: Date.now() }),
    [error],
  );
  const elapsed = Math.max(0, now - receivedAt);
  const remaining = Math.max(0, (error.retryAfterMs ?? 0) - elapsed);
  const isWaiting = remaining > 0;
  useEffect(() => {
    if (!isWaiting) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [isWaiting]);
  return remaining;
}

const styles = StyleSheet.create({
  card: {
    alignSelf: "stretch",
    marginHorizontal: 16,
    marginVertical: 8,
    padding: 12,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  banner: {
    marginVertical: 4,
  },
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
  },
  message: {
    flexShrink: 1,
    fontSize: 14,
    lineHeight: 20,
  },
  page: {
    alignSelf: "stretch",
    alignItems: "center",
    padding: 32,
  },
  pageText: {
    alignItems: "center",
    gap: 8,
  },
  pageMessage: {
    maxWidth: 320,
    textAlign: "center",
  },
  title: {
    marginTop: 4,
    fontSize: 20,
    lineHeight: 26,
    textAlign: "center",
  },
  button: {
    minHeight: 34,
    justifyContent: "center",
    paddingHorizontal: 14,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  cardButton: {
    alignSelf: "flex-start",
    marginTop: 10,
    // Under the text, not under the icon.
    marginLeft: 28,
  },
  pageButton: {
    marginTop: 20,
    minHeight: 40,
  },
  buttonText: {
    fontSize: 14,
    fontWeight: "500",
  },
});
