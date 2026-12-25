/**
 * What a runner needs to behave like the ones that ship with Ajora: building
 * the model's context, checking images, streaming and ending a run properly.
 * For authors of runners; an app does not need it.
 */
export { awaitsClientTool, hasVisibleText } from "./conversation/answer";
export * from "./conversation/context";
export {
  assertOpenInterrupts,
  interruptsOf,
  isCancelled,
} from "./conversation/interrupts";
export { finalizeRunEvents } from "./conversation/finalize-events";
export { assertNewImages, limitImages } from "./conversation/images";
export {
  isSuggestionOnlyRun,
  producedOnlySuggestions,
} from "./conversation/suggestions";
export {
  alreadyRunning,
  forbidden,
  invalid,
  threadNotFound,
} from "./runtime/errors";
export * from "./runtime/live-run";
export { joinDelta } from "./runtime/replay-log";
