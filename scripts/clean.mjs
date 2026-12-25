import { rmSync } from "node:fs";

// Run from a package: a file deleted from src must not stay in the output.
rmSync(process.argv[2], { recursive: true, force: true });
