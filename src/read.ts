import { SpotClient as Htx, FuturesClient as HtxFutures } from "@siebly/htx-api"
import { RestClient as Hyperliquid } from "@siebly/hyperliquid-api"
import { SpotClient as Kraken, DerivativesClient as KrakenFutures } from "@siebly/kraken-api"
import { MainClient, USDMClient } from "binance"
import { RestClientV3 as Bitget } from "bitget-api"
import { RestClientV5 as Bybit } from "bybit-api"
import { CBAdvancedTradeClient } from "coinbase-api"
import { RestClient as Gate } from "gateio-api"
import { SpotClient as Kucoin, FuturesClient as KucoinFutures } from "kucoin-api"
import { RestClient as Okx } from "okx-api"
import type { Book, Level, Reader } from "./model.js"

// Seconds (including decimal seconds), milliseconds, microseconds, nanoseconds and ISO.
function millis(value: unknown) {
  if (typeof value === "string" && /^\d{4}-\d\d-\d\dT/.test(value)) return Date.parse(value)
  const n = Number(value)
  return Math.floor(n < 1e11 ? n * 1000 : n >= 1e17 ? n / 1e6 : n >= 1e14 ? n / 1000 : n)
}
function latest(times: unknown[]) {
  return times.length ? Math.max(...times.map(millis)) : null
}
type Side = readonly (readonly unknown[])[]
function tuples(rows: Side): Level[] {
  return rows.map(([p, q]) => [Number(p), Number(q)])
}
function snapshot(
  instrument: string,
  book: { bids: Side; asks: Side },
  time: unknown,
  trades: unknown[],
): Book {
  return {
    instrument,
    bids: tuples(book.bids),
    asks: tuples(book.asks),
    bookTimeMs: time == null ? null : millis(time),
    tradeTimeMs: latest(trades),
  }
}

