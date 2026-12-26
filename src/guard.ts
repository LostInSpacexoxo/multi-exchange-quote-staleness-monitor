import {
  type Exchange,
  exchanges,
  integer,
  type Market,
  normalize,
  type Options,
  type Reader,
  type Snapshot,
} from "./model.js"
import { watch } from "./monitor.js"

export const liveNotice =
  "Hyperliquid SDK referral SIEBLY and 0.1% builder-fee approval. Planning only. No orders or cancellations submitted."

export interface GuardOptions extends Omit<Options, "exchanges"> {
  exchange: Exchange
  notionalUsd: number
  hedge?: { exchange: Exchange; side: "buy" | "sell" }
  intervalMs?: number
  live?: boolean
}
export type Action =
  | {
      type: "cancel"
      exchange: Exchange
      market: Market
      instrument: string
      selection: "oldest-fitting-open-order"
      maxNotionalUsd: number
    }
  | {
      type: "hedge"
      exchange: Exchange
      market: Market
      instrument: string
      side: "buy" | "sell"
      limitPrice: number
      timeInForce: "IOC"
      maxNotionalUsd: number
    }

function requireCredentials(exchange: Exchange) {
  const fields = exchange === "hyperliquid" ? ["PRIVATE_KEY"] : ["API_KEY", "API_SECRET"]
  if (["kucoin", "okx", "bitget"].includes(exchange)) fields.push("API_PASSPHRASE")
  const names = fields.map((field) => `${exchange.toUpperCase()}_${field}`)
  if (names.some((name) => !process.env[name]?.trim()))
    throw new Error(`Live planning requires ${names.join(", ")}`)
}

export async function guardPlan(options: GuardOptions, read?: Reader) {
  const { exchange, notionalUsd } = options
  const live = options.live === true
  if (options.live !== undefined && typeof options.live !== "boolean")
    throw Error("Invalid live flag")
  const hedge = options.hedge && { ...options.hedge }
  if (!Number.isFinite(notionalUsd) || notionalUsd <= 0 || notionalUsd > 100)
    throw Error("Expected notional USD above 0 and at most 100")
  if (hedge && (!["buy", "sell"].includes(hedge.side) || hedge.exchange === exchange))
    throw Error("Select another hedge exchange and buy or sell")
  const { symbol, frozenPolls } = normalize({
    ...options,
    exchanges: hedge ? [exchange, hedge.exchange] : [exchange],
  })
  if (!/\/(USD|USDC|USDT)$/.test(symbol))
    throw Error("Guard planning requires a USD, USDC or USDT pair")
  if (live) {
    requireCredentials(exchange)
    if (hedge) requireCredentials(hedge.exchange)
  }
  let last: Snapshot | undefined
  let consecutiveStale = 0
  const venues = options.market === "perp" ? exchanges.filter((ex) => ex !== "coinbase") : exchanges
  for await (const snapshot of watch(
    { ...options, exchanges: venues, polls: frozenPolls + (live ? 1 : 0) },
    read,
  )) {
    last = snapshot
    const target = snapshot.venues.find((v) => v.exchange === exchange)
    consecutiveStale = target?.status === "stale" ? consecutiveStale + 1 : 0
  }
  const target = last?.venues.find((v) => v.exchange === exchange)
  if (!last || !target || target.status === "error") throw Error("Cannot verify target market data")
  const actions: Action[] = []
  const peer = last.venues.find((v) => v.exchange === hedge?.exchange)
  const confirmed = consecutiveStale >= (live ? 2 : 1)
  if (confirmed) {
    const canHedge = hedge && peer?.status === "healthy"
    const budget = canHedge ? notionalUsd / 2 : notionalUsd
    if (!budget) throw Error("Notional too small")
    actions.push({
      type: "cancel",
      exchange,
      market: target.market,
      instrument: target.instrument,
      selection: "oldest-fitting-open-order",
      maxNotionalUsd: budget,
    })
    if (hedge && peer?.status === "healthy") {
      actions.push({
        type: "hedge",
        exchange: hedge.exchange,
        market: peer.market,
        instrument: peer.instrument,
        side: hedge.side,
        limitPrice: hedge.side === "buy" ? peer.ask : peer.bid,
        timeInForce: "IOC",
        maxNotionalUsd: budget,
      })
    }
  }
  integer(actions.length, "action count", 0, 3)
  if (actions.reduce((sum, a) => sum + a.maxNotionalUsd, 0) > notionalUsd)
    throw Error("Plan exceeds USD cap")
  return {
    symbol,
    exchange,
    market: target.market,
    observedAtMs: last.observedAtMs,
    status: target.status,
    flags: target.flags,
    dryRun: !live,
    executed: false,
    confirmed,
    actions,
    ...(live ? { notice: liveNotice } : {}),
  }
}
