import { createContext } from "react";
import type { SharedValue } from "react-native-reanimated";

/**
 * Lets the composer tell the chat how much of its height is below the text box.
 * An open keyboard may cover that part.
 */
export const ComposerFooterContext = createContext<
  ((height: number) => void) | undefined
>(undefined);

/** From 0, closed, to 1, open. Only inside a chat. */
export const KeyboardProgressContext = createContext<
  SharedValue<number> | undefined
>(undefined);

/** How far an open keyboard moves the chat, 0 or less. Only inside a chat. */
export const KeyboardOffsetContext = createContext<
  SharedValue<number> | undefined
>(undefined);

/** Whether the chat is in a React Native `Modal`, which has its own window. */
export const InModalContext = createContext(false);
