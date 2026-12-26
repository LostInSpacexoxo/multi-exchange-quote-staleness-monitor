export const exchanges = Object.freeze([
  "gateio",
  "kucoin",
  "coinbase",
  "hyperliquid",
  "kraken",
  "htx",
  "binance",
  "bybit",
  "okx",
  "bitget",
] as const)
export type Exchange = (typeof exchanges)[number]
export type Market = "spot" | "perp"
export type Level = [price: number, size: number]
export interface Book {
  instrument: string
  bids: Level[]
  asks: Level[]
  bookTimeMs: number | null
  tradeTimeMs: number | null
}
export type Reader = (
  exchange: Exchange,
  symbol: string,
  market: Market,
  signal: AbortSignal,
) => Promise<Book>
export interface Options {
  symbol: string
  exchanges?: readonly Exchange[]
  market?: Market | "auto"
  maxAgeMs?: number
  maxDivBps?: number
  maxSpreadBps?: number
  frozenPolls?: number
  topN?: number
}
export interface WatchOptions extends Options {
  polls?: number
  intervalMs?: number
  signal?: AbortSignal
}
export type Flag = "aged" | "old-trade" | "clock-skew" | "frozen" | "wide" | "crossed" | "divergent"
interface Venue {
  exchange: Exchange
  market: Market
}
export interface Quote extends Venue, Book {
  status: "healthy" | "degraded" | "stale"
  flags: Flag[]
  bid: number
  ask: number
  mid: number
  spreadBps: number
  divergenceBps: number | null
  ageMs: number
  tradeAgeMs: number | null
  identicalPolls: number
}
export interface Failure extends Venue {
  status: "error"
  error: "read-failed" | "timeout" | "invalid-data"
}
export interface Snapshot {
  symbol: string
  observedAtMs: number
  medianMid: number | null
  venues: (Quote | Failure)[]
}

export function integer(value: number, label: string, min = 1, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < min || value > max)
    throw new Error(`Invalid ${label}`)
  return value
}
export function normalize(options: Options) {
  const symbol = options.symbol.toUpperCase()
  if (!/^[A-Z0-9]{1,20}\/[A-Z0-9]{1,20}$/.test(symbol)) throw new Error("Expected BASE/QUOTE")
  const selected = options.exchanges ?? exchanges
  if (
    !selected.length ||
    selected.some((ex) => !exchanges.includes(ex)) ||
    new Set(selected).size !== selected.length
  )
    throw new Error("Expected distinct supported exchanges")
  const mode = options.market ?? "auto"
  if (!["auto", "spot", "perp"].includes(mode)) throw new Error("Invalid market")
  if (mode === "perp" && selected.includes("coinbase") && options.exchanges)
    throw new Error("Coinbase supports spot only")
  const venues: Venue[] = selected
    .filter((ex) => mode !== "perp" || ex !== "coinbase")
    .map((exchange) => ({
      exchange,
      market: mode === "auto" ? (exchange === "hyperliquid" ? "perp" : "spot") : mode,
    }))
  const maxDivBps = options.maxDivBps ?? 25
  const maxSpreadBps = options.maxSpreadBps ?? 50
  if ([maxDivBps, maxSpreadBps].some((n) => !Number.isFinite(n) || n < 0))
    throw new Error("Invalid bps limit")
  return {
    symbol,
    venues,
    maxDivBps,
    maxSpreadBps,
    maxAgeMs: integer(options.maxAgeMs ?? 15000, "max-age-ms", 0),
    frozenPolls: integer(options.frozenPolls ?? 3, "frozen-polls", 2),
    topN: integer(options.topN ?? 3, "top-n", 1, 20),
  }
}
