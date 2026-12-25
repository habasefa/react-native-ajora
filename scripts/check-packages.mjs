// Installs the packed server packages into an empty app and uses them as an app
// would. Run `npm run build` first.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const app = mkdtempSync(join(tmpdir(), "ajora-app-"));
const modules = join(app, "node_modules");
const run = (command, args) =>
  execFileSync(command, args, { cwd: app, encoding: "utf8" });

function install(name, withDependencies = []) {
  const target = join(modules, "@ajora", name);
  mkdirSync(target, { recursive: true });
  const [{ filename }] = JSON.parse(
    run("npm", ["pack", join(root, "packages", name), "--json"]),
  );
  run("tar", ["-xzf", filename, "-C", target, "--strip-components=1"]);

  const files = readdirSync(target, { recursive: true });
  const stray = files.filter((file) => /spec|__tests__|test-/.test(file));
  if (stray.length) throw new Error(`${name} ships tests: ${stray}`);

  const pkg = JSON.parse(readFileSync(join(target, "package.json"), "utf8"));
  const declared = { ...pkg.dependencies, ...pkg.peerDependencies };
  for (const file of files.filter((path) => path.endsWith(".js"))) {
    const code = readFileSync(join(target, file), "utf8");
    for (const [, id] of code.matchAll(/require\("([^."][^"]*)"\)/g)) {
      const dependency = id.split("/", id.startsWith("@") ? 2 : 1).join("/");
      if (id.startsWith("node:") || builtinModules.includes(id)) continue;
      if (!declared[dependency]) {
        throw new Error(`${name}/${file} uses undeclared ${dependency}`);
      }
    }
  }
  const optional = pkg.peerDependenciesMeta ?? {};
  const needed = Object.keys(declared).filter((key) => !optional[key]);
  for (const dependency of [...needed, ...withDependencies]) {
    const link = join(modules, dependency);
    if (existsSync(link)) continue;
    mkdirSync(resolve(link, ".."), { recursive: true });
    // npm keeps a version that differs from the root's inside the package.
    const own = join(root, "packages", name, "node_modules", dependency);
    symlinkSync(
      existsSync(own) ? own : join(root, "node_modules", dependency),
      link,
    );
  }
}

try {
  install("server");
  install("postgres", ["@types/node", "@types/pg", "@types/jsonwebtoken"]);
  const use = `
const runner = new PostgresAgentRunner({ connectionString: 'postgres://x' });
const handler = createAjoraHandler(
  new AjoraRuntime({
    authenticate: () => ({ id: 'user' }),
    agents: { default: new HttpAgent({ url: 'http://localhost' }) },
    runner,
  }),
);
void handler(new Request('http://localhost/info')).then(async (response) => {
  if (response.status !== 200) throw new Error(await response.text());
  await runner.shutdown();
});
`;
  const names = [
    ["{ AjoraRuntime, createAjoraHandler }", "@ajora/server"],
    ["{ PostgresAgentRunner }", "@ajora/postgres"],
    ["{ HttpAgent }", "@ag-ui/client"],
  ];
  const esm = names.map(([what, from]) => `import ${what} from '${from}';`);
  const cjs = names.map(
    ([what, from]) => `const ${what} = require('${from}');`,
  );
  writeFileSync(join(app, "app.mjs"), esm.join("\n") + use);
  writeFileSync(join(app, "app.cjs"), cjs.join("\n") + use);
  writeFileSync(
    join(app, "app.ts"),
    `${esm.join("\n")}\nimport { forbidden } from '@ajora/server/runner';\nvoid forbidden;${use}`,
  );
  run("node", ["app.mjs"]);
  run("node", ["app.cjs"]);
  const tsc = join(root, "node_modules/typescript/bin/tsc");
  const flags = "--noEmit --strict --skipLibCheck --target es2023 --types node";
  for (const module of ["nodenext nodenext", "commonjs node10"]) {
    const [format, resolution] = module.split(" ");
    run("node", [
      tsc,
      ...flags.split(" "),
      "--module",
      format,
      "--moduleResolution",
      resolution,
      "app.ts",
    ]);
  }

  // Mastra is optional: everything above ran without it.
  mkdirSync(join(modules, "@mastra"));
  symlinkSync(
    join(root, "node_modules/@mastra/core"),
    join(modules, "@mastra/core"),
  );
  run("node", [
    "-e",
    "if (!require('@ajora/server/mastra').MastraAgent) process.exit(1)",
  ]);
  console.log(
    "Both server packages install, load and type-check in an empty app.",
  );
} catch (error) {
  console.error(error.stdout || error);
  process.exitCode = 1;
} finally {
  rmSync(app, { recursive: true, force: true });
}
