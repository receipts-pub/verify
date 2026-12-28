// A small receipts website for the tests. It makes its own keys, so every receipt here can be
// changed and signed again. Nothing in this folder can sign a real one.
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { createServer } from 'node:http'
import { canonicalize } from '../verify.mjs'

const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex')
const both = (text) => ({ en: text, de: text })

function newKey(key_id, environment) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const spki = publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
  const active_from = '2026-01-01T00:00:00.000Z'
  return { privateKey, published: { key_id, environment, spki, active_from, retired_at: null } }
}
export const keys = {
  production: newKey('prod-1', 'production'),
  test: newKey('test-1', 'test'),
  demo: newKey('demo-1', 'demo'),
}
/** Published, but retired: it signed receipts until the end of June. */
export const retired = newKey('prod-0', 'production')
retired.published.retired_at = '2026-07-01T00:00:00.000Z'

/** A figure computed from live Stripe data. Every test changes what it is about. */
export function payload(change = () => {}) {
  const definition = {
    id: 'mrr',
    version: 4,
    custom: false,
    name: both('Monthly recurring revenue'),
    description: both('Recurring subscription prices, as a monthly amount.'),
    formula: both('Sum of price × quantity'),
    inclusions: both('Active subscriptions'),
    exclusions: both('Tax and trials'),
    scope: both('Covers only payments processed through this Stripe account.'),
    fx: both('No conversion'),
    period: both('One moment, UTC'),
    limitations: both('Usage-based prices are missing.'),
  }
  const p = {
    schema: 'receipts/v1',
    environment: 'production',
    id: 'ABCDEFGH12',
    version: 1,
    supersedes: null,
    key_id: 'prod-1',
    issuer: {
      name: 'Lindenblick Software GmbH',
      domain: 'lindenblick.example',
      slug: 'lindenblick',
      verification: 'dns',
    },
    metric: 'mrr',
    currency: 'EUR',
    period: { start: '2026-12-01', end: '2026-12-01', time_zone: 'UTC' },
    definition,
    definition_ref: 'mrr@4',
    definition_hash: '',
    tier: 1,
    check_type: 'snapshot',
    disclosure: { mode: 'exact', value: '12400000' },
    commitment: null,
    evidence: {
      connector: 'stripe',
      stripe_mode: 'live',
      access: 'stripe_app',
      account: 'acct_••••0012',
      business: 'Lindenblick Software',
      website: 'lindenblick.example',
      fetched_at: '2026-12-01T09:00:00.000Z',
      records: 214,
      query_hash: 'a'.repeat(64),
      merkle_root: 'b'.repeat(64),
      merkle_scheme: 'sha256-v2',
      file_hash: null,
    },
    signers: [
      {
        name: 'Jonas Hartmann',
        signed_at: '2026-12-01T09:05:00.000Z',
        domain: 'lindenblick.example',
        statement_ref: 'publish@1',
      },
    ],
    issued_at: '2026-12-01T09:05:00.000Z',
  }
  change(p)
  p.definition_hash ||= sha256(canonicalize(p.definition))
  return p
}
/** The same company, but someone typed the figure in. */
export const selfAttested = (p) => {
  p.tier = 2
  p.check_type = 'self'
  const nothing = { account: null, business: null, website: null, fetched_at: null, records: null }
  const { file_hash } = p.evidence
  p.evidence = { connector: 'manual', ...nothing, query_hash: null, merkle_root: null, file_hash }
}
export const demo = (p) => {
  p.environment = 'demo'
  p.key_id = 'demo-1'
  p.issuer.verification = 'demo'
  p.evidence.connector = 'fixture'
  delete p.evidence.stripe_mode
  delete p.evidence.access
}
/** "At least €100,000", and the private proof of the exact figure. */
export const proof = { id: 'ABCDEFGH12', value: '12400000', salt: 'c'.repeat(64) }
export const atLeast = (p) => {
  p.disclosure = { mode: 'threshold', min: '10000000' }
  p.commitment = sha256(canonicalize(proof))
}

export function signed(p, { privateKey } = keys[p.environment] ?? keys.production) {
  const signature = sign(null, Buffer.from(canonicalize(p)), privateKey).toString('base64')
  return { payload: p, signature, key_id: p.key_id }
}
export const valid = { state: 'valid', checked_at: '2026-12-28T06:00:00.000Z' }
export const lists = {
  '/.well-known/receipts/keys.json': {
    keys: [keys.production.published, retired.published, keys.test.published],
  },
  '/.well-known/receipts/demo-keys.json': { keys: [keys.demo.published] },
}

/** Serves the given pages, by path. A function as a page answers the request itself. */
export async function website(t, pages) {
  const all = { ...lists, ...pages }
  const asked = []
  const server = createServer((request, response) => {
    asked.push(request.url)
    const page = Object.hasOwn(all, request.url) ? all[request.url] : null
    if (typeof page === 'function') return page(request, response)
    response.writeHead(page ? 200 : 404, { 'content-type': 'application/json' })
    response.end(JSON.stringify(page ?? { error: 'not found' }))
  })
  await new Promise((ready) => server.listen(0, '127.0.0.1', ready))
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  return { origin: `http://127.0.0.1:${server.address().port}`, asked }
}
/** A website with one receipt at its usual address. */
export const withReceipt = (t, document) => website(t, { '/r/ABCDEFGH12.json': document })
