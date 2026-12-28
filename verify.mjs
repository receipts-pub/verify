// Checks a receipt from https://receipts.pub on your own computer.
//
// It never asks the website whether a receipt is right. It fetches the receipt and the public
// keys, and does every check here. No dependencies: what you read is what runs.
// docs/format.md describes the format. MIT License.
import { createHash, createPublicKey, verify as verifySignature } from 'node:crypto'

/** The only website whose receipts and keys count, unless you name another one. */
export const ORIGIN = 'https://receipts.pub'

/** Why a check stopped. `code` never changes its meaning, `checks` lists what had passed before. */
export class ReceiptError extends Error {
  constructor(code, message, checks = []) {
    super(message)
    this.name = 'ReceiptError'
    this.code = code
    this.checks = checks
  }
}

// 1. Canonical JSON (RFC 8785): the one spelling of a JSON value, so that everyone signs and
//    checks the same bytes. JavaScript already writes numbers and strings the way the RFC asks.

export function canonicalize(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalize).join(',') + ']'
  if (isObject(value)) {
    // sort() compares UTF-16 code units, which is the order the RFC prescribes.
    const members = Object.keys(value).sort()
    return '{' + members.map((k) => canonicalize(k) + ':' + canonicalize(value[k])).join(',') + '}'
  }
  const possible =
    value === null ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value)) ||
    (typeof value === 'string' && value.isWellFormed())
  if (!possible) throw new TypeError('This value has no canonical JSON.')
  return JSON.stringify(value)
}
const sha256 = (string) => createHash('sha256').update(string, 'utf8').digest('hex')

/** Reads JSON, but not if a name stands in it twice: other programs could read the other value. */
export function parseJson(string) {
  let members = -1 // The outermost value counts as one, too.
  const value = JSON.parse(string, function (_, v) {
    if (!Array.isArray(this)) members++
    return v
  })
  const colons = string.replace(/"(?:[^"\\]|\\.)*"/g, '').split(':').length - 1
  if (colons !== members) throw new SyntaxError('A name stands in this JSON twice.')
  return value
}

// 2. The format. A field or a value that isn't listed here is something this version doesn't
//    know. Then it refuses the receipt, instead of leaving out what it can't judge.

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)
const object = (fields) => (v) =>
  isObject(v) &&
  Object.keys(v).every((k) => Object.hasOwn(fields, k)) &&
  Object.entries(fields).every(([k, fits]) => fits(v[k]))
const matches = (pattern) => (v) => typeof v === 'string' && pattern.test(v)
const oneOf =
  (...values) =>
  (v) =>
    values.includes(v)
const nullable = (fits) => (v) => v === null || fits(v)
const optional = (fits) => (v) => v === undefined || fits(v)

// [...v] counts characters, so an emoji is one and not two.
const text = (v) => typeof v === 'string' && v !== '' && [...v].length <= 2000 && v.isWellFormed()
const name = (v) => text(v) && /[^\p{C}\p{Z}\p{M}\p{DI}]/u.test(v) // Something in it can be seen.
const count = (v) => Number.isSafeInteger(v) && v >= 0
const positive = (v) => count(v) && v > 0
const id = matches(/^[0-9A-HJKMNP-TV-Z]{10}$/)
const hash = matches(/^[0-9a-f]{64}$/)
const amount = matches(/^(0|-?[1-9]\d{0,26})$/)
const keyId = matches(/^[A-Za-z0-9_-]{1,60}$/)
const day = (v) =>
  matches(/^\d{4}-\d\d-\d\d$/)(v) &&
  !Number.isNaN(Date.parse(v)) &&
  new Date(v).toISOString().startsWith(v)
const moment = (v) =>
  matches(/^[\d-]{10}T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d{1,3})?Z$/)(v) && day(v.slice(0, 10))
const label = '[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?'
const domain = matches(new RegExp(`^(?=.{1,253}$)${label}(\\.${label})*$`, 'i'))
const twoLanguages = object({ en: text, de: text })

