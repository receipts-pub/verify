import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import * as tool from '../verify.mjs'
import * as site from './website.mjs'

const { canonicalize, checkReceipt, figure, openProof, parseJson, sourceFits, trustOf } = tool

const example = async (name) =>
  JSON.parse(await readFile(new URL(`../examples/${name}.json`, import.meta.url), 'utf8'))
const offline = (keys, more) => ({ keys, offline: true, ...more })
const published = site.lists['/.well-known/receipts/keys.json']
const demoKeys = site.lists['/.well-known/receipts/demo-keys.json']
/** Runs the check on a receipt that we changed and then signed again, without a network. */
const checkSigned = (change, options) =>
  checkReceipt(site.signed(site.payload(change)), offline(published, options))
const stops = (code) => ({ name: 'ReceiptError', code })

test('canonical JSON: the examples from RFC 8785', () => {
  const example = String.raw`{"numbers": [333333333.33333329, 1E30, 4.50, 2e-3, 0.000000000000000000000000001],
    "string": "\u20ac$\u000F\u000aA'\u0042\u0022\u005c\\\"\/", "literals": [null, true, false]}`
  assert.equal(
    canonicalize(JSON.parse(example)),
    String.raw`{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],"string":"€$\u000f\nA'B\"\\\\\"/"}`,
  )
  const order = String.raw`{"\u20ac": "Euro Sign", "\r": "Carriage Return", "\ufb33": "Hebrew Letter Dalet With Dagesh",
    "1": "One", "\ud83d\ude00": "Emoji: Grinning Face", "\u0080": "Control", "\u00f6": "Latin Small Letter O With Diaeresis"}`
  assert.deepEqual(Object.values(JSON.parse(canonicalize(JSON.parse(order)))).length, 7)
  assert.deepEqual(canonicalize(JSON.parse(order)).match(/(?<=:")[^"]+/g), [
    'Carriage Return',
    'One',
    'Control',
    'Latin Small Letter O With Diaeresis',
    'Euro Sign',
    'Emoji: Grinning Face',
    'Hebrew Letter Dalet With Dagesh',
  ])
})
test('canonical JSON: refuses what JSON cannot hold', () => {
  for (const value of [undefined, NaN, Infinity, 1n, () => {}, '\ud800', { a: undefined }])
    assert.throws(() => canonicalize(value), TypeError)
  assert.equal(canonicalize(-0), '0')
})

test('JSON in which a name stands twice is refused, at any depth', () => {
  const fine = [
    '{}',
    '[]',
    '7',
    '"a:b"',
    '{"a":"x\\":\\"y:"}',
    '[{"a":1},{"a":[{"a":null}]}]',
    '{"a":{"b":1},"b":1}',
  ]
  for (const text of fine) assert.deepEqual(parseJson(text), JSON.parse(text))
  const twice = [
    '{"a":1,"a":1}',
    '{"a":1,"\\u0061":2}',
    '[{"b":{"a":1,"c":":","a":2}}]',
    '{"__proto__":1,"__proto__":2}',
  ]
  for (const text of twice) assert.throws(() => parseJson(text), SyntaxError, text)
  assert.throws(() => parseJson('{'), SyntaxError)
})

test('the example from receipts.pub passes, and any changed character stops it', async () => {
  const receipt = await example('receipt')
  const keys = await example('demo-keys')
  const options = offline(keys, { allowDemo: true })
  const { figure, trust, checks } = await checkReceipt(receipt, options)
  assert.deepEqual([figure, trust], ['€124,000', 'demo'])
  assert.deepEqual(
    checks.map((c) => c.name),
    ['format', 'key', 'definition', 'signature'],
  )
  let changed = 0
  const visit = async (value, set) => {
    if (typeof value === 'object' && value !== null)
      for (const k of Object.keys(value)) await visit(value[k], (v) => (value[k] = v))
    else {
      const others = typeof value === 'string' ? [value + 'x', value.slice(1)] : [null, 7]
      for (const other of others.filter((v) => v !== value)) {
        set(other)
        await assert.rejects(checkReceipt(receipt, options), { name: 'ReceiptError' })
        changed++
      }
      set(value)
    }
  }
  await visit(receipt.payload, null)
  assert.ok(changed > 100, `only ${changed} changes tried`)
  await checkReceipt(receipt, options)
})

