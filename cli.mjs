#!/usr/bin/env node
// The command: receipts-verify <link, id or file>
import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { describe, describeError } from './report.mjs'
import { ORIGIN, ReceiptError, checkReceipt, figure, openProof, parseJson } from './verify.mjs'

const usage = `
  receipts-verify <link, id or file> [options]

  Checks a receipt from ${ORIGIN} on your own computer.

  --allow-demo      also accept demo and test receipts, whose figures are made up
  --proof <file>    open a private proof: the exact figure behind "At least €100,000"
  --keys <file>     use a key list you saved, instead of the one on the website
  --offline         don't use the network, needs --keys and a saved receipt
  --origin <url>    trust another website instead of ${ORIGIN}
  --json            print the result as JSON
  --version, --help

  Exit code
  0  the signature holds, and the receipt is valid today
  1  the check failed
  2  a demo or test receipt, and --allow-demo is missing
  3  the signature holds, but the receipt is no longer valid or its status is unknown
`
const flag = { type: 'boolean', default: false }
const value = { type: 'string' }
const options = {
  'allow-demo': flag,
  proof: value,
  keys: value,
  offline: flag,
  origin: value,
  json: flag,
  version: flag,
  help: { ...flag, short: 'h' },
}

/** The object in a file. Anything else in it is a mistake, and must not count as "not given". */
async function readJson(path) {
  try {
    const value = parseJson(await readFile(path, 'utf8'))
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value
  } catch {
    // The reason doesn't matter, the message below says what to look at.
  }
  throw new ReceiptError('input', `"${path}" is not a readable JSON file.`)
}
function readArguments() {
  try {
    return parseArgs({ options, allowPositionals: true })
  } catch (error) {
    throw new ReceiptError('input', error.message)
  }
}

let asJson = process.argv.includes('--json')
const print = (lines) => console.log(asJson ? JSON.stringify(lines, null, 2) : lines.join('\n'))

try {
  const { values, positionals } = readArguments()
  if (values.version) {
    const { version } = await readJson(new URL('package.json', import.meta.url))
    console.log(version)
  } else if (values.help) {
    console.log(usage)
  } else if (positionals.length !== 1) {
    if (asJson) throw new ReceiptError('input', 'Name one receipt: a link, an id or a file.')
    console.log(usage)
    process.exitCode = 1
  } else {
    // People copy "receipts.pub/r/…" without https. Everything that is no link or id is a file.
    const given = positionals[0].replace(/^(?=receipts\.pub\/)/, 'https://')
    const isFile = !/^https?:\/\//i.test(given) && !/^[0-9A-Z]{10}$/.test(given)
    const result = await checkReceipt(isFile ? await readJson(given) : given, {
      allowDemo: values['allow-demo'],
      offline: values.offline,
      origin: values.origin,
      keys: values.keys === undefined ? undefined : await readJson(values.keys),
    })
    if (values.proof !== undefined) {
      const exact = openProof(await readJson(values.proof), result.payload)
      if (exact === null)
        throw new ReceiptError(
          'proof',
          'The private proof does not fit this receipt.',
          result.checks,
        )
      result.exact = figure({ mode: 'exact', value: exact }, result.payload.currency)
      result.checks.push({ name: 'proof', detail: 'the exact figure is ' + result.exact })
    }
    print(asJson ? { ok: true, ...result } : describe(result))
    process.exitCode = result.current ? 0 : 3
  }
} catch (error) {
  if (!(error instanceof ReceiptError)) throw error
  const { code, message, checks } = error
  print(asJson ? { ok: false, code, message, checks } : describeError(error))
  if (!asJson && code === 'demo') console.log('  Add --allow-demo to look at it anyway.\n')
  process.exitCode = code === 'demo' ? 2 : 1
}
