import { AjoraRuntime, createAjoraHandler, toExpress } from "@ajora/server";
import express from "express";
import { DemoAgent } from "./demo-agent.ts";

const basePath = process.env.BASE_PATH ?? "/api/ajora";
const port = Number(process.env.PORT ?? 3000);
/** Milliseconds between two pieces of text. */
const pace = Number(process.env.DEMO_PACE ?? 40);

const runtime = new AjoraRuntime({
  // Your app signs its users in: replace this with `authenticate`.
  allowAnonymousInDevelopment: true,
  agents: { default: new DemoAgent({ pace }) },
});

const app = express();
app.use(basePath, toExpress(createAjoraHandler(runtime, { basePath })));
app.listen(port, () => {
  console.log(`The demo agent is at http://localhost:${port}${basePath}`);
});
