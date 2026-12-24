// Checks the tarball that `npm publish` would upload. Run after `npm run build`.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { isBuiltin } from "node:module";

const MAX_PACKED_KB = 400;

const manifest = JSON.parse(readFileSync("package.json", "utf8"));
const [tarball] = JSON.parse(
  execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
    encoding: "utf8",
    maxBuffer: 1 << 26,
  }),
);
const files = new Set(tarball.files.map((file) => file.path));
const problems = [];

const entries = [manifest.main, manifest.types, manifest["react-native"]];
for (const target of Object.values(manifest.exports["."])) entries.push(target);
for (const entry of new Set(entries.map((path) => path.replace(/^\.\//, "")))) {
  if (!files.has(entry)) problems.push(`entry point is not packed: ${entry}`);
}

for (const file of files) {
  if (/__tests__|\.(test|spec)\.|\.tgz$/.test(file)) {
    problems.push(`should not be packed: ${file}`);
  }
}

// Everything the shipped sources import has to be declared, and used once declared.
const declared = new Set([
  ...Object.keys(manifest.dependencies),
  ...Object.keys(manifest.peerDependencies),
]);
const imported = new Set();
for (const file of files) {
  if (!/^packages\/.*\.tsx?$/.test(file)) continue;
  const source = readFileSync(file, "utf8").replace(/^\s*(\/\/|\*).*$/gm, "");
  const pattern =
    /(?:\bfrom|\bimport|\brequire\(|\bimport\()\s*["']([^."'][^"']*)["']/g;
  for (const [, specifier] of source.matchAll(pattern)) {
    if (isBuiltin(specifier)) continue;
    const parts = specifier.split("/");
    const name = parts.slice(0, specifier.startsWith("@") ? 2 : 1).join("/");
    if (!declared.has(name)) {
      problems.push(`${file} imports ${name}, which package.json does not list`);
    }
    imported.add(name);
  }
}
for (const name of Object.keys(manifest.dependencies)) {
  if (!imported.has(name)) problems.push(`dependency is never imported: ${name}`);
}

const packedKb = Math.round(tarball.size / 1000);
if (packedKb > MAX_PACKED_KB) {
  problems.push(`${packedKb} kB packed is over the limit of ${MAX_PACKED_KB} kB`);
}

if (problems.length > 0) {
  console.error([...new Set(problems)].join("\n"));
  process.exit(1);
}
console.log(`${files.size} files, ${packedKb} kB packed: ok`);
