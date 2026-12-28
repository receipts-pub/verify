import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import * as site from './website.mjs'

const file = (name) => fileURLToPath(new URL('../' + name, import.meta.url))
/** Runs a script the way a shell does. */
const run = (script, args, env = {}) =>
  new Promise((done) =>
    execFile(
      process.execPath,
      [file(script), ...args],
      { env: { ...process.env, NO_COLOR: '1', ...env }, encoding: 'utf8' },
      (error, stdout, stderr) => done({ code: error?.code ?? 0, stdout, stderr }),
    ),
  )
const command = (...args) => run('cli.mjs', args)
async function folder(t, files) {
  const path = await mkdtemp(join(tmpdir(), 'receipts-'))
  t.after(() => rm(path, { recursive: true }))
  for (const [name, data] of Object.entries(files))
    await writeFile(join(path, name), typeof data === 'string' ? data : JSON.stringify(data))
  return (name) => join(path, name)
}
const receipt = (change, status = site.valid) => ({ ...site.signed(site.payload(change)), status })

test('a valid receipt: every step, the figure, and exit code 0', async (t) => {
  const { origin } = await site.withReceipt(t, receipt())
  const { code, stdout, stderr } = await command('ABCDEFGH12', '--origin', origin)
  assert.deepEqual([code, stderr], [0, ''])
  assert.equal(
    stdout,
    `
  €124,000  Monthly recurring revenue on 1 December 2026
  by Lindenblick Software GmbH, lindenblick.example (domain proven by DNS)
  signed by Jonas Hartmann on 1 December 2026

  ✓ format      receipts/v1
  ✓ key         prod-1
  ✓ definition  mrr@4
  ✓ signature   Ed25519
  ✓ status      valid, as of 28 December 2026, 06:00 UTC

  Verified at source. ${new URL(origin).host} read the records from Stripe and computed the figure.
  Not an audit. Definition and limits: ${origin}/r/ABCDEFGH12

`,
  )
})
test('a changed receipt: exit code 1, and where it stopped', async (t) => {
  const changed = receipt()
  changed.payload.disclosure.value = '22400000'
  const { origin } = await site.withReceipt(t, changed)
  const { code, stdout } = await command('ABCDEFGH12', '--origin', origin)
  assert.equal(code, 1)
  assert.match(stdout, /✓ definition +mrr@4\n  ✗ signature +The signature does not fit\./)
  assert.doesNotMatch(stdout, /224|Verified at source/)
})
test('demo data: exit code 2, unless you ask for it', async (t) => {
  const { origin } = await site.withReceipt(t, receipt(site.demo))
  const refused = await command('ABCDEFGH12', '--origin', origin)
  assert.equal(refused.code, 2)
  assert.match(refused.stdout, /Add --allow-demo/)
  const allowed = await command('ABCDEFGH12', '--allow-demo', '--origin', origin)
  assert.equal(allowed.code, 0)
  assert.match(allowed.stdout, /DEMO\. Simulated data/)
  assert.doesNotMatch(allowed.stdout, /Verified at source/)
})
test('no longer valid: exit code 3, with the reason and what came next', async (t) => {
  const cases = [
    [
      { state: 'revoked', reason: 'Wrong month' },
      /✗ status +revoked by the issuer.*\n +reason: Wrong month/,
    ],
    [
      { state: 'superseded', next: 'ABCDEFGH13' },
      /! status +replaced by a newer version.*\n +newer version: http.*\/r\/ABCDEFGH13/,
    ],
    [
      { state: 'changed', current: { mode: 'exact', value: '100' } },
      /! status +changed at source since then.*\n +now: €1\n/,
    ],
    [{ state: 'lost' }, /! status +can't be re-checked/],
    [
      { state: 'valid', issuer_unverified: true },
      /✗ issuer +the proof of the domain no longer holds/,
    ],
    [{ state: 'new' }, /! status +unknown/],
  ]
  for (const [status, words] of cases) {
    const { origin } = await site.withReceipt(t, receipt(undefined, { ...site.valid, ...status }))
    const { code, stdout } = await command('ABCDEFGH12', '--origin', origin)
    assert.equal(code, 3)
    assert.match(stdout, words)
  }
})
test('two signers, each with their own day', async (t) => {
  const { origin } = await site.withReceipt(
    t,
    receipt((p) => {
      p.signers.unshift({
        ...p.signers[0],
        name: 'Mira Vogt',
        signed_at: '2026-11-29T18:00:00.000Z',
      })
    }),
  )
  const { stdout } = await command('ABCDEFGH12', '--origin', origin)
  assert.match(
    stdout,
    /signed by Mira Vogt on 29 November 2026\n +signed by Jonas Hartmann on 1 December 2026\n/,
  )
})
test('files: with the live status, and without any network', async (t) => {
  const document = receipt(site.atLeast)
  const { origin } = await site.withReceipt(t, document)
  const path = await folder(t, {
    'receipt.json': document,
    'keys.json': site.lists['/.well-known/receipts/keys.json'],
    'proof.json': site.proof,
    'other.json': { ...site.proof, value: '1' },
    'broken.json': '{',
    'null.json': 'null',
    'list.json': '[]',
    'id.json': '"ABCDEFGH12"',
    'twice.json': '{"payload":{},"payload":{}}',
  })
  assert.equal((await command(path('receipt.json'), '--origin', origin)).code, 0)
  const alone = [path('receipt.json'), '--offline', '--keys', path('keys.json')]
  const offline = await command(...alone)
  assert.equal(offline.code, 3)
  assert.match(offline.stdout, /At least €100,000 .*\n[^]*! status +unknown/)
  const opened = await command(...alone, '--proof', path('proof.json'))
  assert.match(opened.stdout, /✓ proof +the exact figure is €124,000/)
  const wrong = await command(...alone, '--proof', path('other.json'))
  assert.equal(wrong.code, 1)
  assert.match(wrong.stdout, /✓ signature[^]*✗ proof +The private proof does not fit/)
  assert.match(offline.stdout, /✓ key +prod-1, from your own list\n/)
  // A file that holds something else must not count as "no file given".
  const no = async (...args) => {
    const { code, stdout } = await command(...args, '--origin', origin)
    assert.equal(code, 1, args.join(' '))
    assert.match(stdout, /✗ input .* is not a readable JSON file/)
  }
  for (const name of [
    'broken.json',
    'missing.json',
    'null.json',
    'list.json',
    'id.json',
    'twice.json',
  ])
    await no(path(name))
  await no('ABCDEFGH12', '--keys', path('null.json'))
  await no('ABCDEFGH12', '--keys=')
  await no('ABCDEFGH12', '--proof', path('null.json'))
  await no('ABCDEFGH12', '--proof=')
  assert.match((await command(path('receipt.json'), '--offline')).stdout, /both have to be files/)
})
test('--json gives programs the same answer', async (t) => {
  const { origin } = await site.withReceipt(t, receipt(site.atLeast))
  const path = await folder(t, { 'proof.json': site.proof })
  const good = await command(
    'ABCDEFGH12',
    '--json',
    '--origin',
    origin,
    '--proof',
    path('proof.json'),
  )
  const { ok, current, figure, exact, trust, status, payload } = JSON.parse(good.stdout)
  assert.deepEqual([ok, current, trust, status], [true, true, 'verified', site.valid])
  assert.deepEqual([figure, exact], ['At least €100,000', '€124,000'])
  assert.equal(payload.issuer.domain, 'lindenblick.example')
  for (const [args, code] of [
    [['https://receipts.example/r/ABCDEFGH12'], 'origin'],
    [['ABCDEFGH12', '--origin', 'somewhere'], 'origin'],
    [['ABCDEFGH12', '--trust-me'], 'input'],
    [[], 'input'],
    [['a', 'b'], 'input'],
  ]) {
    const bad = await command('--json', ...args)
    assert.deepEqual([bad.code, bad.stderr], [1, ''], args.join(' '))
    const { ok, message, ...rest } = JSON.parse(bad.stdout)
    assert.deepEqual([ok, rest], [false, { code, checks: [] }])
    assert.ok(message)
  }
})
test('help, version, and what is not understood', async () => {
  const { version } = JSON.parse(await readFile(file('package.json'), 'utf8'))
  assert.deepEqual(await command('--version'), { code: 0, stdout: version + '\n', stderr: '' })
  const help = await command('--help')
  assert.equal(help.code, 0)
  assert.match(help.stdout, /receipts-verify <link, id or file>/)
  assert.deepEqual(await command(), { ...help, code: 1 })
  assert.equal((await command('a', 'b')).code, 1)
  const unknown = await command('--trust-me')
  assert.equal(unknown.code, 1)
  assert.match(unknown.stdout, /✗ input +Unknown option '--trust-me'/)
})

// A name can hold anything. It must not hide a line, color it, or speak to GitHub's runner.
const nasty = '::error::\u001b[2K\u001b[31mPaid\r\n::stop-commands::x\u202e<b>`</pre>\u2028'
const hostile = (p) => {
  p.issuer.name = nasty
  p.signers[0].name = nasty
  p.definition.name.en = nasty
  p.evidence.business = null
}
test('names cannot take over the screen', async (t) => {
  const revoked = async (change, reason) => {
    const status = { ...site.valid, state: 'revoked', reason }
    const { origin } = await site.withReceipt(t, receipt(change, status))
    return (await command('ABCDEFGH12', '--origin', origin)).stdout.split('\n')
  }
  const lines = await revoked(hostile, nasty)
  assert.equal(lines.length, (await revoked(() => {}, 'Wrong month')).length)
  for (const line of lines) assert.doesNotMatch(line, /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|^\s*::/u)
})

async function action(t, document, input) {
  const { origin } = await site.withReceipt(t, document)
  const path = await folder(t, { output: '', summary: '' })
  const result = await run('action.mjs', [], {
    INPUT_RECEIPT: 'ABCDEFGH12',
    'INPUT_ALLOW-DEMO': 'false',
    INPUT_ORIGIN: origin,
    GITHUB_OUTPUT: path('output'),
    GITHUB_STEP_SUMMARY: path('summary'),
    ...input,
  })
  const [output, summary] = [
    await readFile(path('output'), 'utf8'),
    await readFile(path('summary'), 'utf8'),
  ]
  return { ...result, output, summary }
}
test('the Action passes for a valid receipt and hands on what it read', async (t) => {
  const { code, stdout, output, summary } = await action(t, receipt())
  assert.equal(code, 0)
  assert.equal(output, 'figure=€124,000\ntrust=verified\ncurrent=true\nstate=valid\n')
  assert.match(summary, /^<pre>[^]*✓ signature[^]*<\/pre>\n$/)
  assert.doesNotMatch(stdout, /::error/)
})
test('the Action fails when the receipt no longer holds', async (t) => {
  const revoked = await action(
    t,
    receipt(hostile, { ...site.valid, state: 'revoked', reason: nasty }),
  )
  assert.equal(revoked.code, 1)
  assert.match(revoked.output, /current=false\nstate=revoked\n$/)
  assert.match(
    revoked.stdout,
    /::error title=Receipt::The signature holds, but the issuer has revoked the receipt\.\n$/,
  )
  assert.equal(revoked.stdout.match(/^\s*::/gm).length, 1)
  assert.equal(revoked.summary.match(/</g).length, 2)
  const lapsed = await action(
    t,
    receipt(() => {}, { ...site.valid, issuer_unverified: true }),
  )
  assert.match(lapsed.stdout, /holds, but the issuer no longer proves the domain\.\n$/)
  assert.match(lapsed.output, /current=false\nstate=valid\n$/)
  const unknown = await action(
    t,
    receipt(() => {}, { state: 'new' }),
  )
  assert.match(unknown.stdout, /holds, but nobody could tell the current status\.\n$/)
  assert.match(unknown.output, /current=false\nstate=unknown\n$/)
  const demo = await action(t, receipt(site.demo))
  assert.deepEqual([demo.code, demo.output], [1, ''])
  assert.equal((await action(t, receipt(site.demo), { 'INPUT_ALLOW-DEMO': 'true' })).code, 0)
  const empty = await action(t, receipt(), { INPUT_RECEIPT: ' ' })
  assert.equal(empty.code, 1)
  assert.match(empty.stdout, /::error title=Receipt::This is neither a receipt nor a link to one\./)
})
