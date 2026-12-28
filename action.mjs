// The GitHub Action. action.yml describes its inputs and outputs.
import { appendFile } from 'node:fs/promises'
import { stripVTControlCharacters } from 'node:util'
import { describe, describeError, problemOf } from './report.mjs'
import { ReceiptError, checkReceipt } from './verify.mjs'

const input = (name) => (process.env['INPUT_' + name.toUpperCase()] ?? '').trim()
const write = (file, text) => (file ? appendFile(file, text) : undefined)
const html = (text) =>
  text.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c])

let lines
let problem = null
try {
  const result = await checkReceipt(input('receipt'), {
    allowDemo: input('allow-demo') === 'true',
    origin: input('origin') || undefined,
  })
  const { figure, trust, current, status } = result
  lines = describe(result)
  if (!current) problem = problemOf(result)
  const outputs = { figure, trust, current, state: status?.state ?? 'unknown' }
  const text = Object.entries(outputs).map(([name, value]) => `${name}=${value}\n`)
  await write(process.env.GITHUB_OUTPUT, text.join(''))
} catch (error) {
  if (!(error instanceof ReceiptError)) throw error
  lines = describeError(error)
  problem = error.message
}
const plain = stripVTControlCharacters(lines.join('\n'))
console.log(plain)
await write(process.env.GITHUB_STEP_SUMMARY, `<pre>${html(plain)}</pre>\n`)
if (problem) {
  console.log('::error title=Receipt::' + problem)
  process.exitCode = 1
}