/** An object whose other fields depend on one of them. */
const oneKind = (field, kinds) => (v) =>
  isObject(v) &&
  typeof v[field] === 'string' &&
  Object.hasOwn(kinds, v[field]) &&
  object({ [field]: text, ...kinds[v[field]] })(v)

const environment = oneOf('production', 'test', 'demo')
const disclosed = oneKind('mode', {
  exact: { value: amount },
  rounded: { value: amount, step: matches(/^10{0,26}$/) },
  threshold: { min: amount },
  range: { min: amount, max: amount },
})
const disclosure = (v) => disclosed(v) && (v.mode !== 'range' || BigInt(v.min) < BigInt(v.max))

const payloadFields = object({
  schema: oneOf('receipts/v1'),
  environment,
  id,
  version: positive,
  supersedes: nullable(id),
  key_id: keyId,
  issuer: object({ name, domain, slug: text, verification: oneOf('dns', 'email', 'demo') }),
  metric: text,
  currency: oneOf('EUR', 'USD', 'GBP', 'CHF', 'CAD', 'AUD', 'JPY', 'COUNT'),
  period: object({ start: day, end: day, time_zone: oneOf('UTC') }),
  definition: object({
    id: matches(/^[a-z0-9-]+$/),
    version: positive,
    custom: oneOf(true, false),
    name: twoLanguages,
    description: twoLanguages,
    formula: twoLanguages,
    inclusions: twoLanguages,
    exclusions: twoLanguages,
    scope: twoLanguages,
    fx: twoLanguages,
    period: twoLanguages,
    limitations: twoLanguages,
  }),
  definition_ref: text,
  definition_hash: hash,
  tier: oneOf(1, 2),
  check_type: oneOf('snapshot', 'rechecked', 'self'),
  disclosure,
  commitment: nullable(hash),
  evidence: object({
    connector: oneOf('manual', 'stripe', 'fixture'),
    stripe_mode: optional(oneOf('test', 'live')),
    access: optional(oneOf('restricted_key', 'stripe_app')),
    account: nullable(text),
    business: nullable(text),
    website: nullable(text),
    fetched_at: nullable(moment),
    records: nullable(count),
    query_hash: nullable(hash),
    merkle_root: nullable(hash),
    merkle_scheme: optional(oneOf('sha256-v2')),
    file_hash: nullable(hash),
  }),
  signers: (v) =>
    Array.isArray(v) &&
    (v.length === 1 || v.length === 2) &&
    v.every(
      object({
        name,
        signed_at: moment,
        domain,
        statement_ref: optional(matches(/^[a-z][a-z0-9-]*@[1-9]\d*$/)),
      }),
    ),
  issued_at: moment,
})
const signedFields = object({
  payload: payloadFields,
  signature: matches(/^[A-Za-z0-9+/]{86}==$/),
  key_id: keyId,
})
const keyFields = object({
  key_id: keyId,
  environment,
  spki: matches(/^[A-Za-z0-9+/]{59}=$/),
  active_from: moment,
  retired_at: nullable(moment),
})
const status = (more) => ({ checked_at: moment, issuer_unverified: optional(oneOf(true)), ...more })
const statusFields = oneKind('state', {
  valid: status(),
  changed: status({
    since: optional(moment),
    current: optional(disclosure),
    relation: optional(oneOf('below', 'within', 'above')),
  }),
  revoked: status({ reason: optional(text) }),
  superseded: status({ next: optional(id) }),
  lost: status({ since: optional(moment) }),
})

const belongsTo = (host, owner) => ('.' + host.toLowerCase()).endsWith('.' + owner.toLowerCase())
const environmentOfKey = (key) => /^(demo|test)-/.exec(key)?.[1] ?? 'production'

