import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import test from "node:test"
import { run } from "../dist/command.js"
import { check, exchanges, formatSnapshot, guardPlan, watch } from "../dist/index.js"

const symbol = "BTC/USDT"
const good = () => ({
  instrument: "BTCUSDT",
  bids: [[100, 2]],
  asks: [[100.1, 3]],
  bookTimeMs: Date.now(),
  tradeTimeMs: Date.now(),
})
const aged = () => ({ ...good(), bookTimeMs: Date.now() - 40000 })
const mixed = async (ex) => {
  if (ex === "okx") throw Error("private SDK payload")
  return ex === "binance" ? aged() : good()
}
async function cli(command, reader = mixed) {
  const out = []
  const code = await run(command.split(" "), (line) => out.push(line), reader)
  return { out: out.join("\n"), code }
}
const query = "--symbol BTC/USDT --exchanges binance,bybit,okx"
test("help and exchanges run offline", async () => {
  assert.match((await cli("--help")).out, /guard-plan/)
  assert.deepEqual((await cli("exchanges")).out.split("\n"), exchanges)
})
test("CLI check table and JSON show mixed results and return nonzero for partial outages", async () => {
  const { out, code } = await cli(`check ${query}`)
  assert.equal(code, 1)
  for (const label of ["medianMid", "stale", "healthy", "read-failed", "spreadBps"])
    assert.ok(out.includes(label))
  assert.ok(!out.includes("private"))
  const parsed = JSON.parse((await cli(`check ${query} --format json --max-age-ms 50000`)).out)
  assert.equal(parsed.venues[0].status, "healthy")
  assert.deepEqual(parsed.venues[0].asks, [[100.1, 3]])
})
test("watch emits one event per venue per poll and one CSV header", async () => {
  const cmd = `watch ${query} --polls 2 --interval-ms 1`
  const events = (await cli(cmd)).out.split("\n").map((line) => JSON.parse(line))
  assert.deepEqual(
    events.map((x) => x.event),
    ["alert", "quote", "alert", "alert", "quote", "alert"],
  )
  assert.equal(events.at(3).identicalPolls, 2)
  const csv = (await cli(`${cmd} --format csv`)).out.split("\n")
  assert.equal(csv.length, 7)
  assert.ok(csv.every((row) => row.split(",").length === csv[0].split(",").length))
  assert.match(csv[0], /^observedAtMs,symbol,medianMid/)
  const snapshot = await check({ symbol, exchanges: ["bybit"] }, async () => ({
    ...good(),
    instrument: 'a,"b"',
  }))
  assert.match(formatSnapshot(snapshot, "csv"), /"a,""b"""/)
})
test("CLI rejects bad arguments before market reads", async () => {
  let reads = 0
  for (const cmd of [
    "what",
    "check",
    "check --symbol BTC",
    "check --exchanges foo --symbol BTC/USDT",
    `check ${query} --live`,
    `check ${query} --format invalid`,
    `check ${query} --max-spread-bps NaN`,
    `check ${query} --top-n 21`,
    `check ${query} --symbol X/Y`,
    `watch ${query} --interval-ms 0`,
    `watch ${query} --polls 2.5`,
    "guard-plan --exchange bybit --symbol BTC/USDT --notional-usd 100.1",
    "guard-plan --exchange bybit --symbol BTC/USDT --notional-usd 1 --side sell",
  ]) {
    await assert.rejects(
      cli(cmd, async () => {
        reads++
        return good()
      }),
      Error,
      cmd,
    )
  }
  assert.equal(reads, 0)
})
test("aborting watch prevents further polls", async () => {
  const controller = new AbortController()
  const stream = watch({ symbol, exchanges: ["bybit"], signal: controller.signal }, good)
  assert.equal((await stream.next()).done, false)
  controller.abort()
  assert.equal((await stream.next()).done, true)
})
const guard = { exchange: "binance", symbol, notionalUsd: 100, intervalMs: 1 }
test("guard defaults to dry run and caps the combined plan", async () => {
  const plan = JSON.parse(
    (
      await cli(
        "guard-plan --symbol BTC/USDT --exchange binance --notional-usd 100 --interval-ms 1 --hedge-exchange bybit --side sell",
      )
    ).out,
  )
  assert.equal(plan.dryRun, true)
  assert.equal(plan.executed, false)
  assert.deepEqual(
    plan.actions.map((a) => [a.type, a.maxNotionalUsd]),
    [
      ["cancel", 50],
      ["hedge", 50],
    ],
  )
  assert.equal(plan.actions[1].limitPrice, 100)
  const unavailable = await guardPlan({ ...guard, hedge: { exchange: "okx", side: "buy" } }, mixed)
  assert.deepEqual(
    unavailable.actions.map((a) => a.type),
    ["cancel"],
  )
  assert.deepEqual((await guardPlan(guard, good)).actions, [])
  await assert.rejects(guardPlan({ ...guard, exchange: "okx" }, mixed), /Cannot verify/)
  for (const notionalUsd of [-1, 0, 101, NaN, Infinity, "10"])
    await assert.rejects(guardPlan({ ...guard, notionalUsd }, mixed))
  await assert.rejects(guardPlan({ ...guard, symbol: "ETH/BTC" }, mixed))
})
test("live planning requires keys and consecutive stale readings and never outputs credentials", async () => {
  const env = { ...process.env }
  delete env.BINANCE_API_KEY
  const result = spawnSync(
    process.execPath,
    [
      "dist/cli.js",
      "guard-plan",
      "--symbol",
      symbol,
      "--exchange",
      "binance",
      "--notional-usd",
      "10",
      "--live",
    ],
    { env, encoding: "utf8" },
  )
  assert.equal(result.status, 1)
  assert.match(result.stderr, /SIEBLY.*0\.1%/)
  assert.match(result.stderr, /BINANCE_API_KEY/)
  const temp = randomUUID()
  process.env.BINANCE_API_KEY = temp
  process.env.BINANCE_API_SECRET = randomUUID()
  try {
    const plan = await guardPlan({ ...guard, live: true }, mixed)
    assert.equal(plan.actions.length, 1)
    assert.equal(plan.dryRun, false)
    assert.equal(plan.executed, false)
    assert.match(plan.notice, /SIEBLY.*0\.1%/)
    assert.ok(!JSON.stringify(plan).includes(temp))
    let i = 0
    const transient = await guardPlan({ ...guard, live: true }, async (ex) =>
      ex === "binance" && ++i === 4 ? aged() : good(),
    )
    assert.deepEqual(transient.actions, [])
  } finally {
    delete process.env.BINANCE_API_KEY
    delete process.env.BINANCE_API_SECRET
  }
})
