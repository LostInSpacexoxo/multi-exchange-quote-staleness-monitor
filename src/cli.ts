#!/usr/bin/env node
import { run } from "./command.js"
import { liveNotice } from "./guard.js"

const args = process.argv.slice(2)
try {
  process.exitCode = await run(args, (line) => console.log(line))
} catch (error) {
  if (args.includes("--live")) console.error(liveNotice)
  console.error(error instanceof Error ? error.message : "Command failed")
  process.exitCode = 1
}