/** Fields that have to agree with each other, so that no receipt can claim more than it shows. */
function consistent(p) {
  const { connector, stripe_mode, access, fetched_at, query_hash, account } = p.evidence
  const manual = connector === 'manual'
  const stripe = connector === 'stripe'
  return (
    // Demo and test receipts have keys and sources of their own, and never pass for production.
    environmentOfKey(p.key_id) === p.environment &&
    (manual || (connector === 'fixture') === (p.environment === 'demo')) &&
    stripe_mode === (stripe ? (p.environment === 'production' ? 'live' : 'test') : undefined) &&
    stripe === (access !== undefined) &&
    // A figure someone typed in is attested, never verified.
    manual === (p.tier === 2) &&
    manual === (p.check_type === 'self') &&
    (manual || Boolean(fetched_at && query_hash && account)) &&
    // With only a confirmed mailbox, a company can attest figures, but not have them verified.
    (manual || p.issuer.verification !== 'email') &&
    (p.environment === 'demo' || p.issuer.verification !== 'demo') &&
    p.signers.every((s) => belongsTo(s.domain, p.issuer.domain)) &&
    // Anything less than the exact figure comes with a commitment to the exact one.
    (p.disclosure.mode === 'exact') === (p.commitment === null) &&
    (p.check_type === 'snapshot') === (p.evidence.merkle_root !== null) &&
    (p.check_type === 'snapshot' || p.evidence.merkle_scheme === undefined) &&
    (p.version === 1) === (p.supersedes === null) &&
    p.period.start <= p.period.end &&
    p.definition_ref === p.definition.id + '@' + p.definition.version
  )
}

/** A status has to fit the receipt that it stands next to. */
function statusFits(status, { disclosure: { mode }, issued_at }) {
  const shown = mode === 'exact' || mode === 'rounded'
  return (
    statusFields(status) &&
    Date.parse(status.checked_at) >= Date.parse(issued_at) &&
    // A new figure is shown the way the old one was. Of a minimum or a range, only where it lies now.
    (status.current === undefined || (shown && status.current.mode === mode)) &&
    (status.relation === undefined || !shown)
  )
}

// 3. What a receipt says, in words.

/** Only a figure that the website computed from live Stripe data is "verified". */
export function trustOf(payload) {
  if (payload.environment !== 'production') return payload.environment
  return payload.tier === 1 ? 'verified' : 'self-attested'
}

// "Müller UG (haftungsbeschränkt)" and "MUELLER" are one name, and so are "Café" and "cafe".
const umlauts = { ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss' }
const legalForms =
  /\b(gmbh|mbh|ug|haftungsbeschraenkt|ag|se|kg|kgaa|ohg|gbr|e\. ?k|co|inc|corp|ltd|limited|llc|plc)\b/g
const plainName = (typed) =>
  typed
    .normalize('NFC')
    .toLowerCase()
    .replace(/[äöüß]/g, (letter) => umlauts[letter])
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '') // Accents. In other scripts, marks are letters of their own.
    .replace(legalForms, '')
    .replace(/[^\p{L}\p{M}\p{N}]/gu, '')

/** Do the name and website of the Stripe account fit the issuer? null: there is no account. */
export function sourceFits(payload) {
  const { issuer, evidence, tier } = payload
  if (tier !== 1) return null
  if (!evidence.business && !evidence.website) return 'unknown'
  const names = [issuer.name, issuer.domain.split('.')[0]].map(plainName)
  const business = evidence.business && plainName(evidence.business)
  const nameFits = !evidence.business || (business !== '' && names.includes(business))
  const websiteFits = !evidence.website || belongsTo(evidence.website, issuer.domain)
  return nameFits && websiteFits ? 'same' : 'different'
}

