# multi-exchange-quote-staleness-monitor

Compare best bids and asks, L2 books and recent trades across ten venues. The CLI and ESM library require Node.js 20 or later. Public reads need no keys.

```sh
npm install multi-exchange-quote-staleness-monitor
npx multi-exchange-quote-staleness-monitor check --symbol BTC/USDT
```

> **Hyperliquid attribution** — `@siebly/hyperliquid-api` uses referral code **SIEBLY** and a **0.1% builder-fee approval** limit. The SDK includes its builder on orders after confirmation of approval. This monitor never signs approvals, places trades or cancels orders, including in live planning mode.

To install from GitHub instead, use the following command.

```sh
npm install github:LostInSpacexoxo/multi-exchange-quote-staleness-monitor
```

## CLI

```sh
npx multi-exchange-quote-staleness-monitor --help
npx multi-exchange-quote-staleness-monitor exchanges
npx multi-exchange-quote-staleness-monitor check --symbol BTC/USDT --exchanges binance,bybit --max-age-ms 15000 --max-div-bps 25 --max-spread-bps 50 --format table
```

Example table with simulated prices. Bybit's recent trade does not clear its stale book.

```text
2026-12-01T10:00:00.000Z BTC/USDT medianMid=94500.5
exchange  market  instrument  status   bid    ask    mid      ageMs  tradeAgeMs  spreadBps  divergenceBps  identicalPolls  flags
binance   spot    BTCUSDT     healthy  94500  94501  94500.5  120    120         0.11       0.00           1               -
bybit     spot    BTCUSDT     stale    94500  94501  94500.5  20000  120         0.11       0.00           1               aged
```

```sh
npx multi-exchange-quote-staleness-monitor check --symbol BTC/USDT --exchanges all --format json
npx multi-exchange-quote-staleness-monitor check --symbol ETH/USDT --market perp --exchanges okx,bitget --format csv
npx multi-exchange-quote-staleness-monitor watch --symbol BTC/USDT --polls 3 --interval-ms 2000 --frozen-polls 3 --top-n 3 --format ndjson
```

`check` defaults to a table. `watch` defaults to three polls, waiting two seconds after each completed poll, and emits NDJSON. Increase `--polls` for longer sessions. A venue has ten seconds to respond per poll. Requests run concurrently, and a failure on one venue leaves the other results available.

- **NDJSON** emits one record per venue per poll. Filter for `event === "alert"` to isolate degraded, stale and error states. Healthy observations have `event === "quote"`, including recoveries.
- **JSON** emits a snapshot per poll. Both JSON formats include the normalized L2 levels as numeric `[price, size]` pairs in native venue units and epoch timestamps in milliseconds.
- **CSV** has one header per invocation and one row per venue per poll. CSV and table summarize the book.
- Exit code 1 indicates an invalid command, a failed plan or a venue error during monitoring. Degraded and stale observations are reported in the data and do not by themselves change the exit code. Help and exchange listing work offline.

### Live output

Actual keyless output from 26 December 2026. Values change with the market.

```sh
npx multi-exchange-quote-staleness-monitor check --symbol BTC/USDT --exchanges all --format table
```

```text
2026-12-26T09:15:03.645Z BTC/USDT medianMid=49169.767499999994
exchange     market  instrument  status    bid       ask       mid                 ageMs  tradeAgeMs  spreadBps  divergenceBps  identicalPolls  flags
gateio       spot    BTC_USDT    healthy   49170.7   49170.8   49170.75            1817   6135        0.02       0.20           1               -
kucoin       spot    BTC-USDT    healthy   49167     49167.1   49167.05            382    3492        0.02       0.55           1               -
coinbase     spot    BTC-USD     healthy   49127.3   49127.31  49127.305           1267   1831        0.00       8.64           1               -
hyperliquid  perp    BTC         healthy   49148     49149     49148.5             66     1420        0.20       4.33           1               -
kraken       spot    XBTUSDT     degraded  49166.9   49176.2   49171.55            1645   45596       1.89       0.36           1               old-trade
htx          spot    btcusdt     degraded  49172     49172.01  49172.005000000005  1605   37801       0.00       0.46           1               old-trade
binance      spot    BTCUSDT     healthy   49169.38  49169.39  49169.384999999995  4154   4154        0.00       0.08           1               -
bybit        spot    BTCUSDT     healthy   49165.8   49165.9   49165.850000000006  71     165         0.02       0.80           1               -
okx          spot    BTC-USDT    healthy   49170.1   49170.2   49170.149999999994  243    1932        0.02       0.08           1               -
bitget       spot    BTCUSDT     healthy   49171.15  49171.16  49171.155           295    1157        0.00       0.28           1               -
```