test('a changed figure fails at the signature', async () => {
  const receipt = site.signed(site.payload())
  receipt.payload.disclosure.value = '22400000'
  await assert.rejects(checkReceipt(receipt, offline(published)), stops('signature'))
})
test('a changed definition fails at its fingerprint', async () => {
  const receipt = site.signed(site.payload())
  receipt.payload.definition.exclusions.en = 'Nothing'
  await assert.rejects(checkReceipt(receipt, offline(published)), stops('definition'))
})
test('a signature from another key fails, even under the right name', async () => {
  const stranger = site.signed(site.payload(), site.keys.test)
  await assert.rejects(checkReceipt(stranger, offline(published)), stops('signature'))
})

test('every key counts only for its own time and environment', async () => {
  const june = { issued_at: '2026-06-30T23:59:59.999Z', key_id: 'prod-0' }
  const signedBy = (key, fields) =>
    checkReceipt(
      site.signed(
        site.payload((p) => Object.assign(p, fields)),
        key,
      ),
      offline(published),
    )
  await signedBy(site.retired, june)
  await assert.rejects(
    signedBy(site.retired, { ...june, issued_at: '2026-07-01T00:00:00.000Z' }),
    stops('key'),
  )
  await assert.rejects(
    signedBy(site.keys.production, { issued_at: '2025-12-31T23:59:59.999Z' }),
    stops('key'),
  )
  await signedBy(site.keys.production, { issued_at: '2026-01-01T00:00:00.000Z' })
  await assert.rejects(signedBy(site.keys.production, { key_id: 'prod-9' }), stops('key'))
})
test('a receipt that names two keys is refused, even when both are good', async () => {
  const second = { ...site.keys.production.published, key_id: 'prod-2' }
  const receipt = { ...site.signed(site.payload()), key_id: 'prod-2' }
  const keys = { keys: [...published.keys, second] }
  await assert.rejects(checkReceipt(receipt, offline(keys)), stops('key'))
})
test('a demo key in the production list still signs nothing for production', async () => {
  const mixed = { keys: [{ ...site.keys.demo.published, environment: 'production' }] }
  const receipt = site.signed(site.payload(site.demo))
  await assert.rejects(checkReceipt(receipt, offline(mixed, { allowDemo: true })), stops('key'))
})
test('key lists that are broken are refused, unreadable entries are skipped', async () => {
  const receipt = site.signed(site.payload())
  for (const keys of [{}, { keys: {} }, []])
    await assert.rejects(checkReceipt(receipt, offline(keys)), stops('keys'))
  await assert.rejects(checkReceipt(receipt, offline({ keys: [null, 'prod-1'] })), stops('key'))
  const active = site.keys.production.published
  for (const change of [{ note: 'x' }, { active_from: 'soon' }, { retired_at: undefined }])
    await assert.rejects(
      checkReceipt(receipt, offline({ keys: [{ ...active, ...change }] })),
      stops('key'),
    )
  const noise = { ...active, spki: 'A'.repeat(59) + '=' }
  await assert.rejects(checkReceipt(receipt, offline({ keys: [noise] })), stops('signature'))
  await checkReceipt(receipt, offline({ keys: [null, 7, { key_id: 'prod-7' }, ...published.keys] }))
})

test('two keys with one name are refused, whichever comes first', async () => {
  const active = site.keys.production.published
  const stopped = { ...active, retired_at: '2026-11-01T00:00:00.000Z' }
  for (const keys of [
    [active, stopped],
    [stopped, active],
    [active, { ...active, note: 'x' }],
    [{ key_id: active.key_id }, active],
  ])
    await assert.rejects(
      checkReceipt(site.signed(site.payload()), offline({ keys })),
      stops('keys'),
    )
})

