import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const { name, version } = JSON.parse(readFileSync("package.json", "utf8"))
const cwd = mkdtempSync(join(tmpdir(), "quote-monitor-"))
const run = (bin, args, dir = cwd) =>
  execFileSync(bin, args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] })
try {
  run("npm", ["pack", "--pack-destination", cwd, "--silent"], process.cwd())
  const tarball = join(cwd, `${name}-${version}.tgz`)
  const entries = run("tar", ["-tzf", tarball]).trim().split("\n")
  for (const path of entries) {
    assert.match(
      path,
      /^package\/(?:LICENSE|README\.md|package\.json|dist\/(?:index|cli|command|format|guard|model|monitor|read)\.(?:js|d\.ts))$/,
    )
  }
  for (const required of [
    "package.json",
    "README.md",
    "LICENSE",
    "dist/index.js",
    "dist/index.d.ts",
    "dist/cli.js",
  ]) {
    assert.ok(entries.includes(`package/${required}`), `Missing ${required}`)
  }
  const contents = run("tar", ["-xOzf", tarball])
  assert.ok(!contents.includes(process.cwd()), "Local path in package")
  const forbidden = [
    /\/(?:workspace|home|Users|tmp)\//,
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    /(?:api[_-]?(?:secret|key|passphrase)|private[_-]?key|password|token)["']?\s*[:=]\s*["'][^"']{5,}/i,
    /(?:gh[pousr]_|npm_)[a-zA-Z0-9]{30,}/,
  ]
  for (const pattern of forbidden)
    assert.ok(!pattern.test(contents), "Local path or possible credential in package")
  writeFileSync(join(cwd, "package.json"), JSON.stringify({ private: true, type: "module" }))
  run("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", tarball])
  const help = run(join(cwd, "node_modules", ".bin", name), ["--help"])
  assert.match(help, /guard-plan/)
  run(process.execPath, [
    "--input-type=module",
    "-e",
    `
 import {check,watch,guardPlan,formatSnapshot,exchanges} from "${name}"
 if(exchanges.length!==10||![check,watch,guardPlan,formatSnapshot].every(fn=>typeof fn==="function")) process.exit(1)
 `,
  ])
  console.log(`Verified ${name}@${version}, ${entries.length} files, installed CLI and ESM exports`)
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