## Markets and SDKs

The monitor calls the Siebly SDK REST methods directly for books and trades. The SDKs provide typed requests, handle exchange-specific signing and attribution, and support reconnects for WebSocket consumers. This version polls REST snapshots. It leaves broker tags, order ID prefixes, partner signatures, referrals and channel headers under SDK control.

`--market auto` uses spot except for Hyperliquid perps. `--market spot` selects spot on all ten venues. `--market perp` with all venues skips Coinbase. Explicitly requesting Coinbase perps fails validation. Choose a subset with comma-separated IDs.

| ID | SDK | Source | BTC/USDT spot | BTC/USDT perp |
| --- | --- | --- | --- | --- |
| gateio | [gateio-api](https://www.npmjs.com/package/gateio-api) | [GitHub](https://github.com/sieblyio/gateio-api) | BTC_USDT | BTC_USDT |
| kucoin | [kucoin-api](https://www.npmjs.com/package/kucoin-api) | [GitHub](https://github.com/sieblyio/kucoin-api) | BTC-USDT | XBTUSDTM |
| coinbase | [coinbase-api](https://www.npmjs.com/package/coinbase-api) | [GitHub](https://github.com/sieblyio/coinbase-api) | BTC-USD | — |
| hyperliquid | [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) | [GitHub](https://github.com/sieblyio/hyperliquid-api) | UBTC/USDC via SDK coin lookup | BTC |
| kraken | [@siebly/kraken-api](https://www.npmjs.com/package/@siebly/kraken-api) | [GitHub](https://github.com/sieblyio/kraken-api) | XBTUSDT | PF_XBTUSD |
| htx | [@siebly/htx-api](https://www.npmjs.com/package/@siebly/htx-api) | [GitHub](https://github.com/sieblyio/htx-api) | btcusdt | BTC-USDT |
| binance | [binance](https://www.npmjs.com/package/binance) | [GitHub](https://github.com/sieblyio/binance) | BTCUSDT | BTCUSDT |
| bybit | [bybit-api](https://www.npmjs.com/package/bybit-api) | [GitHub](https://github.com/sieblyio/bybit-api) | BTCUSDT | BTCUSDT |
| okx | [okx-api](https://www.npmjs.com/package/okx-api) | [GitHub](https://github.com/sieblyio/okx-api) | BTC-USDT | BTC-USDT-SWAP |
| bitget | [bitget-api](https://www.npmjs.com/package/bitget-api) | [GitHub](https://github.com/sieblyio/bitget-api) | BTCUSDT | BTCUSDT |

Check the returned `market` and `instrument` before comparing prices. For USD, USDT and USDC inputs the Coinbase adapter uses USD, Kraken perps use USD, and Hyperliquid spot uses USDC. Hyperliquid spot maps BTC, ETH and SOL to their U-prefixed assets. There is no FX, stablecoin, wrapped-asset or futures basis adjustment. These differences can trigger divergence. Listings, contract names, rate limits and regional availability vary. Unsupported pairs can produce venue errors.

## Reading the diagnostics

The monitor anchors the local wall clock at startup and advances it with monotonic elapsed time. Keep that clock synchronized. Each poll uses one observation time for all venues.

| Status | Conditions in priority order |
| --- | --- |
| `error` | Read failed, timed out or produced unusable data such as an empty side, invalid level or no usable timestamp. No raw SDK error is printed. |
| `stale` | `aged` or `frozen` |
| `degraded` | Other flags, including `old-trade`, `clock-skew`, `crossed`, `wide` or `divergent` |
| `healthy` | No flags |

- `ageMs` uses the book update time where available, including the newest returned level time on Kraken spot. Binance spot and Kraken perps fall back to the latest trade. An age above `--max-age-ms` (15000) is stale. An old trade alone degrades a fresh book. Future ages are clamped to zero and timestamps over one second ahead trigger clock skew.
- A freeze requires `--frozen-polls` (3, minimum 2) consecutive identical observations of the top `--top-n` prices **and sizes** per side (3, range 1–20), plus a peer change inside that window. Failures reset that venue's history. A single venue cannot establish a freeze.
- Mid is the arithmetic mean of bid and ask. Bid at or above ask is crossed or locked. Spread equals `10000 × (ask − bid) / mid`. Above `--max-spread-bps` (50) it is wide.
- The median includes successful, uncrossed books, including aged ones. Divergence equals `10000 × abs(mid − median) / median`. Above `--max-div-bps` (25) it is divergent. With no valid reference, median and divergence are null.

## Protective plans

```sh
npx multi-exchange-quote-staleness-monitor guard-plan --symbol BTC/USDT --exchange bybit --notional-usd 50
npx multi-exchange-quote-staleness-monitor guard-plan --symbol BTC/USDT --exchange bybit --notional-usd 50 --hedge-exchange binance --side sell
npx multi-exchange-quote-staleness-monitor guard-plan --symbol BTC/USDT --exchange bybit --notional-usd 50 --live
```

The planner samples public data across peers for the freeze window. Dry-run is the default. A stale target can produce one recommendation to cancel the oldest open order that fits the budget. An optional healthy hedge venue and explicit side add one immediate-or-cancel limit recommendation at its best price, splitting the budget equally. An unavailable hedge venue leaves only the cancel recommendation. A fresh target returns empty actions. A target read failure on the final poll stops the plan.

Limits are **USD 100 total and three actions per invocation**. Only USD, USDC and USDT pairs are eligible. The planner makes no private calls, inspects no positions or open orders and always reports `executed: false`. Before acting, verify exposure, actual USD value, available depth, contract multipliers, tick sizes and open order IDs.

`--live` requires two consecutive stale observations ending on the extra confirmation poll. It checks for nonempty environment variables for the target and any hedge venue. It does not authenticate or validate their values. Use uppercase venue IDs with `_API_KEY` and `_API_SECRET` (for example `BYBIT_API_KEY` and `BYBIT_API_SECRET`). KuCoin, OKX and Bitget also require `_API_PASSPHRASE`. Hyperliquid uses `HYPERLIQUID_PRIVATE_KEY` alone. Never pass credentials as CLI arguments.

## ESM library

```js
import { check, watch, formatSnapshot, guardPlan } from "multi-exchange-quote-staleness-monitor"

const symbol = "BTC/USDT"
const snapshot = await check({ symbol, exchanges: ["kraken", "coinbase"] })
console.log(formatSnapshot(snapshot, "table"))

for await (const poll of watch({ symbol, polls: 3, intervalMs: 2000, frozenPolls: 3 })) {
  console.log(formatSnapshot(poll, "ndjson"))
}

const plan = await guardPlan({ symbol, exchange: "bybit", notionalUsd: 50 })
console.log(plan.actions)
```

Pass an `AbortSignal` as `watch({ symbol, signal })` to stop early. The exported `Reader` type describes the optional second argument to `check`, `watch` and `guardPlan` for offline replay or testing.

## Development

```sh
npm ci
npm run typecheck
npm run lint
npm run build
npm test
npm run verify:package
```

The offline suite mocks SDK traffic and checks signed order attribution with ephemeral test material. Package verification uses npm and tar to check the package contents, install in a temporary directory and smoke-test the CLI and ESM exports.

`npm run test:live` refuses to run unless explicitly enabled. The following opt-in test requests public BTC market data from all ten venues without keys or orders. It retries missing venues twice and fails if any still lack a two-sided book or recent trade timestamp.

```sh
RUN_LIVE_TESTS=1 npm run test:live
```

[MIT license](LICENSE)
