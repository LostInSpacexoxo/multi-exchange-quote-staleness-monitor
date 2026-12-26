import assert from "node:assert/strict"
import test from "node:test"
import { check, watch } from "../dist/index.js"
import { mock } from "./mock.mjs"

for (const market of ["spot", "perp"]) {
  test(`all public ${market} SDK calls normalize the requested pair, prices and times without keys`, async () => {
    const perp = market === "perp"
    const ts = Math.floor(Date.now() / 1000) * 1000,
      iso = new Date(ts).toISOString()
    const book = { bids: [["100", "2"]], asks: [["100.1", "3"]], ts }
    const short = { b: book.bids, a: book.asks, ts }
    const trades = [
      { time: ts - 1000, ts: ts - 1000 },
      { time: ts, ts },
    ]
    const result = (data) => ({ result: data, retCode: 0, error: [] })
    const ok = (data) => ({ code: "0", msg: "", data })
    const ku = (data) => ({ code: "200000", data })
    const get = (path, name, body) => {
      mock()
        .get(new RegExp(`${path}$`))
        .query(true)
        .reply(function (uri) {
          requests.push({ headers: this.req.headers, uri, name })
          return [200, body]
        })
    }
    const requests = []
    const gate = perp ? "/futures/usdt" : "/spot"
    get(
      `${gate}/order_book`,
      "BTC_USDT",
      perp
        ? { bids: [{ p: "100", s: 2 }], asks: [{ p: "100.1", s: 3 }], update: ts / 1000 }
        : { ...book, update: ts },
    )
    get(`${gate}/trades`, "BTC_USDT", [{ create_time_ms: String(ts) }])
    const k = perp ? "XBTUSDTM" : "BTC-USDT"
    get(
      perp ? "/level2/depth20" : "/orderbook/level2_20",
      k,
      ku({ ...book, time: ts, ts: ts * 1e6 }),
    )
    get(perp ? "/trade/history" : "/market/histories", k, ku([{ time: ts * 1e6, ts: ts * 1e6 }]))
    if (!perp) {
      get("/market/product_book", "BTC-USD", {
        pricebook: {
          time: iso,
          bids: [{ price: "100", size: "2" }],
          asks: [{ price: "100.1", size: "3" }],
        },
      })
      get("/market/products/BTC-USD/ticker", "BTC-USD", { trades: [{ time: iso }] })
      get(
        "/public/Depth",
        "XBTUSDT",
        result({ XBTUSDT: { asks: [["100.1", "3", ts / 1000]], bids: [["100", "2", ts / 1000]] } }),
      )
      get(
        "/public/Trades",
        "XBTUSDT",
        result({ last: "cursor", XBTUSDT: [["100", "1", ts / 1000]] }),
      )
    } else {
      get("/v3/orderbook", "PF_XBTUSD", { result: "success", orderBook: book })
      get("/v3/history", "PF_XBTUSD", { result: "success", history: [{ time: iso }] })
    }
    const htx = perp ? "BTC-USDT" : "btcusdt"
    get(perp ? "/linear-swap-ex/market/depth" : "^/market/depth", htx, { status: "ok", tick: book })
    get(perp ? "/linear-swap-ex/market/history/trade" : "/market/trade", htx, {
      status: "ok",
      tick: { data: trades },
      data: [{ data: trades }],
    })
    const binance = perp ? "/fapi/v1" : "/api/v3"
    get(`${binance}/depth`, "BTCUSDT", perp ? { ...book, T: ts } : book)
    get(`${binance}/trades`, "BTCUSDT", trades)
    get("/v5/market/orderbook", "BTCUSDT", result(short))
    get("/v5/market/recent-trade", "BTCUSDT", result({ list: trades }))
    const okx = perp ? "BTC-USDT-SWAP" : "BTC-USDT"
    get("/v5/market/books", okx, ok([book]))
    get("/v5/market/trades", okx, ok(trades))
    get("/v3/market/orderbook", "BTCUSDT", { code: "00000", data: short })
    get("/v3/market/fills", "BTCUSDT", { code: "00000", data: trades })
    const info = {
      allPerpMetas: [{ universe: [{ name: "BTC" }] }],
      perpDexs: [null],
      spotMeta: {
        universe: [{ index: 1, name: "@1", tokens: [1, 0] }],
        tokens: [
          { name: "UBTC", index: 1 },
          { name: "USDC", index: 0 },
        ],
      },
      l2Book: { levels: [[{ px: "100", sz: "2" }], [{ px: "100.1", sz: "3" }]], time: ts },
      recentTrades: trades,
    }
    const coins = []
    mock()
      .persist()
      .post("/info")
      .reply(function (uri, body) {
        if (body.coin) coins.push(body.coin)
        requests.push({ headers: this.req.headers, uri, name: "/info" })
        return [200, info[body.type]]
      })
    const { venues } = await check({ symbol: "BTC/USDT", market })
    assert.deepEqual(
      venues.filter((v) => v.status !== "healthy"),
      [],
    )
    assert.equal(venues.length, perp ? 9 : 10)
    assert.deepEqual(coins, perp ? ["BTC", "BTC"] : ["@1", "@1"])
    assert.equal(requests.length, venues.length * 2 + 3)
    for (const { uri, headers, name } of requests) {
      assert.ok(uri.includes(name), uri)
      assert.doesNotMatch(
        Object.keys(headers).join(","),
        /authorization|api-?key|access-key|api-sign/i,
      )
      assert.doesNotMatch(uri, /signature|accesskey/i)
    }
    for (const v of venues) {
      assert.deepEqual(v.bids, [[100, 2]])
      assert.deepEqual(v.asks, [[100.1, 3]])
      assert.equal(v.tradeTimeMs, ts, v.exchange)
      assert.equal(
        v.bookTimeMs,
        (v.exchange === "kraken" && perp) || (v.exchange === "binance" && !perp) ? null : ts,
        v.exchange,
      )
    }
  })
}

test("Hyperliquid reuses SDK metadata while polling both live endpoints", async () => {
  let metadata = 0,
    books = 0,
    trades = 0
  mock()
    .persist()
    .post("/info")
    .reply((_, body) => {
      const time = Date.now()
      if (body.type === "l2Book") {
        books++
        return [200, { levels: [[{ px: "100", sz: "2" }], [{ px: "100.1", sz: "3" }]], time }]
      }
      if (body.type === "recentTrades") {
        trades++
        return [200, [{ time }]]
      }
      metadata++
      const info = {
        allPerpMetas: [{ universe: [{ name: "BTC" }] }],
        spotMeta: { tokens: [], universe: [] },
        perpDexs: [null],
      }
      return [200, info[body.type]]
    })
  for await (const snapshot of watch({
    symbol: "BTC/USDT",
    exchanges: ["hyperliquid"],
    intervalMs: 1,
  })) {
    assert.equal(snapshot.venues[0].status, "healthy")
  }
  assert.deepEqual([metadata, books, trades], [3, 3, 3])
})
