// Says in plain words what a check found. Used by the command and by the GitHub Action.
import { styleText } from 'node:util'
import { figure, sourceFits } from './verify.mjs'

const trust = {
  verified: (host) =>
    `Verified at source. ${host} read the records from Stripe and computed the figure.`,
  'self-attested': () =>
    'Self-attested. A named person entered this figure. It was not compared with source records.',
  test: () => 'TEST. Issued on a test system. Not a real business figure.',
  demo: () => 'DEMO. Simulated data, signed with a demo key. Not a real business figure.',
}
const states = {
  valid: 'valid',
  changed: 'changed at source since then',
  revoked: 'revoked by the issuer',
  superseded: 'replaced by a newer version',
  lost: "can't be re-checked, the source is no longer connected",
}
const relations = {
  below: 'below what the receipt says',
  within: 'still within what the receipt says',
  above: 'above what the receipt says',
}
const domains = {
  dns: 'domain proven by DNS',
  email: 'only a mailbox confirmed, no proof of the domain',
  demo: 'domain not verified',
}
const source = {
  different: [
    'The name or website of the Stripe account differs from this issuer.',
    'Find out how they belong together before you rely on the figure.',
  ],
  unknown: ['The Stripe account names no business and no website to compare with this issuer.'],
}

const english = (options) => new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' })
const days = english({ day: 'numeric', month: 'long', year: 'numeric' })
const clock = english({ hour: '2-digit', minute: '2-digit' })
const day = (iso) => days.format(new Date(iso))
const moment = (iso) => `${day(iso)}, ${clock.format(new Date(iso))} UTC`
const period = ({ start, end }) =>
  start === end ? 'on ' + day(start) : 'for ' + days.formatRange(new Date(start), new Date(end))

const marked = (color, sign) => (name, detail) =>
  '  ' + styleText(color, sign) + ' ' + name.padEnd(12) + detail
const passed = marked('green', '✓')
const failed = marked('red', '✗')
const doubt = marked('yellow', '!')

// Names and reasons are typed by people. Control characters in them could rewrite the screen.
const clean = (value) =>
  JSON.parse(JSON.stringify(value), (_, v) =>
    typeof v === 'string' ? v.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ') : v,
  )

const problems = {
  valid: 'the issuer no longer proves the domain',
  changed: 'the figure at the source is different now',
  revoked: 'the issuer has revoked the receipt',
  superseded: 'a newer version has replaced the receipt',
  lost: 'the source is no longer connected, so nobody can re-check the figure',
}
/** What is wrong when the signature holds and the receipt still isn't current. */
export const problemOf = ({ status }) =>
  `The signature holds, but ${problems[status?.state] ?? 'nobody could tell the current status'}.`

/** The lines for a receipt that passed. Each starts with our words, not with something typed. */
export function describe(result) {
  const { payload: p, status, checks, url } = clean(result)
  const statusLine = { valid: passed, revoked: failed }[status?.state] ?? doubt
  return [
    '',
    `  ${styleText('bold', result.figure)}  ${p.definition.name.en} ${period(p.period)}`,
    `  by ${p.issuer.name}, ${p.issuer.domain} (${domains[p.issuer.verification]})`,
    ...p.signers.map((s) => `  signed by ${s.name} on ${day(s.signed_at)}`),
    '',
    ...checks.map((c) => passed(c.name, c.detail)),
    status
      ? statusLine('status', `${states[status.state]}, as of ${moment(status.checked_at)}`)
      : doubt('status', 'unknown, there was no answer that this version understands'),
    status?.reason && `      reason: ${status.reason}`,
    status?.current && `      now: ${figure(status.current, p.currency)}`,
    status?.relation && `      now: ${relations[status.relation]}`,
    status?.next && `      newer version: ${url.replace(p.id, status.next)}`,
    status?.issuer_unverified && failed('issuer', 'the proof of the domain no longer holds'),
    '',
    `  ${trust[result.trust](new URL(url).host)}`,
    ...(source[sourceFits(p)] ?? []).map((line) => '  ' + line),
    `  Not an audit. Definition and limits: ${url}`,
    '',
  ].filter((line) => typeof line === 'string')
}

/** The lines for a receipt that did not pass: what was fine, and where it stopped. */
export function describeError(error) {
  const { code, message, checks } = clean({ ...error, message: error.message })
  return ['', ...checks.map((c) => passed(c.name, c.detail)), failed(code, message), '']
}
