import { setTimeout as sleep } from "node:timers/promises"
import {
  type Book,
  type Exchange,
  type Failure,
  type Flag,
  integer,
  type Level,
  normalize,
  type Options,
  type Reader,
  type Snapshot,
  type WatchOptions,
} from "./model.js"
import { createReader } from "./read.js"

export function median(values: readonly number[]): number | null {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const i = Math.floor(sorted.length / 2)
  const right = sorted[i] as number
  return sorted.length % 2 ? right : ((sorted[i - 1] as number) + right) / 2
}

type Settings = ReturnType<typeof normalize>
type Venue = Settings["venues"][number]
interface History {
  fingerprint: string
  count: number
  lastPeerMove: number
}

function levels(rows: Level[], direction: number) {
  if (
    !rows.length ||
    rows.some(([p, q]) => !Number.isFinite(p) || p <= 0 || !Number.isFinite(q) || q <= 0)
  )
    throw Error()
  return rows.slice().sort((a, b) => direction * (a[0] - b[0]))
}

function measure(book: Book, depth: number) {
  const { bookTimeMs, tradeTimeMs } = book
  for (const time of [bookTimeMs, tradeTimeMs]) {
    if (time !== null && (!Number.isSafeInteger(time) || time <= 0)) throw Error()
  }
  const timestamp = bookTimeMs ?? tradeTimeMs
  if (!timestamp) throw Error()
  const bids = levels(book.bids, -1)
  const asks = levels(book.asks, 1)
  const bid = bids[0]?.[0],
    ask = asks[0]?.[0]
  if (!bid || !ask || !Number.isFinite(bid + ask)) throw Error()
  const mid = (bid + ask) / 2
  const fingerprint = JSON.stringify([book.instrument, bids.slice(0, depth), asks.slice(0, depth)])
  return {
    book: { instrument: book.instrument, bookTimeMs, tradeTimeMs, bids, asks },
    timestamp,
    bid,
    ask,
    mid,
    spreadBps: ((ask - bid) / mid) * 10000,
    fingerprint,
  }
}

async function sample(venue: Venue, settings: Settings, read: Reader, signal?: AbortSignal) {
  // Bound the poll even for a reader that does not honor its abort signal.
  const controller = new AbortController()
  const cancel = () => controller.abort()
  const timeout = setTimeout(cancel, 10000)
  signal?.addEventListener("abort", cancel, { once: true })
  const cancelled = new Promise<never>((_, reject) => {
    controller.signal.addEventListener("abort", () => reject(Error()), { once: true })
  })
  let book: Book
  try {
    book = await Promise.race([
      read(venue.exchange, settings.symbol, venue.market, controller.signal),
      cancelled,
    ])
  } catch {
    return {
      ...venue,
      status: "error",
      error: controller.signal.aborted ? "timeout" : "read-failed",
    } satisfies Failure
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener("abort", cancel)
  }
  try {
    return { ...venue, ...measure(book, settings.topN), status: "ok" as const }
  } catch {
    return { ...venue, status: "error", error: "invalid-data" } satisfies Failure
  }
}

function createPoll(settings: Settings, read: Reader) {
  const history = new Map<Exchange, History>()
  const wall = Date.now(),
    start = performance.now()
  let poll = 0
  return async (signal?: AbortSignal): Promise<Snapshot> => {
    poll++
    const rows = await Promise.all(
      settings.venues.map((venue) => sample(venue, settings, read, signal)),
    )
    const observedAtMs = wall + Math.floor(performance.now() - start)
    const medianMid = median(
      rows.flatMap((r) => (r.status === "ok" && r.ask > r.bid ? [r.mid] : [])),
    )
    // Calculate changes before replacing any peer's previous observation.
    const movers = rows.filter(
      (r) =>
        r.status === "ok" &&
        history.has(r.exchange) &&
        history.get(r.exchange)?.fingerprint !== r.fingerprint,
    )
    const venues = rows.map((row): Snapshot["venues"][number] => {
      const { exchange, market } = row
      if (row.status === "error") {
        history.delete(exchange)
        return row
      }
      const { book, mid, spreadBps, bid, ask, fingerprint } = row
      const prev = history.get(exchange)
      const unchanged = prev?.fingerprint === fingerprint
      const identicalPolls = unchanged ? prev.count + 1 : 1
      const lastPeerMove = unchanged
        ? movers.some((m) => m.exchange !== exchange)
          ? poll
          : prev.lastPeerMove
        : 0
      history.set(exchange, { fingerprint, count: identicalPolls, lastPeerMove })
      const flags: Flag[] = []
      const ageMs = Math.max(0, observedAtMs - row.timestamp)
      const tradeAgeMs =
        book.tradeTimeMs === null ? null : Math.max(0, observedAtMs - book.tradeTimeMs)
      if (ageMs > settings.maxAgeMs) flags.push("aged")
      if (tradeAgeMs !== null && tradeAgeMs > settings.maxAgeMs) flags.push("old-trade")
      if (Math.max(row.timestamp, book.tradeTimeMs ?? 0) > observedAtMs + 1000)
        flags.push("clock-skew")
      if (identicalPolls >= settings.frozenPolls && lastPeerMove > poll - settings.frozenPolls + 1)
        flags.push("frozen")
      if (bid >= ask) flags.push("crossed")
      else if (spreadBps > settings.maxSpreadBps) flags.push("wide")
      const divergenceBps =
        medianMid === null ? null : (Math.abs(mid - medianMid) / medianMid) * 10000
      if (divergenceBps !== null && divergenceBps > settings.maxDivBps) flags.push("divergent")
      const status =
        flags.includes("aged") || flags.includes("frozen")
          ? "stale"
          : flags.length
            ? "degraded"
            : "healthy"
      return {
        exchange,
        market,
        ...book,
        bid,
        ask,
        mid,
        spreadBps,
        divergenceBps,
        ageMs,
        tradeAgeMs,
        identicalPolls,
        status,
        flags,
      }
    })
    return { symbol: settings.symbol, observedAtMs, medianMid, venues }
  }
}

export async function check(options: Options, read: Reader = createReader()): Promise<Snapshot> {
  return createPoll(normalize(options), read)()
}

export async function* watch(
  options: WatchOptions,
  read: Reader = createReader(options.signal),
): AsyncGenerator<Snapshot> {
  const polls = integer(options.polls ?? 3, "polls")
  const interval = integer(options.intervalMs ?? 2000, "interval-ms", 1, 2147483647)
  const { signal } = options
  const poll = createPoll(normalize(options), read)
  for (let i = 0; i < polls && !signal?.aborted; i++) {
    if (i) {
      try {
        await sleep(interval, undefined, { signal })
      } catch (error) {
        if (signal?.aborted) return
        throw error
      }
    }
    const snapshot = await poll(signal)
    if (signal?.aborted) return
    yield snapshot
  }
}
