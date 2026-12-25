import * as React from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { AjoraIcon } from "../../lib/icons";
import { defineToolCallRenderer } from "../../lib/define-tool-call-renderer";
import {
  AjoraChatDefaultLabels,
  useAjoraChatConfiguration,
} from "../../providers/AjoraChatConfigurationProvider";
import { useAjoraTheme } from "../../providers/AjoraThemeProvider";

/** `search_web` and `searchWeb` both become "Search web". */
export function readableToolName(name: string): string {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_\-.\s]+/g, " ")
    .trim()
    .toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : name;
}

/** JSON is indented, everything else stays as it is. */
function readableValue(value: unknown): string {
  if (typeof value !== "string") return JSON.stringify(value ?? {}, null, 2);
  try {
    const parsed = JSON.parse(value);
    return typeof parsed === "object"
      ? JSON.stringify(parsed, null, 2)
      : value;
  } catch {
    return value;
  }
}

/** Shows tool calls that have no renderer of their own. */
export const WildcardToolCallRender = defineToolCallRenderer({
  name: "*",
  render: function WildcardToolCall({ args, result, name, status }) {
    const [isExpanded, setIsExpanded] = React.useState(false);
    const { colors } = useAjoraTheme();
    const labels =
      useAjoraChatConfiguration()?.labels ?? AjoraChatDefaultLabels;

    const isComplete = status === "complete";
    // How the library, and most servers, report a tool that failed.
    const isFailed =
      isComplete && typeof result === "string" && /^Error:/.test(result);
    const title = readableToolName(name);
    const state = isFailed
      ? labels.toolCallFailedLabel
      : isComplete
        ? labels.toolCallCompleteLabel
        : labels.toolCallRunningLabel;

    return (
      <View style={[styles.card, { borderColor: colors.border }]}>
        <Pressable
          onPress={() => setIsExpanded((expanded) => !expanded)}
          style={styles.header}
          accessibilityRole="button"
          accessibilityLabel={`${title}, ${state}`}
          accessibilityState={{ expanded: isExpanded, busy: !isComplete }}
        >
          <View style={styles.status}>
            {isComplete ? (
              <AjoraIcon
                name={isFailed ? "alert-circle-outline" : "checkmark"}
                size={18}
                color={isFailed ? colors.error : colors.textSecondary}
              />
            ) : (
              <ActivityIndicator size="small" color={colors.textSecondary} />
            )}
          </View>
          <Text style={[styles.name, { color: colors.text }]} numberOfLines={1}>
            {title}
          </Text>
          {isFailed ? (
            <Text style={[styles.failed, { color: colors.error }]}>
              {state}
            </Text>
          ) : null}
          <AjoraIcon
            name={isExpanded ? "chevron-up" : "chevron-down"}
            size={16}
            color={colors.textSecondary}
          />
        </Pressable>

        {isExpanded ? (
          <View style={[styles.content, { borderTopColor: colors.border }]}>
            <Section title={labels.toolCallArgumentsLabel} value={args} />
            {result !== undefined ? (
              <Section title={labels.toolCallResultLabel} value={result} />
            ) : null}
          </View>
        ) : null}
      </View>
    );
  },
});

function Section({ title, value }: { title: string; value: unknown }) {
  const { colors } = useAjoraTheme();
  return (
    <View style={styles.section}>
      <Text style={[styles.sectionTitle, { color: colors.textSecondary }]}>
        {title}
      </Text>
      <Text
        style={[
          styles.code,
          { color: colors.text, backgroundColor: colors.assistantBubble },
        ]}
        selectable
      >
        {readableValue(value)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginVertical: 6,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 44,
    paddingHorizontal: 12,
    gap: 10,
  },
  status: {
    width: 20,
    alignItems: "center",
  },
  name: {
    flex: 1,
    fontSize: 14,
  },
  failed: {
    fontSize: 14,
  },
  content: {
    padding: 12,
    gap: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  section: {
    gap: 6,
  },
  sectionTitle: {
    fontSize: 12,
  },
  code: {
    padding: 10,
    borderRadius: 8,
    overflow: "hidden",
    fontSize: 12,
    lineHeight: 18,
    fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }),
  },
});

export default WildcardToolCallRender;