/** The figure, exactly as far as the issuer discloses it: "At least €100,000". */
export function figure(disclosed, currency, language = 'en') {
  const german = language === 'de'
  const cents = !['JPY', 'COUNT'].includes(currency)
  const unit = { EUR: '€', USD: '$', GBP: '£', JPY: '¥', COUNT: '' }[currency] ?? currency
  // Amounts are whole numbers in the smallest unit, as text. "12400000" is €124,000.
  const money = (minor) => {
    const digits = minor.replace('-', '').padStart(cents ? 3 : 1, '0')
    const whole = cents ? digits.slice(0, -2) : digits
    const rest = cents ? digits.slice(-2) : '00'
    const number =
      whole.replace(/\B(?=(\d{3})+$)/g, german ? '.' : ',') +
      (rest === '00' ? '' : (german ? ',' : '.') + rest)
    const before = unit.length > 1 ? unit + ' ' : unit
    const after = unit && ' ' + unit
    return (minor.startsWith('-') ? '−' : '') + (german ? number + after : before + number)
  }
  const { mode, value, min, max } = disclosed
  if (mode === 'threshold') return (german ? 'Mindestens ' : 'At least ') + money(min)
  if (mode === 'range') return money(min) + ' – ' + money(max)
  return (mode === 'rounded' ? '≈ ' : '') + money(value)
}

/** Is this exact amount what the receipt shows in another form? Halves round away from zero. */
function covers({ mode, value, step, min, max }, exact) {
  const amount = BigInt(exact)
  if (mode === 'rounded') {
    const unit = BigInt(step)
    const half = amount < 0n ? -unit / 2n : unit / 2n
    return ((amount + half) / unit) * unit === BigInt(value)
  }
  return amount >= BigInt(min) && (mode === 'threshold' || amount <= BigInt(max))
}

/**
 * Checks a private proof. An issuer who publishes "At least €100,000" can hand you this file to
 * show you the exact amount. Returns that amount in the smallest unit, or null if it doesn't fit.
 */
export function openProof(proof, payload) {
  const fits =
    object({ id, value: amount, salt: hash })(proof) &&
    proof.id === payload.id &&
    sha256(canonicalize(proof)) === payload.commitment &&
    covers(payload.disclosure, proof.value)
  return fits ? proof.value : null
}

// 4. The check.

async function getJson(url) {
  // A redirect could lead to another website, so it counts as an error.
  const response = await fetch(url, {
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) throw new Error('The website answered with status ' + response.status + '.')
  return parseJson(await response.text())
}

/** Splits a document into what is signed and the status, which isn't. */
function split(document) {
  const { status, ...signed } = isObject(document) ? document : {}
  if (!isObject(signed.payload) || !text(signed.signature))
    throw new ReceiptError('input', 'This is not a receipt.')
  if (!signedFields(signed) || !consistent(signed.payload))
    throw new ReceiptError(
      'format',
      'This version does not know the format of this receipt. Update the tool, or do not rely on it.',
    )
  return { signed, status: statusFits(status, signed.payload) ? status : null }
}

function trustedOrigin(address) {
  const url = URL.canParse(address) ? new URL(address) : null
  const local = url?.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname)
  if ((url?.protocol !== 'https:' && !local) || url.username || url.password)
    throw new ReceiptError('origin', 'The trusted website needs an address with https.')
  return url.origin
}

/** The id from a link such as https://receipts.pub/r/7KM4X9P2A8, or the id itself. */
function readId(input, origin) {
  if (id(input)) return input
  if (!URL.canParse(input))
    throw new ReceiptError('input', 'This is neither a receipt nor a link to one.')
  const url = new URL(input)
  if (url.origin !== origin || url.username || url.password)
    throw new ReceiptError(
      'origin',
      `This link does not lead to ${origin}. Only receipts there count.`,
    )
  const found = /^\/r\/([^/]+?)(\.json)?\/?$/.exec(url.pathname)?.[1]
  if (!id(found)) throw new ReceiptError('input', 'This link does not lead to a receipt.')
  return found
}

/**
 * Checks one receipt. Throws a ReceiptError as soon as something is wrong.
 *
 * `input` is a link, an id, or the receipt as an object. Options:
 * - `allowDemo`: also accept demo and test receipts. Their figures are made up.
 * - `keys`: a key list you saved earlier, as an object. Then the website isn't asked for its keys.
 * - `offline`: don't use the network. Needs `keys` and the receipt as an object.
 * - `origin`: the website whose receipts and keys you trust.
 */