test('demo and test receipts are refused, unless you ask for them', async () => {
  const receipt = site.signed(site.payload(site.demo))
  await assert.rejects(checkReceipt(receipt, offline(demoKeys)), stops('demo'))
  const result = await checkReceipt(receipt, offline(demoKeys, { allowDemo: true }))
  assert.equal(result.trust, 'demo')
})

// Even with a signature that fits. So not even our own key can make a receipt say too much.
const contradictions = {
  'demo data under a production key': (p) => {
    p.evidence.connector = 'fixture'
    delete p.evidence.stripe_mode
    delete p.evidence.access
  },
  'a demo receipt with a production key': (p) => (site.demo(p), (p.key_id = 'prod-1')),
  'a demo receipt that names Stripe as its source': (p) => {
    site.demo(p)
    Object.assign(p.evidence, { connector: 'stripe', stripe_mode: 'test', access: 'stripe_app' })
  },
  'Stripe test data in production': (p) => (p.evidence.stripe_mode = 'test'),
  'Stripe without its mode': (p) => delete p.evidence.stripe_mode,
  'Stripe without the way it was reached': (p) => delete p.evidence.access,
  'a typed-in figure as verified': (p) => (site.selfAttested(p), (p.tier = 1)),
  'a typed-in figure as re-checked': (p) => (site.selfAttested(p), (p.check_type = 'rechecked')),
  'a verified figure without its source account': (p) => (p.evidence.account = null),
  'a verified figure without the time of the fetch': (p) => (p.evidence.fetched_at = null),
  'a verified figure without the query': (p) => (p.evidence.query_hash = null),
  'a verified figure from a company without a proven domain': (p) =>
    (p.issuer.verification = 'email'),
  'a demo company in production': (p) => (p.issuer.verification = 'demo'),
  'a proof of the domain that we do not know': (p) => (p.issuer.verification = 'DNS'),
  'a proof of the domain by the name of a function': (p) => (p.issuer.verification = 'constructor'),
  'a signer from another company': (p) => (p.signers[0].domain = 'other.example'),
  'a signer whose domain only ends the same': (p) =>
    (p.signers[0].domain = 'notlindenblick.example'),
  'no signer': (p) => (p.signers = []),
  'three signers': (p) => (p.signers = [1, 2, 3].map(() => p.signers[0])),
  'a signer nobody can see': (p) => (p.signers[0].name = ' \u200b\u3000\ufe0f\u3164'),
  'a minimum without a commitment': (p) => (site.atLeast(p), (p.commitment = null)),
  'an exact figure with a commitment': (p) => (p.commitment = 'd'.repeat(64)),
  'a snapshot without its root': (p) => (p.evidence.merkle_root = null),
  'a closed period with a root': (p) => (p.check_type = 'rechecked'),
  'a closed period with a rule for roots': (p) => {
    p.check_type = 'rechecked'
    p.evidence.merkle_root = null
  },
  'a first version that replaces another': (p) => (p.supersedes = 'ABCDEFGH11'),
  'a second version that replaces nothing': (p) => (p.version = 2),
  'a definition under another name': (p) => (p.definition_ref = 'arr@4'),
  'a field we do not know': (p) => (p.audited = true),
  'a field we do not know, further inside': (p) => (p.evidence.audited = true),
  'a missing field': (p) => delete p.metric,
  'another schema': (p) => (p.schema = 'receipts/v2'),
  'an amount as a number': (p) => (p.disclosure.value = 12400000),
  'an amount with a decimal point': (p) => (p.disclosure.value = '124000.00'),
  'an amount with a leading zero': (p) => (p.disclosure.value = '012400000'),
  'an unknown way to disclose': (p) => (p.disclosure = { mode: 'most', value: '1' }),
  'a way to disclose by the name of a function': (p) => {
    site.atLeast(p)
    p.disclosure = { mode: 'constructor' }
  },
  'a way to disclose that is no word': (p) => (p.disclosure.mode = { toString: null }),
  'a range that runs backwards': (p) => {
    site.atLeast(p)
    p.disclosure = { mode: 'range', min: '50000000', max: '10000000' }
  },
  'rounded to a step of zero': (p) => {
    site.atLeast(p)
    p.disclosure = { mode: 'rounded', value: '12400000', step: '0' }
  },
  'rounded to an odd step': (p) => {
    site.atLeast(p)
    p.disclosure = { mode: 'rounded', value: '12400000', step: '7' }
  },
  'a currency we do not know': (p) => (p.currency = 'BTC'),
  'a day that does not exist': (p) => (p.period.start = '2026-02-30'),
  'a period that ends before it starts': (p) => (p.period.end = '2026-11-30'),
  'a time without a zone': (p) => (p.issued_at = '2026-12-01T09:05:00'),
  'a time finer than a key counts': (p) => (p.issued_at = '2026-12-01T09:05:00.0009Z'),
  'an id with letters that look alike': (p) => (p.id = 'ABCDEFGHIO'),
  'an empty name': (p) => (p.issuer.name = ''),
  'a name longer than 2,000 characters': (p) => (p.issuer.name = 'x'.repeat(2001)),
}
test('contradictions are refused, even when they are signed', async (t) => {
  for (const [name, change] of Object.entries(contradictions))
    await t.test(name, async () => {
      for (const keys of [published, demoKeys])
        await assert.rejects(checkSigned(change, { keys, allowDemo: true }), stops('format'))
    })
})
test('half a character is refused, because it has no canonical JSON', async () => {
  const receipt = site.signed(site.payload())
  receipt.payload.issuer.name = 'Lindenblick \ud83d'
  await assert.rejects(checkReceipt(receipt, offline(published)), stops('format'))
})
test('what fits together passes', async (t) => {
  const fine = {
    'a typed-in figure': site.selfAttested,
    'a typed-in figure with only a mailbox': (p) => {
      site.selfAttested(p)
      p.issuer.verification = 'email'
    },
    'a closed period': (p) => {
      p.check_type = 'rechecked'
      p.evidence.merkle_root = null
      delete p.evidence.merkle_scheme
    },
    'a signer from a subdomain': (p) => (p.signers[0].domain = 'mail.Lindenblick.example'),
    'two signers': (p) => p.signers.push({ ...p.signers[0], name: 'Mira Vogt' }),
    'an older signature without the statement': (p) => delete p.signers[0].statement_ref,
    'a second version': (p) => Object.assign(p, { version: 2, supersedes: 'ABCDEFGH11' }),
    'a minimum': site.atLeast,
    'a range': (p) => {
      site.atLeast(p)
      p.disclosure = { mode: 'range', min: '-100', max: '50000000' }
    },
    'a rounded figure': (p) => {
      site.atLeast(p)
      p.disclosure = { mode: 'rounded', value: '12000000', step: '1000000' }
    },
    'a name with 2,000 emoji': (p) => (p.issuer.name = '😀'.repeat(2000)),
  }
  for (const [name, change] of Object.entries(fine)) await t.test(name, () => checkSigned(change))
})

