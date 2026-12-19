#!/usr/bin/env node
// npm links this executable directly. Register the same TypeScript loader as the workspace CLI.
import "tsx/esm";

await import("../src/cli.ts");
