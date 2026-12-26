import assert from "node:assert/strict"
import test from "node:test"
import { check, exchanges, median, watch } from "../dist/index.js"

const now = Date.now()
const options = { symbol: "btc/usdt", exchanges: ["binance", "bybit", "okx"], maxAgeMs: 15000 }
function book(price = 100, age = 0) {
  return {
    instrument: "BTCUSDT",
    bids: [
      [price - 0.1, 1],
      [price - 1, 2],
    ],
    asks: [
      [price + 0.1, 1],
      [price + 1, 2],
    ],
    bookTimeMs: now - age,
    tradeTimeMs: now,
  }
}
const read = (books) => async (exchange) => books[exchange]
test("median handles even and odd populations without reordering input", () => {
  const values = [9, 1, 3]
  assert.equal(median(values), 3)
  assert.deepEqual(values, [9, 1, 3])
  assert.equal(median([100, 110]), 105)
  assert.equal(median([]), null)
})
test("mid, spread and absolute divergence are in bps and thresholds are strict", async () => {
  const result = await check(
    { ...options, maxDivBps: 100 },
    read({ binance: book(99), bybit: book(), okx: book(102) }),
  )
  assert.equal(result.symbol, "BTC/USDT")
  assert.equal(result.medianMid, 100)
  const [low, mid, high] = result.venues
  assert.equal(low.divergenceBps, 100)
  assert.equal(low.status, "healthy")
  assert.ok(Math.abs(mid.spreadBps - 20) < 1e-8)
  assert.equal(high.divergenceBps, 200)
  assert.deepEqual(high.flags, ["divergent"])
  assert.equal(high.status, "degraded")
})
test("quote age favors the book, falls back to trade time, and reports skew", async () => {
  const result = await check(
    options,
    read({
      binance: book(100, 30000),
      bybit: { ...book(), bookTimeMs: null, tradeTimeMs: now - 60000 },
      okx: book(100, -120000),
    }),
  )
  const [aged, fallback, future] = result.venues
  assert.ok(aged.ageMs >= 30000)
  assert.equal(aged.status, "stale")
  assert.equal(fallback.status, "stale")
  assert.equal(future.ageMs, 0)
  assert.ok(future.flags.includes("clock-skew"))
})
test("crossed, locked and wide markets are flagged and stale takes precedence", async () => {
  const { venues, medianMid } = await check(
    options,
    read({
      binance: { ...book(), asks: [[99, 1]] },
      bybit: { ...book(), asks: [[99.9, 1]] },
      okx: { ...book(100, 60000), asks: [[105, 1]] },
    }),
  )
  assert.equal(medianMid, 102.45)
  assert.equal(venues[0].status, "degraded")
  assert.deepEqual(venues[1].flags, ["crossed", "divergent"])
  assert.ok(venues[2].flags.includes("wide"))
  assert.equal(venues[2].status, "stale")
})
test("invalid data and failed reads are isolated and never echo SDK errors", async () => {
  for (const bad of [
    { bids: [] },
    { asks: [[0, 1]] },
    { asks: [[1, NaN]] },
    { asks: [[101, -1]] },
    { tradeTimeMs: NaN },
    { tradeTimeMs: null, bookTimeMs: null },
  ]) {
    const result = await check(options, async (ex) => {
      if (ex === "binance") throw Error("sensitive detail")
      return ex === "okx" ? book() : { ...book(), ...bad }
    })
    assert.equal(result.medianMid, 100)
    assert.deepEqual(
      result.venues.map((x) => x.status),
      ["error", "error", "healthy"],
    )
    assert.ok(!JSON.stringify(result).includes("sensitive"))
  }
})
async function series(prices, topN = 2) {
  const results = []
  let poll = 0
  for await (const snapshot of watch(
    { ...options, maxDivBps: 10000, topN, polls: prices.length, intervalMs: 1, frozenPolls: 3 },
    async (ex) => {
      if (ex === "binance") poll++
      if (ex === "bybit") return book(prices[poll - 1])
      if (ex === "okx" && poll === 2) throw Error()
      const row = book()
      if (ex === "okx") row.bids[1][1] = poll
      return row
    },
  ))
    results.push(snapshot.venues)
  return results
}
test("freeze requires consecutive identical levels with peer movement, resets after errors", async () => {
  const rows = await series([100, 101, 102, 103, 104], 1)
  assert.equal(rows[1][0].status, "healthy")
  assert.ok(rows[2][0].flags.includes("frozen"))
  assert.equal(rows[2][0].status, "stale")
  assert.ok(!rows[3][2].flags.includes("frozen"))
  assert.ok(rows[4][2].flags.includes("frozen"))
  const stable = await series([100, 100, 100], 1)
  assert.equal(stable[2][0].status, "healthy")
  const changed = await series([100, 101, 102, 103, 104])
  assert.ok(!changed[4][2].flags.includes("frozen"))
})
test("validates library options before reads", async () => {
  assert.equal(exchanges.length, 10)
  for (const change of [
    { symbol: "BTC" },
    { exchanges: [] },
    { exchanges: ["bad"] },
    { exchanges: ["okx", "okx"] },
    { maxAgeMs: NaN },
    { maxDivBps: -1 },
    { topN: 0 },
    { frozenPolls: 1 },
    { market: "futures" },
    { market: "perp", exchanges: ["coinbase"] },
  ]) {
    await assert.rejects(check({ ...options, ...change }, async () => book()))
  }
})

test("watch cancellation stops a pending read even if the reader ignores its signal", async () => {
  const controller = new AbortController()
  const stream = watch({ ...options, signal: controller.signal }, () => new Promise(() => {}))
  const pending = stream.next()
  controller.abort()
  assert.equal((await pending).done, true)
})
test("quiet trades, missing peers and unsorted books have explicit diagnostics", async () => {
  const { venues, medianMid } = await check(
    options,
    read({
      binance: {
        ...book(),
        tradeTimeMs: now - 60000,
        bids: [
          [90, 1],
          [99.9, 1],
        ],
      },
      bybit: { ...book(), asks: [[99, 1]] },
      okx: { ...book(), tradeTimeMs: null, asks: [] },
    }),
  )
  assert.equal(venues[0].bid, 99.9)
  assert.deepEqual(venues[0].flags, ["old-trade"])
  assert.equal(venues[0].status, "degraded")
  assert.equal(medianMid, 100)
  const empty = await check(options, async () => ({ ...book(), asks: [[99, 1]] }))
  assert.equal(empty.medianMid, null)
  assert.equal(empty.venues[0].divergenceBps, null)
})
