import type { ReactNode } from "react";

/** Renders the text of one message in place of the built-in markdown. */
export type AjoraTextRenderer = (props: {
  content: string;
  /** True while the assistant is still writing this message. */
  streaming?: boolean;
}) => ReactNode;
