if (process.env.RUN_LIVE_TESTS !== "1") {
  console.error("Set RUN_LIVE_TESTS=1 to enable public market-data requests.")
  process.exit(1)
}
const { check, exchanges } = await import("../dist/index.js")
let remaining = [...exchanges]
for (let attempt = 0; attempt < 3 && remaining.length; attempt++) {
  if (attempt) await new Promise((resolve) => setTimeout(resolve, 2000 * attempt))
  const { venues } = await check({ symbol: "BTC/USDT", exchanges: remaining })
  remaining = []
  for (const v of venues) {
    if (v.status === "error" || !v.tradeTimeMs || !v.bids.length || !v.asks.length) {
      remaining.push(v.exchange)
    } else {
      console.log(v.exchange, v.market, v.instrument, v.bid, v.ask, v.ageMs, v.status)
    }
  }
}
if (remaining.length) {
  console.error("Missing market data for", remaining.join(", "))
  process.exitCode = 1
}
