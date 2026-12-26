import { parseArgs } from "node:util"
import { type Format, formatSnapshot, formats } from "./format.js"
import { guardPlan, liveNotice } from "./guard.js"
import { type Exchange, exchanges, type Market, type Reader } from "./model.js"
import { check, watch } from "./monitor.js"

export const help = `multi-exchange-quote-staleness-monitor 0.1.0

  check --symbol BTC/USDT [--exchanges all|binance,bybit] [--format table|json|ndjson|csv]
  watch --symbol BTC/USDT [--exchanges all] [--polls 3] [--interval-ms 2000] [--format ndjson|table]
  guard-plan --symbol BTC/USDT --exchange binance --notional-usd 50 [--hedge-exchange bybit --side sell] [--live]
  exchanges
  --help

Market options
  --market auto|spot|perp   Auto selects spot except Hyperliquid perps
  --max-age-ms 15000        Maximum quote age
  --max-div-bps 25          Maximum absolute divergence from median
  --max-spread-bps 50       Maximum bid/ask spread
  --frozen-polls 3          Identical observations with peer movement (watch and guard-plan)
  --top-n 3                 Compared levels per side (1 to 20)

Guard plans default to dry-run. Maximum USD 100 total and 3 actions.
--live requires environment credentials and confirms staleness again.
${liveNotice}`

function number(value: string | undefined) {
  if (!value || !/^\d+(\.\d+)?$/.test(value)) throw Error("Expected a non-negative number")
  return Number(value)
}
function venue(value: string | undefined) {
  if (!exchanges.includes(value as Exchange)) throw Error("Expected a supported exchange")
  return value as Exchange
}

export async function run(
  args: string[],
  write: (line: string) => void,
  read?: Reader,
): Promise<number> {
  if (!args.length || args.includes("--help") || args.includes("-h")) {
    write(help)
    return 0
  }
  const [command, ...rest] = args
  if (command === "exchanges" && !rest.length) {
    write(exchanges.join("\n"))
    return 0
  }
  if (command !== "check" && command !== "watch" && command !== "guard-plan")
    throw Error("Expected check, watch, guard-plan or exchanges")
  const guard = command === "guard-plan"
  const names = [
    "symbol",
    "market",
    "max-age-ms",
    "max-div-bps",
    "max-spread-bps",
    "top-n",
    "frozen-polls",
    ...(guard ? ["exchange", "notional-usd", "hedge-exchange", "side"] : ["exchanges", "format"]),
    ...(command === "check" ? [] : ["interval-ms"]),
    ...(command === "watch" ? ["polls"] : []),
  ]
  const flags: Record<string, string> = {}
  let live = false
  try {
    const { tokens } = parseArgs({
      args: rest,
      strict: true,
      tokens: true,
      options: {
        ...Object.fromEntries(names.map((name) => [name, { type: "string" }])),
        ...(guard ? { live: { type: "boolean" } } : {}),
      },
    })
    for (const token of tokens) {
      if (token.kind !== "option" || Object.hasOwn(flags, token.name)) throw Error()
      if (token.name === "live") {
        if (live) throw Error()
        live = true
      } else if (token.value) flags[token.name] = token.value
      else throw Error()
    }
  } catch {
    throw Error("Invalid, repeated or missing option. See --help.")
  }
  if (!flags.symbol) throw Error("--symbol is required")
  const options = {
    symbol: flags.symbol,
    market: (flags.market ?? "auto") as Market | "auto",
    ...(flags["max-age-ms"] && { maxAgeMs: number(flags["max-age-ms"]) }),
    ...(flags["max-div-bps"] && { maxDivBps: number(flags["max-div-bps"]) }),
    ...(flags["max-spread-bps"] && { maxSpreadBps: number(flags["max-spread-bps"]) }),
    ...(flags["top-n"] && { topN: number(flags["top-n"]) }),
    ...(flags["frozen-polls"] && { frozenPolls: number(flags["frozen-polls"]) }),
    ...(flags["interval-ms"] && { intervalMs: number(flags["interval-ms"]) }),
  }
  if (guard) {
    const side = flags.side
    if (
      (flags["hedge-exchange"] || side) &&
      (!flags["hedge-exchange"] || (side !== "buy" && side !== "sell"))
    )
      throw Error("Hedging requires --hedge-exchange and --side buy|sell")
    const plan = await guardPlan(
      {
        ...options,
        exchange: venue(flags.exchange),
        notionalUsd: number(flags["notional-usd"]),
        live,
        ...((side === "buy" || side === "sell") && {
          hedge: { exchange: venue(flags["hedge-exchange"]), side },
        }),
      },
      read,
    )
    write(JSON.stringify(plan))
    return 0
  }
  const format = (flags.format ?? (command === "watch" ? "ndjson" : "table")) as Format
  if (!formats.includes(format)) throw Error("Invalid format")
  const query = {
    ...options,
    ...(flags.exchanges &&
      flags.exchanges !== "all" && { exchanges: flags.exchanges.split(",").map(venue) }),
  }
  if (command === "check") {
    const snapshot = await check(query, read)
    write(formatSnapshot(snapshot, format))
    return snapshot.venues.some((v) => v.status === "error") ? 1 : 0
  }
  let first = true,
    exit = 0
  for await (const snapshot of watch({ ...query, polls: number(flags.polls ?? "3") }, read)) {
    write(formatSnapshot(snapshot, format, first))
    first = false
    if (snapshot.venues.some((v) => v.status === "error")) exit = 1
  }
  return exit
}
