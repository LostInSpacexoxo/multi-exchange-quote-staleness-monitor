import { afterEach } from "node:test"
import nock from "nock"

// Block even unmatched SDK paths. Never consult configured proxies.
process.env.NO_PROXY = "*"
process.env.no_proxy = "*"
nock.disableNetConnect()
afterEach(() => nock.cleanAll())
export const mock = () => nock(/^https:\/\//)
