import { PostgresAgentRunner } from "@ajora/postgres";
import { InMemoryAgentRunner } from "@ajora/server";
import { describeRunner } from "./runner-contract";
import { createTestSchema } from "./test-schema";

describeRunner("InMemoryAgentRunner", () => {
  const runner = new InMemoryAgentRunner();
  return Promise.resolve({
    runner,
    other: runner,
    close: () => runner.shutdown(),
  });
});

describeRunner("PostgresAgentRunner, two servers", async () => {
  const { pool, drop } = await createTestSchema();
  const runner = new PostgresAgentRunner({ pool });
  const other = new PostgresAgentRunner({ pool });
  await runner.migrate();
  const close = async () => {
    await Promise.all([runner.shutdown(), other.shutdown()]);
    await drop();
  };
  return { runner, other, close };
});
