import React, { useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, StyleSheet, Text } from "react-native";
import { useFrameCallback, useSharedValue } from "react-native-reanimated";
import {
  AjoraChat,
  AjoraChatAssistantMessage,
  type AjoraChatAssistantMessageProps,
  type Message,
  useAgent,
  useAjora,
} from "@ajora/react-native";

const SAVED_MESSAGES = 500;
const ANSWERS = 3;
const FRAME_MS = 1000 / 60;

// The targets.
const MAX_OPEN_MS = 300;
const MAX_DROPPED_PERCENT = 5;
/** Until then, a key that was pressed would wait. */
const MAX_BLOCKED_MS = 100;
/** Not per token but in all: when a run starts or ends, rows may change. */
const MAX_OTHER_ROWS = 10;

const savedMessages = (): Message[] =>
  Array.from({ length: SAVED_MESSAGES }, (_, index) =>
    index % 2 === 0
      ? { id: `saved-${index}`, role: "user", content: `Question ${index}` }
      : {
          id: `saved-${index}`,
          role: "assistant",
          content: `**Answer ${index}.** Some *formatted* text with \`code\`:\n\n1. First\n2. Second\n\nAnd a last paragraph that is long enough to wrap on a phone.`,
        },
  );

/** Answers drawn, by id. Module state, because it must not cause a redraw. */
let draws: string[] = [];
let onFirstRow: (() => void) | undefined;

function CountedAnswer(props: AjoraChatAssistantMessageProps) {
  draws.push(props.message.id);
  useEffect(() => onFirstRow?.(), []);
  return <AjoraChatAssistantMessage {...props} />;
}
const messageView = {
  assistantMessage: CountedAnswer as typeof AjoraChatAssistantMessage,
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** How long frames took, from their times in ms. */
function summarize(gaps: number[]) {
  const sorted = [...gaps].sort((a, b) => a - b);
  const dropped = gaps.reduce(
    (sum, gap) => sum + Math.max(0, Math.round(gap / FRAME_MS) - 1),
    0,
  );
  return {
    droppedPercent: Math.round((100 * dropped) / (gaps.length + dropped)),
    p95: Math.round(sorted[Math.floor(sorted.length * 0.95)] ?? 0),
    longest: Math.round(sorted.at(-1) ?? 0),
  };
}

/**
 * Opens a chat of 500 messages, has the demo agent write three answers into it
 * and shows how smooth that was. See the README for how to run it.
 */
export function SpeedTest() {
  const { ajora } = useAjora();
  const { agent } = useAgent({ updates: [] });
  const isReady = agent === ajora.getAgent("default");
  const [isOpen, setIsOpen] = useState(false);
  const [report, setReport] = useState("");
  const uiGaps = useSharedValue<number[]>([]);
  const isMeasuring = useSharedValue(false);
  const openedAt = useRef(0);
  const threadId = useMemo(() => `speed-${Date.now()}`, []);

  useFrameCallback(({ timeSincePreviousFrame }) => {
    if (isMeasuring.value && timeSincePreviousFrame) {
      uiGaps.value.push(timeSincePreviousFrame);
    }
  });

  useEffect(() => {
    if (!isReady) return;
    const add = (name: string, isGood: boolean, result: object) => {
      const line = `SPEED ${isGood ? "ok" : "MISSED"} ${name} ${JSON.stringify(result)}`;
      console.log(line);
      setReport((lines) => `${lines}${line}\n`);
    };

    const answerOnce = async (index: number) => {
      const jsGaps: number[] = [];
      let tokens = 0;
      let previous = performance.now();
      let frame = requestAnimationFrame(function next() {
        const now = performance.now();
        jsGaps.push(now - previous);
        previous = now;
        frame = requestAnimationFrame(next);
      });
      agent.addMessage({ id: `q${index}`, role: "user", content: "long" });
      const { unsubscribe } = agent.subscribe({
        onMessagesChanged: () => void (tokens += 1),
      });
      draws = [];
      uiGaps.value = [];
      isMeasuring.value = true;
      const startedAt = performance.now();
      await ajora.runAgent({ agent });
      const seconds = (performance.now() - startedAt) / 1000;
      isMeasuring.value = false;
      cancelAnimationFrame(frame);
      unsubscribe();
      const answerId = agent.messages.at(-1)?.id;
      const js = summarize(jsGaps);
      const ui = summarize(uiGaps.value);
      const otherRowsDrawn = draws.filter((id) => id !== answerId).length;
      add(
        `answer ${index + 1}`,
        otherRowsDrawn <= MAX_OTHER_ROWS &&
          ui.droppedPercent <= MAX_DROPPED_PERCENT &&
          js.longest <= MAX_BLOCKED_MS,
        {
          tokensPerSecond: Math.round(tokens / seconds),
          drawsPerSecond: Math.round((draws.length - otherRowsDrawn) / seconds),
          otherRowsDrawn,
          js,
          ui,
        },
      );
    };

    const run = async () => {
      agent.threadId = threadId;
      agent.setMessages(savedMessages());
      await wait(1000);
      openedAt.current = performance.now();
      const firstRow = new Promise<number>((resolve) => {
        onFirstRow = () => resolve(performance.now() - openedAt.current);
      });
      setIsOpen(true);
      const firstMessagesMs = Math.round(await firstRow);
      add("open", firstMessagesMs <= MAX_OPEN_MS, { firstMessagesMs });
      await wait(2000);
      for (let index = 0; index < ANSWERS; index++) {
        await answerOnce(index);
        await wait(1500);
      }
      add("done", true, { messages: agent.messages.length });
    };
    void run();
    // The test runs once, for the agent of the server.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isReady]);

  return (
    <>
      <ScrollView style={styles.report}>
        <Text style={styles.text}>{report || "Connecting…"}</Text>
      </ScrollView>
      {isOpen ? (
        <AjoraChat threadId={threadId} isNewThread messageView={messageView} />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  report: { flexGrow: 0, maxHeight: 140, backgroundColor: "#111" },
  text: { color: "#fff", fontFamily: "monospace", fontSize: 10, padding: 8 },
});