export async function checkReceipt(input, options = {}) {
  const { allowDemo = false, keys, offline = false } = options
  const origin = trustedOrigin(options.origin ?? ORIGIN)
  const checks = []
  const pass = (name, detail) => checks.push({ name, detail })
  const stop = (code, message) => {
    throw new ReceiptError(code, message, checks)
  }
  const wanted = typeof input === 'string' ? readId(input, origin) : null
  if (offline && (wanted || !keys))
    stop('input', 'Without the network, the receipt and the keys both have to be files.')

  // The receipt itself. What this version doesn't understand, it refuses.
  const document = wanted
    ? await getJson(`${origin}/r/${wanted}.json`).catch(() =>
        stop('unavailable', `${origin} has no such receipt, or does not answer.`),
      )
    : input
  const { signed, status: ownStatus } = split(document)
  const { payload, signature, key_id } = signed
  if (wanted && payload.id !== wanted) stop('mismatch', 'The website sent a different receipt.')
  if (payload.key_id !== key_id) stop('key', 'The receipt names two different keys.')
  pass('format', payload.schema)
  if (payload.environment !== 'production' && !allowDemo)
    stop('demo', `This is a ${payload.environment} receipt. Its figure is made up.`)

  // The public key. It has to belong to the same environment and to the time of issue.
  const file = payload.environment === 'demo' ? 'demo-keys.json' : 'keys.json'
  const list =
    keys ??
    (await getJson(`${origin}/.well-known/receipts/${file}`).catch(() =>
      stop('keys', `The public keys of ${origin} are not available.`),
    ))
  if (!Array.isArray(list?.keys)) stop('keys', 'This is not a list of keys.')
  const [key, another] = list.keys.filter((k) => k?.key_id === key_id)
  if (another) stop('keys', 'The list has two keys with the same name.')
  if (!keyFields(key) || key.environment !== payload.environment)
    stop('key', 'The key of this receipt is not among the published ones.')
  const issued = Date.parse(payload.issued_at)
  const retired = key.retired_at ? Date.parse(key.retired_at) : Infinity
  if (issued < Date.parse(key.active_from) || issued >= retired)
    stop('key', 'The key was not in use when the receipt was issued.')
  pass('key', key_id + (keys ? ', from your own list' : ''))

  // The definition has its own fingerprint, so everyone can tell what exactly was counted.
  if (sha256(canonicalize(payload.definition)) !== payload.definition_hash)
    stop('definition', 'The definition does not fit its fingerprint.')
  pass('definition', payload.definition_ref)

  // Ed25519 over the canonical JSON of everything the receipt says.
  const message = Buffer.from(canonicalize(payload), 'utf8')
  if (!signatureFits(message, signature, key.spki))
    stop('signature', 'The signature does not fit. Something was changed after signing.')
  pass('signature', 'Ed25519')

  // The status can change, so it isn't signed. It only counts when it comes from the website now:
  // a file could claim anything about itself.
  let status = wanted ? ownStatus : null
  if (!wanted && !offline) {
    const live = await getJson(`${origin}/r/${payload.id}.json`)
      .then(split)
      .catch(() => null)
    if (live && canonicalize(live.signed) !== canonicalize(signed))
      stop('mismatch', 'The website shows a different receipt under this id.')
    status = live?.status ?? null
  }

  return {
    id: payload.id,
    url: `${origin}/r/${payload.id}`,
    figure: figure(payload.disclosure, payload.currency),
    trust: trustOf(payload),
    /** true: the signature holds, and the website still calls the receipt valid. */
    current: status?.state === 'valid' && !status.issuer_unverified,
    status,
    checks,
    payload,
  }
}

function signatureFits(message, signature, spki) {
  try {
    const key = createPublicKey({ key: Buffer.from(spki, 'base64'), format: 'der', type: 'spki' })
    return (
      key.asymmetricKeyType === 'ed25519' &&
      verifySignature(null, message, key, Buffer.from(signature, 'base64'))
    )
  } catch {
    return false
  }
}