test('the status comes from the website', async (t) => {
  const receipt = site.signed(site.payload())
  const { origin, asked } = await site.withReceipt(t, { ...receipt, status: site.valid })
  for (const input of [
    'ABCDEFGH12',
    `${origin}/r/ABCDEFGH12`,
    `${origin}/r/ABCDEFGH12.json?a=b#c`,
  ]) {
    const result = await checkReceipt(input, { origin })
    assert.deepEqual([result.current, result.status], [true, site.valid])
    assert.equal(result.url, `${origin}/r/ABCDEFGH12`)
  }
  assert.equal((await checkReceipt(receipt, { origin })).current, true)
  assert.deepEqual([...new Set(asked)].sort(), [
    '/.well-known/receipts/keys.json',
    '/r/ABCDEFGH12.json',
  ])
})
test('a file cannot claim its own status', async (t) => {
  const receipt = site.signed(site.payload())
  const revoked = { ...site.valid, state: 'revoked', reason: 'Wrong month' }
  const { origin } = await site.withReceipt(t, { ...receipt, status: revoked })
  const result = await checkReceipt({ ...receipt, status: site.valid }, { origin })
  assert.deepEqual([result.current, result.status], [false, revoked])
  const alone = await checkReceipt({ ...receipt, status: site.valid }, offline(published))
  assert.deepEqual([alone.current, alone.status], [false, null])
})
test('only "valid" is current', async (t) => {
  const statuses = [
    { ...site.valid, state: 'changed', current: { mode: 'exact', value: '1' } },
    { ...site.valid, state: 'superseded', next: 'ABCDEFGH13' },
    { ...site.valid, state: 'lost', since: '2026-12-20T00:00:00.000Z' },
    { ...site.valid, issuer_unverified: true },
    { ...site.valid, state: 'perfect' },
    { ...site.valid, note: 'trust me' },
    undefined,
  ]
  for (const status of statuses) {
    const { origin } = await site.withReceipt(t, { ...site.signed(site.payload()), status })
    assert.equal((await checkReceipt('ABCDEFGH12', { origin })).current, false)
  }
})
test('a status that contradicts itself is no status', async (t) => {
  const contradictory = [
    { ...site.valid, relation: 'below' },
    { ...site.valid, next: 'ABCDEFGH13' },
    { ...site.valid, reason: 'Wrong month' },
    { ...site.valid, state: 'lost', current: { mode: 'exact', value: '1' } },
    { ...site.valid, state: 'changed', relation: 'below' },
    { ...site.valid, state: 'changed', current: { mode: 'threshold', min: '1' } },
    { ...site.valid, checked_at: '2026-12-01T09:04:59.999Z' },
    { ...site.valid, state: { toString: null } },
    { state: 'constructor' },
    { state: 'valid' },
  ]
  for (const status of contradictory) {
    const { origin } = await site.withReceipt(t, { ...site.signed(site.payload()), status })
    const result = await checkReceipt('ABCDEFGH12', { origin })
    assert.deepEqual([result.current, result.status], [false, null])
  }
})
test('a minimum has no new figure, only where it lies now', async (t) => {
  const changed = { ...site.valid, state: 'changed' }
  const ask = async (status) => {
    const receipt = site.signed(site.payload(site.atLeast))
    const { origin } = await site.withReceipt(t, { ...receipt, status })
    return (await checkReceipt('ABCDEFGH12', { origin })).status
  }
  assert.equal((await ask({ ...changed, relation: 'within' })).relation, 'within')
  assert.equal(await ask({ ...changed, current: { mode: 'threshold', min: '1' } }), null)
  assert.equal(await ask({ ...changed, current: { mode: 'exact', value: '1' } }), null)
})
test('an answer with two states counts as no answer', async (t) => {
  const receipt = site.signed(site.payload())
  const twice = JSON.stringify({ ...receipt, status: site.valid }).replace(
    '"state":',
    '"state":"revoked","state":',
  )
  const { origin } = await site.withReceipt(t, (_, response) => response.end(twice))
  assert.equal((await checkReceipt(receipt, { origin })).status, null)
  await assert.rejects(checkReceipt('ABCDEFGH12', { origin }), stops('unavailable'))
})
test('the website has to show the same receipt', async (t) => {
  const receipt = site.signed(site.payload())
  const other = site.signed(site.payload((p) => (p.disclosure.value = '1')))
  const { origin } = await site.withReceipt(t, { ...other, status: site.valid })
  await assert.rejects(checkReceipt(receipt, { origin }), stops('mismatch'))
  const wrong = await site.website(t, { '/r/ABCDEFGH13.json': receipt })
  await assert.rejects(checkReceipt('ABCDEFGH13', { origin: wrong.origin }), stops('mismatch'))
})
test('without an answer there is no status, and without keys no check', async (t) => {
  const receipt = site.signed(site.payload())
  const silent = await site.website(t, {})
  assert.equal((await checkReceipt(receipt, { origin: silent.origin })).status, null)
  await assert.rejects(checkReceipt('ABCDEFGH12', { origin: silent.origin }), stops('unavailable'))
  const locked = await site.website(t, { '/.well-known/receipts/keys.json': null })
  await assert.rejects(checkReceipt(receipt, { origin: locked.origin }), stops('keys'))
})
test('a redirect is an error, wherever it leads', async (t) => {
  const receipt = { ...site.signed(site.payload()), status: site.valid }
  const { origin } = await site.website(t, {
    '/real.json': receipt,
    '/r/ABCDEFGH12.json': (_, response) =>
      response.writeHead(302, { location: '/real.json' }).end(),
  })
  await assert.rejects(checkReceipt('ABCDEFGH12', { origin }), stops('unavailable'))
})

