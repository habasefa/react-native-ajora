import { LiveRun } from "@ajora/server/runner";
import type { RunLease } from "./run-lease";

/** One run in this process, from claim to finish. */
export class ActiveRun extends LiveRun {
  /** Absent for stateless runs, which never claim the thread. */
  lease?: RunLease;
}
