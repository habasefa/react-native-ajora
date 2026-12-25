import { EventType } from "@ag-ui/client";
import { AjoraError } from "../../shared";
import { toRunError } from "../utils/run-error";

const runError = (fields: object) =>
  toRunError({ type: EventType.RUN_ERROR, message: "failed", ...fields });

describe("toRunError", () => {
  it.each([
    ["rate_limit_exceeded", "rate_limit"],
    ["overloaded_error", "overloaded"],
    ["RATE_LIMITED", "rate_limit"],
    ["429", "rate_limit"],
    ["context_length_exceeded", "too_large"],
    ["unauthorized", "unauthorized"],
    ["aborted", "aborted"],
    ["my_own_code", "agent"],
    [undefined, "agent"],
  ])("maps the code %s to %s", (code, kind) => {
    expect(runError({ code })).toMatchObject({ kind, code });
  });

  it("does not blame the user for the server's key or network", () => {
    expect(runError({ code: "authentication_error" }).kind).toBe("server");
    expect(runError({ message: "connect ECONNREFUSED 10.0.0.3" }).kind).toBe(
      "server",
    );
  });

  it("takes what the server adds from rawEvent", () => {
    expect(
      runError({
        code: "rate_limited",
        rawEvent: { userMessage: "Back at midnight.", retryAfterMs: 5_000 },
      }),
    ).toMatchObject({ userMessage: "Back at midnight.", retryAfterMs: 5_000 });
  });

  it("unwraps an error that the client put there", () => {
    const error = new AjoraError("x", { kind: "network" });
    expect(runError({ rawEvent: error })).toBe(error);
    expect(runError({ rawEvent: { error: new Error("why") } })).toMatchObject({
      message: "why",
      kind: "agent",
    });
  });

  it("works without an event", () => {
    expect(toRunError()).toMatchObject({ kind: "agent" });
  });
});
