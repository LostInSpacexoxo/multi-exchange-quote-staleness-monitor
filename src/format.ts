import type { Snapshot } from "./model.js"

export const formats = ["table", "json", "ndjson", "csv"] as const
export type Format = (typeof formats)[number]
function csv(value: string) {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value
}

export function formatSnapshot(
  snapshot: Snapshot,
  format: Format = "table",
  header = true,
): string {
  const { venues, ...context } = snapshot
  if (format === "json") return JSON.stringify(snapshot)
  if (format === "ndjson")
    return venues
      .map((v) =>
        JSON.stringify({ ...context, event: v.status === "healthy" ? "quote" : "alert", ...v }),
      )
      .join("\n")
  const labels = [
    "exchange",
    "market",
    "instrument",
    "status",
    "bid",
    "ask",
    "mid",
    "ageMs",
    "tradeAgeMs",
    "spreadBps",
    "divergenceBps",
    "identicalPolls",
    "flags",
  ]
  const rows = venues.map((v) =>
    v.status === "error"
      ? [v.exchange, v.market, "", v.status, "", "", "", "", "", "", "", "", v.error]
      : [
          v.exchange,
          v.market,
          v.instrument,
          v.status,
          v.bid,
          v.ask,
          v.mid,
          v.ageMs,
          v.tradeAgeMs,
          v.spreadBps,
          v.divergenceBps,
          v.identicalPolls,
          v.flags.join("|"),
        ],
  )
  if (format === "csv") {
    const prefix = [context.observedAtMs, context.symbol, context.medianMid]
    return [
      ...(header ? [["observedAtMs", "symbol", "medianMid", ...labels]] : []),
      ...rows.map((row) => [...prefix, ...row]),
    ]
      .map((row) => row.map((cell) => csv(String(cell ?? ""))).join(","))
      .join("\n")
  }
  if (format !== "table") throw Error("Invalid format")
  const table = [
    labels,
    ...rows.map((row) =>
      row.map((cell, i) => {
        if (typeof cell === "number" && (i === 9 || i === 10)) return cell.toFixed(2)
        return cell === null || cell === "" ? "-" : String(cell)
      }),
    ),
  ]
  const widths = labels.map((_, i) => Math.max(...table.map((row) => row[i]?.length ?? 0)))
  const title = `${new Date(context.observedAtMs).toISOString()} ${context.symbol} medianMid=${context.medianMid ?? "-"}`
  return [
    title,
    ...table.map((row) =>
      row
        .map((s, i) => s.padEnd(widths[i] ?? 0))
        .join("  ")
        .trimEnd(),
    ),
  ].join("\n")
}