// Keep the SDK's asset metadata cache across polls in a single watch.
export function createReader(watchSignal?: AbortSignal): Reader {
  let hyperliquid: Hyperliquid | undefined
  return async (exchange, symbol, market, signal) => {
    const [base = "", quote = ""] = symbol.split("/")
    const pair = base + quote
    const dash = `${base}-${quote}`
    const perp = market === "perp"
    const network = { signal, timeout: 10000 }
    const dollar = ["USDT", "USD", "USDC"].includes(quote)
    if (perp && !dollar) throw Error("Unsupported contract")
    switch (exchange) {
      case "gateio": {
        const client = new Gate({}, network)
        const instrument = `${base}_${quote}`
        if (perp) {
          if (quote !== "USDT") throw Error("Expected a USDT contract")
          const params = { settle: "usdt", contract: instrument, limit: 20 } as const
          const [book, trades] = await Promise.all([
            client.getFuturesOrderBook(params),
            client.getFuturesTrades(params),
          ])
          const side = (rows: typeof book.bids) => rows.map(({ p, s }) => [p, s])
          return snapshot(
            instrument,
            { bids: side(book.bids), asks: side(book.asks) },
            book.update,
            trades.map((t) => t.create_time_ms ?? t.create_time),
          )
        }
        const params = { currency_pair: instrument, limit: 20 }
        const [book, trades] = await Promise.all([
          client.getSpotOrderBook(params),
          client.getSpotTrades(params),
        ])
        return snapshot(
          instrument,
          book,
          book.update,
          trades.map((t) => t.create_time_ms ?? t.create_time),
        )
      }
      case "kucoin": {
        if (perp) {
          const client = new KucoinFutures({}, network)
          const instrument = `${(base === "BTC" ? "XBT" : base) + quote}M`
          const params = { symbol: instrument }
          const [book, trades] = await Promise.all([
            client.getPartOrderBookLevel2Depth20(params),
            client.getMarketTrades(params),
          ])
          // SDK declarations describe a single trade, but history can return an array.
          const list = Array.isArray(trades.data) ? trades.data : [trades.data]
          return snapshot(
            instrument,
            book.data,
            book.data.ts,
            list.map((t) => t.ts),
          )
        }
        const client = new Kucoin({}, network)
        const [book, trades] = await Promise.all([
          client.getOrderBookLevel20({ symbol: dash }),
          client.getTradeHistories({ symbol: dash }),
        ])
        return snapshot(
          dash,
          book.data,
          book.data.time,
          trades.data.map((t) => t.time),
        )
      }
      case "coinbase": {
        const client = new CBAdvancedTradeClient({}, network)
        const product_id = dollar ? `${base}-USD` : dash
        const params = { product_id, limit: 20 }
        const [{ pricebook }, trades] = await Promise.all([
          client.getPublicProductBook(params),
          client.getPublicMarketTrades(params),
        ])
        const side = (rows: typeof pricebook.bids) => rows.map(({ price, size }) => [price, size])
        return snapshot(
          product_id,
          { bids: side(pricebook.bids), asks: side(pricebook.asks) },
          pricebook.time,
          trades.trades.map((t) => t.time),
        )
      }
      case "hyperliquid": {
        hyperliquid ??= new Hyperliquid(
          {},
          { timeout: 10000, ...(watchSignal && { signal: watchSignal }) },
        )
        const client = hyperliquid
        const spotBase = ["BTC", "ETH", "SOL"].includes(base) ? `U${base}` : base
        const coin = await client.nameToCoin(perp ? base : `${spotBase}/${dollar ? "USDC" : quote}`)
        const [book, trades] = await Promise.all([
          client.getOrderBook({ coin }),
          client.getRecentTrades({ coin }),
        ])
        const side = (rows: (typeof book.levels)[0]) => rows.map(({ px, sz }) => [px, sz])
        return snapshot(
          coin,
          { bids: side(book.levels[0]), asks: side(book.levels[1]) },
          book.time,
          trades.map((t) => t.time),
        )
      }
      case "kraken": {
        const asset = base === "BTC" ? "XBT" : base
        if (perp) {
          const client = new KrakenFutures({}, network)
          const symbol = `PF_${asset}USD`
          const [book, trades] = await Promise.all([
            client.getOrderbook({ symbol }),
            client.getTradeHistory({ symbol }),
          ])
          return snapshot(
            symbol,
            book.orderBook,
            null,
            trades.history.map((t) => t.time),
          )
        }
        const client = new Kraken({}, network)
        const params = { pair: asset + quote, count: 20 }
        const [depth, trades] = await Promise.all([
          client.getOrderBook(params),
          client.getRecentTrades(params),
        ])
        const book = Object.values(depth.result)[0]
        const list = Object.values(trades.result).find((v) => Array.isArray(v))
        if (!book || !list) throw Error("Missing Kraken data")
        return snapshot(
          params.pair,
          book,
          latest([...book.asks, ...book.bids].map((t) => t[2])),
          list.map((t) => t[2]),
        )
      }
      case "htx": {
        if (perp) {
          const client = new HtxFutures({}, network)
          const [book, trades] = await Promise.all([
            client.getLinearSwapMarketDepth({ contract_code: dash, type: "step0" }),
            client.getLinearSwapTradeHistory({ contract_code: dash, size: 10 }),
          ])
          return snapshot(
            dash,
            book.tick,
            book.tick.ts,
            trades.data.flatMap((group) => group.data.map((t) => t.ts)),
          )
        }
        const client = new Htx({}, network)
        const instrument = pair.toLowerCase()
        const [book, trades] = await Promise.all([
          client.getMarketDepth({ symbol: instrument, type: "step0", depth: 20 }),
          client.getLastTrade({ symbol: instrument }),
        ])
        return snapshot(
          instrument,
          book.tick,
          book.tick.ts,
          trades.tick.data.map((t) => t.ts),
        )
      }
      case "binance": {
        const client = perp ? new USDMClient({}, network) : new MainClient({}, network)
        const params = { symbol: pair, limit: 20 } as const
        const [book, trades] = await Promise.all([
          client.getOrderBook(params),
          client.getRecentTrades(params),
        ])
        return snapshot(
          pair,
          book,
          "T" in book ? book.T : null,
          trades.map((t) => t.time),
        )
      }
      case "bybit": {
        const client = new Bybit({}, network)
        const params = { category: perp ? "linear" : "spot", symbol: pair, limit: 20 } as const
        const [{ result: book }, { result: trades }] = await Promise.all([
          client.getOrderbook(params),
          client.getPublicTradingHistory(params),
        ])
        return snapshot(
          pair,
          { bids: book.b, asks: book.a },
          book.ts,
          trades.list.map((t) => t.time),
        )
      }
      case "okx": {
        const client = new Okx({}, network)
        const instId = dash + (perp ? "-SWAP" : "")
        const [[book], trades] = await Promise.all([
          client.getOrderBook({ instId, sz: "20" }),
          client.getTrades({ instId, limit: 20 }),
        ])
        if (!book) throw Error("Missing OKX data")
        return snapshot(
          instId,
          book,
          book.ts,
          trades.map((t) => t.ts),
        )
      }
      case "bitget": {
        const client = new Bitget({}, network)
        const params = {
          symbol: pair,
          category: perp ? (quote === "USDC" ? "USDC-FUTURES" : "USDT-FUTURES") : "SPOT",
          limit: "20",
        } as const
        const [{ data: book }, { data: trades }] = await Promise.all([
          client.getOrderBook(params),
          client.getFills(params),
        ])
        return snapshot(
          pair,
          { bids: book.b, asks: book.a },
          book.ts,
          trades.map((t) => t.ts),
        )
      }
    }
  }
}
