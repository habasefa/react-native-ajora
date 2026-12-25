# @ajora/server

The server for [@ajora/react-native](https://www.npmjs.com/package/@ajora/react-native).
It runs your agents, streams their answers and keeps every chat private to its
user.

```sh
npm install @ajora/server @ajora/postgres @ag-ui/client @ag-ui/core rxjs zod express
```

| Package           | What it does                                                   |
| ----------------- | -------------------------------------------------------------- |
| `@ajora/server`   | HTTP routes, sign-in, running agents. Keeps chats in memory.   |
| `@ajora/postgres` | Keeps chats in Postgres, shared by as many servers as you run. |

Node 22 or newer.

```ts
import express from "express";
import { PostgresAgentRunner } from "@ajora/postgres";
import {
  AjoraRuntime,
  createAjoraHandler,
  jwtAuth,
  toExpress,
} from "@ajora/server";
import { MastraAgent } from "@ajora/server/mastra";

const runner = new PostgresAgentRunner({
  connectionString: process.env.DATABASE_URL!,
});
await runner.migrate();

const runtime = new AjoraRuntime({
  // Or any function that returns `{ id }` for a request, or null.
  authenticate: jwtAuth({ secret: process.env.JWT_SECRET! }),
  agents: { default: new MastraAgent({ agent: myMastraAgent }) },
  runner,
});

const basePath = "/api/ajora";
const app = express();
app.use(basePath, toExpress(createAjoraHandler(runtime, { basePath })));
const server = app.listen(3000);

// Saves the answers being written and frees their chats.
process.once("SIGTERM", async () => {
  await runner.shutdown();
  server.close();
});
```

- **Sign-in is required.** Without `authenticate` the server does not start.
  For a first try on your own machine, set `allowAnonymousInDevelopment: true`;
  it is refused unless `NODE_ENV` is `development` or `test`.
- **A thread belongs to the user who started it.** Everyone else gets a 403.
- `createAjoraHandler` returns `(request: Request) => Promise<Response>`, so it
  also runs without Express.
- Limits, plans, moderation and the like go into `hooks` of the runner.
- Images need an `images` policy: the server downloads them itself, so your app
  must say which URLs are its own.
- **Several servers can share one database.** An answer can be stopped and
  rejoined from any of them. If one dies, what it had said is kept.

## AG-UI versions

The packages are built on AG-UI 1.x. Clients and agents from before 1.0 work
too, also in the same chat. A client that sends `protocolVersion` gets the 1.0
formats, any other the older ones; send it with history requests too.

Older clients do not know these, so they get less:

- Media in tool results: a short note instead.
- What subagents say and do: nothing; the result of the call that started them
  is there.
- Interrupts: the run just ends, and the user's next message goes on without the
  tool.

Models get media in the tool results of earlier turns as a note too.

## Mastra

`MastraAgent` from `@ajora/server/mastra` runs any Mastra 1.x agent from 1.4 on,
in this process or behind HTTP. Ajora keeps the chat, so the agent needs no
memory of its own. Set `sendReasoning` to show what the model was thinking, and
`sendSubagents` to show what its subagents do.

A tool that needs approval (`requireApproval`) or calls `suspend` ends the run
with an AG-UI interrupt. Send the user's answer as `resume` with the next run:
`{ approved: true }` for an approval, else what the tool's `resumeSchema` asks
for. `metadata` of the interrupt has the tool's name, its arguments and what it
passed to `suspend`. An app that was restarted finds open interrupts in the
history response. Only the chat's owner can answer, once, and only until the next
message.

Mastra keeps the waiting call, so register the agent with a `Mastra` instance
that has storage, shared by all servers. Without it such a run fails.

A tool can return an image as AG-UI content parts, e.g.
`[{ type: 'image', source: { type: 'url', value, mimeType } }]`. Use Mastra's
`toModelOutput` to show it to the model as well.

## Threads

| Route                 |                                                        |
| --------------------- | ------------------------------------------------------ |
| `GET /threads`        | The user's threads, last used first. `limit`, `cursor` |
| `POST /threads`       | Creates one. `id`, `title`, `metadata`                 |
| `GET /threads/:id`    |                                                        |
| `PATCH /threads/:id`  | Changes `title`, adds to `metadata`                    |
| `DELETE /threads/:id` | Deletes it with all its messages                       |

If installed apps call other paths, name them with their full path:

```ts
createAjoraHandler(runtime, { basePath, aliases: { "/v1/chats": "/threads" } });
```

Details that those apps send beside a thread's `title`, not in its `metadata`,
are stored when you name them: `threadDetails: ['page_id']`.

An alias outside `basePath` only works if the handler gets those requests too:
mount it with `app.use(toExpress(handler))`, without a path.