test('only links to the trusted website count', async () => {
  const codes = {
    'https://receipts.example/r/ABCDEFGH12': 'origin',
    'https://receipts.pub.example/r/ABCDEFGH12': 'origin',
    'https://receipts.pub@example.com/r/ABCDEFGH12': 'origin',
    'https://user:pass@receipts.pub/r/ABCDEFGH12': 'origin',
    'http://receipts.pub/r/ABCDEFGH12': 'origin',
    'https://receipts.pub/o/lindenblick': 'input',
    'https://receipts.pub/r/abc': 'input',
    'https://receipts.pub/x/../r/ABCDEFGH1O': 'input',
    'some text': 'input',
    '': 'input',
  }
  for (const [link, code] of Object.entries(codes))
    await assert.rejects(checkReceipt(link), stops(code), link)
  const addresses = ['http://receipts.pub', 'ftp://receipts.pub', 'https://a:b@receipts.pub']
  for (const origin of [...addresses, 'receipts.pub', ''])
    await assert.rejects(checkReceipt('ABCDEFGH12', { origin }), stops('origin'), origin)
})
test('what is not a receipt is called that', async () => {
  for (const input of [null, [], 7, {}, { payload: {} }, { payload: [], signature: 'x' }])
    await assert.rejects(checkReceipt(input, offline(published)), stops('input'))
  await assert.rejects(checkReceipt('ABCDEFGH12', offline(published)), stops('input'))
  const receipt = site.signed(site.payload())
  await assert.rejects(checkReceipt(receipt, { offline: true }), stops('input'))
  const more = { ...receipt, verified: true }
  await assert.rejects(checkReceipt(more, offline(published)), stops('format'))
})

