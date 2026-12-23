#!/usr/bin/env node
import { runCli } from "./cli.js";

declare const HOOX_CLI_VERSION: string;

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === "--version") {
  process.stdout.write(`${HOOX_CLI_VERSION}\n`);
} else {
  process.exitCode = await runCli(args);
}
