# @ajora/postgres

Keeps the chats of [@ajora/server](https://www.npmjs.com/package/@ajora/server)
in Postgres, shared by as many servers as you run.

```sh
npm install @ajora/server @ajora/postgres @ag-ui/client @ag-ui/core rxjs zod
```

```ts
import { PostgresAgentRunner } from "@ajora/postgres";

const runner = new PostgresAgentRunner({
  connectionString: process.env.DATABASE_URL!,
});
await runner.migrate();
```

Give it to `AjoraRuntime` as `runner`. `migrate()` creates the tables it needs
and can run at every start. It stops if a table of that name already belongs to
another program.

Call `await runner.shutdown()` before your server exits: it saves the answers
being written and frees their chats.