test('trust: only live Stripe data is verified', () => {
  assert.equal(trustOf(site.payload()), 'verified')
  assert.equal(trustOf(site.payload(site.selfAttested)), 'self-attested')
  assert.equal(trustOf(site.payload(site.demo)), 'demo')
  assert.equal(trustOf(site.payload((p) => (p.environment = 'test'))), 'test')
})
test('the Stripe account is compared with the issuer', () => {
  const fits = (evidence) => sourceFits(site.payload((p) => Object.assign(p.evidence, evidence)))
  assert.equal(fits({}), 'same')
  assert.equal(fits({ business: 'LINDENBLICK' }), 'same')
  assert.equal(fits({ website: 'app.lindenblick.example' }), 'same')
  assert.equal(fits({ business: 'Someone Else' }), 'different')
  assert.equal(fits({ website: 'example.com' }), 'different')
  assert.equal(fits({ business: null, website: null }), 'unknown')
  assert.equal(sourceFits(site.payload(site.selfAttested)), null)
})
test('names are compared the way people write them', () => {
  const fits = (issuer, business) =>
    sourceFits(
      site.payload((p) => {
        p.issuer.name = issuer
        Object.assign(p.evidence, { business, website: null })
      }),
    )
  for (const [issuer, business] of [
    ['Müller', 'Mueller UG (haftungsbeschränkt)'],
    ['Mu\u0308ller', 'MÜLLER GmbH & Co. KG'],
    ['Café Groß', 'cafe gross'],
    ['Weber Software e.K.', 'Weber Software'],
    ['株式会社東京', '株式会社東京'],
    ['राम', 'राम GmbH'],
  ])
    assert.equal(fits(issuer, business), 'same', issuer)
  for (const [issuer, business] of [
    ['東京', '北京'],
    ['राम', 'रम'],
    ['かき', 'がき'],
    ['GmbH', 'AG'],
    ['Müller', 'Möller'],
    ['Weber Software', 'Weber Hardware'],
  ])
    assert.equal(fits(issuer, business), 'different', issuer)
})
test('figures read the same as on receipts.pub', () => {
  const exact = (value) => ({ mode: 'exact', value })
  const cases = [
    [exact('12400000'), 'EUR', '€124,000', '124.000 €'],
    [exact('123456789'), 'USD', '$1,234,567.89', '1.234.567,89 $'],
    [exact('5'), 'GBP', '£0.05', '0,05 £'],
    [exact('0'), 'EUR', '€0', '0 €'],
    [exact('-2050'), 'CHF', '−CHF 20.50', '−20,50 CHF'],
    [exact('1500'), 'JPY', '¥1,500', '1.500 ¥'],
    [exact('1500'), 'COUNT', '1,500', '1.500'],
    [
      { mode: 'rounded', value: '120000000', step: '10000000' },
      'EUR',
      '≈ €1,200,000',
      '≈ 1.200.000 €',
    ],
    [
      { mode: 'threshold', min: '100000000' },
      'EUR',
      'At least €1,000,000',
      'Mindestens 1.000.000 €',
    ],
    [{ mode: 'range', min: '100', max: '50000' }, 'EUR', '€1 – €500', '1 € – 500 €'],
  ]
  for (const [disclosure, currency, en, de] of cases) {
    assert.equal(figure(disclosure, currency), en)
    assert.equal(figure(disclosure, currency, 'de'), de)
  }
})
test('a private proof opens only its own receipt', () => {
  const payload = site.payload(site.atLeast)
  assert.equal(openProof(site.proof, payload), '12400000')
  const others = [
    { ...site.proof, value: '12400001' },
    { ...site.proof, salt: 'd'.repeat(64) },
    { ...site.proof, id: 'ABCDEFGH13' },
    { ...site.proof, note: 'x' },
    null,
    'proof',
  ]
  for (const proof of others) assert.equal(openProof(proof, payload), null)
  assert.equal(openProof(site.proof, site.payload()), null)
  const copied = { ...payload, id: 'ABCDEFGH13' }
  assert.equal(openProof(site.proof, copied), null)
})
test('a private proof has to agree with what the receipt shows', () => {
  const opens = (disclosure, value = site.proof.value) => {
    const proof = { ...site.proof, value }
    const commitment = createHash('sha256').update(canonicalize(proof)).digest('hex')
    return openProof(proof, { ...site.payload(), disclosure, commitment }) === value
  }
  const range = (min, max) => ({ mode: 'range', min, max })
  const rounded = (value, step) => ({ mode: 'rounded', value, step })
  assert.equal(opens({ mode: 'threshold', min: '12400000' }), true)
  assert.equal(opens({ mode: 'threshold', min: '12400001' }), false)
  assert.equal(opens(range('10000000', '12400000')), true)
  assert.equal(opens(range('10000000', '12399999')), false)
  assert.equal(opens(range('12400001', '50000000')), false)
  assert.equal(opens(rounded('12000000', '1000000')), true)
  assert.equal(opens(rounded('13000000', '1000000')), false)
  // Halves go up, and away from zero. The website rounds the same way.
  for (const [exact, shown] of [
    ['15', '20'],
    ['14', '10'],
    ['-15', '-20'],
    ['-14', '-10'],
    ['-4', '0'],
  ]) {
    assert.equal(opens(rounded(shown, '10'), exact), true, exact)
    assert.equal(opens(rounded(String(Number(shown) + 10), '10'), exact), false, exact)
  }
  assert.equal(opens(rounded('7', '1'), '7'), true)
})
