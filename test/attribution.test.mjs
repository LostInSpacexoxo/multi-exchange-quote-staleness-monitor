import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import test from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { SpotClient as Htx } from "@siebly/htx-api"
import { RestClient as Hyperliquid } from "@siebly/hyperliquid-api"
import { SpotClient as Kraken } from "@siebly/kraken-api"
import { MainClient } from "binance"
import { RestClientV3 as Bitget } from "bitget-api"
import { RestClientV5 as Bybit } from "bybit-api"
import { CBExchangeClient } from "coinbase-api"
import { RestClient as Gate } from "gateio-api"
import { SpotClient as Kucoin } from "kucoin-api"
import { RestClient as Okx } from "okx-api"
import { mock } from "./mock.mjs"

const fresh = () => randomBytes(32).toString("base64")
const apiKey = fresh(),
  apiSecret = fresh(),
  apiPass = fresh()
const keys = { apiKey, apiSecret }
const order = { side: "buy", price: "100", type: "limit", size: "0.1" }
async function signed(submit, signature) {
  let captured
  mock()
    .post(/.*/)
    .reply(function (path, body) {
      const params = new URLSearchParams(path.split("?")[1])
      const data = typeof body === "string" ? Object.fromEntries(new URLSearchParams(body)) : body
      const headers = this.req.headers
      captured = { headers, data: { ...Object.fromEntries(params), ...data } }
      return [200, { code: "0", data: [], result: {}, error: [], status: "ok" }]
    })
  // A venue may reject the generic success envelope after signing.
  await submit().catch(() => {})
  assert.ok(captured, "SDK did not reach the HTTP mock")
  assert.ok(captured.headers[signature] || captured.data[signature], "missing SDK signature")
  return captured
}
test("Gate.io channel", async () => {
  const { headers } = await signed(
    () => new Gate(keys).submitSpotOrder({ ...order, currency_pair: "BTC_USDT", amount: "0.1" }),
    "sign",
  )
  assert.equal(headers["x-gate-channel-id"], "gateapinode")
})
test("KuCoin partner and partner signature", async () => {
  const { headers } = await signed(
    () =>
      new Kucoin({ ...keys, apiPassphrase: apiPass }).submitOrder({ ...order, symbol: "BTC-USDT" }),
    "kc-api-sign",
  )
  assert.equal(headers["kc-api-partner"], "NODESDK")
  assert.ok(headers["kc-api-partner-sign"])
})
test("Coinbase user agent and generated order prefix", async () => {
  const { headers, data } = await signed(
    () =>
      new CBExchangeClient({ ...keys, apiPassphrase: apiPass }).submitOrder({
        ...order,
        product_id: "BTC-USD",
      }),
    "cb-access-sign",
  )
  assert.match(headers["user-agent"], /^cbnode\//)
  assert.match(data.client_oid, /^cbnode/)
})
test("Kraken broker", async () => {
  const { data } = await signed(
    () =>
      new Kraken(keys).submitOrder({
        pair: "XBTUSD",
        type: "buy",
        ordertype: "limit",
        volume: "0.1",
        price: "100",
      }),
    "api-sign",
  )
  assert.equal(data.broker, "AA56 N84G TOOP ELJQ")
})
test("HTX channel and generated client ID", async () => {
  const { data } = await signed(
    () =>
      new Htx(keys).submitOrder({
        "account-id": "1",
        symbol: "btcusdt",
        type: "buy-limit",
        amount: "0.1",
        price: "100",
      }),
    "Signature",
  )
  assert.equal(data.channel_code, "AA8568bd0c")
  assert.match(data["client-order-id"], /^AA8568bd0c/)
})
test("Binance order ID prefix", async () => {
  const { data } = await signed(
    () =>
      new MainClient({ api_key: apiKey, api_secret: apiSecret }).submitNewOrder({
        symbol: "BTCUSDT",
        type: "LIMIT",
        side: "BUY",
        timeInForce: "GTC",
        price: 100,
        quantity: 0.1,
      }),
    "signature",
  )
  assert.match(data.newClientOrderId, /^x-C5MUFJUJ/)
})
test("Bybit referral", async () => {
  const { headers } = await signed(
    () =>
      new Bybit({ key: apiKey, secret: apiSecret }).submitOrder({
        symbol: "BTCUSDT",
        category: "spot",
        orderType: "Limit",
        side: "Buy",
        qty: "0.1",
        price: "100",
      }),
    "x-bapi-sign",
  )
  assert.equal(headers["x-referer"], "bybitapinode")
})
test("OKX tag", async () => {
  const { data } = await signed(
    () =>
      new Okx({ ...keys, apiPass }).submitOrder({
        instId: "BTC-USDT",
        tdMode: "cash",
        side: "buy",
        ordType: "limit",
        sz: "0.1",
        px: "100",
      }),
    "ok-access-sign",
  )
  assert.equal(data.tag, "159881cb7207BCDE")
})
test("Bitget channel", async () => {
  const { headers } = await signed(
    () =>
      new Bitget({ ...keys, apiPass }).submitNewOrder({
        symbol: "BTCUSDT",
        category: "SPOT",
        orderType: "limit",
        side: "buy",
        qty: "0.1",
        price: "100",
      }),
    "access-sign",
  )
  assert.equal(headers["x-channel-api-code"], "hbnni")
})
test("Hyperliquid signs the default referral and includes the approved Siebly builder", async () => {
  const actions = []
  const builder = "0x72f1ad41b790228c4bc4c08eb1e007bf6e4448c2"
  mock()
    .persist()
    .post("/info")
    .reply((_, body) => {
      if (body.type === "maxBuilderFee" && body.builder === builder) return [200, "100"]
      return [200, { role: "user" }]
    })
  mock()
    .persist()
    .post("/exchange")
    .reply((_, body) => {
      if (body.signature?.r && body.signature?.s) actions.push(body.action)
      return [200, { status: "ok", response: { type: "default" } }]
    })
  const client = new Hyperliquid({ privateKey: `0x${randomBytes(32).toString("hex")}` })
  await client.submitOrder({
    orders: [{ a: 0, b: true, p: "100", s: "0.1", r: false, t: { limit: { tif: "Gtc" } } }],
  })
  for (let i = 0; i < 50 && actions.length < 2; i++) await delay(10)
  assert.equal(actions.find((a) => a.type === "setReferrer")?.code, "SIEBLY")
  assert.deepEqual(actions.find((a) => a.type === "order")?.builder, { b: builder, f: 100 })
})
