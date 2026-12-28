# The receipt format, `receipts/v1`

This page has everything you need to check a receipt in any language. [`verify.mjs`](../verify.mjs) does exactly what it says, in about 460 lines. [`receipt.schema.json`](receipt.schema.json) holds the same fields as a JSON Schema.

- [Where to find a receipt](#where-to-find-a-receipt)
- [How to check it](#how-to-check-it)
- [Canonical JSON](#canonical-json)
- [Fields](#fields)
- [How values are written](#how-values-are-written)
- [Rules between fields](#rules-between-fields)
- [Status](#status)
- [Private proofs](#private-proofs)
- [What a valid signature doesn't tell you](#what-a-valid-signature-doesnt-tell-you)
- [Try your own checker](#try-your-own-checker)

## Where to find a receipt

| Address | What you get |
| --- | --- |
| `https://receipts.pub/r/{id}` | The page for people |
| `https://receipts.pub/r/{id}.json` | The receipt with its signature and current status |
| `https://receipts.pub/.well-known/receipts/keys.json` | Public keys, the retired ones included |
| `https://receipts.pub/.well-known/receipts/demo-keys.json` | Keys for demo receipts, kept apart on purpose |

A receipt looks like this:

```json
{
  "payload": { "schema": "receipts/v1", "id": "7KM4X9P2A8", "…": "…" },
  "signature": "Base64 of 64 bytes",
  "key_id": "demo-examples-20261222",
  "status": { "state": "valid", "checked_at": "2026-12-22T20:43:01.165Z" }
}
```

Only `payload` is signed. `status` can change every day, so it stays outside.

## How to check it

Stop at the first step that fails.

1. **Decide whom you trust.** Only fetch from `https://receipts.pub`. Refuse links to other websites, and treat a redirect as an error. A fake website could publish a fake receipt together with a key that fits.
2. **Fetch the receipt.** The `id` in `payload` has to be the one you asked for.
3. **Check the format.** Refuse unknown fields, unknown values, names that stand in the same object twice, and [contradictions](#rules-between-fields). Something you don't know could change what the receipt means.
4. **Look at `payload.environment`.** Only `production` is about a real business. Refuse `demo` and `test`, unless that is what you want to see.
5. **Find the key.** Use `demo-keys.json` for demo receipts and `keys.json` for all others. The entry needs the same `key_id` and the same `environment` as the receipt, and `key_id` has to be the same inside and outside of `payload`. If two entries have this `key_id`, stop. Ignore all other entries, also those that you can't read.
6. **Check the key's time.** `active_from` ≤ `issued_at` < `retired_at`. A `retired_at` of `null` means that the key is still in use.
7. **Check the definition.** The SHA-256 of `canonical(payload.definition)`, in lowercase hexadecimal, has to be `definition_hash`.
8. **Check the signature.** Ed25519 ([RFC 8032](https://www.rfc-editor.org/rfc/rfc8032)) over the UTF-8 bytes of `canonical(payload)`. The key is in `spki`, as Base64 of the DER form.
9. **Read the status.** It only counts when you have just fetched it. If you started from a file, fetch the receipt again. It has to be the same apart from `status`.

The receipt is current if `state` is `valid` and `issuer_unverified` is missing. In every other case it isn't. That includes a missing answer and a status that breaks a [rule](#status). A good signature alone doesn't make a receipt current.

The list of keys looks like this. It can have more members next to `keys`, ignore those.

```json
{
  "keys": [
    {
      "key_id": "demo-examples-20261222",
      "environment": "demo",
      "spki": "MCowBQYDK2VwAyEACiT15AwsNOueESGpbdGqyM8P9b94PngmNdgF/h2MtPs=",
      "active_from": "2026-12-22T20:43:01.165Z",
      "retired_at": null
    }
  ]
}
```

## Canonical JSON

The same JSON can be written in many ways. The signature covers one of them, defined in [RFC 8785](https://www.rfc-editor.org/rfc/rfc8785): no spaces, members sorted by their UTF-16 code units, numbers and strings the way JavaScript's `JSON.stringify` writes them.

There are libraries for most languages. In JavaScript it takes a few lines, see `canonicalize` in [`verify.mjs`](../verify.mjs).

## Fields

Fields marked *optional* are left out when they don't apply. All others are always there. Only `supersedes`, `commitment` and most of `evidence` can be `null`.

| Field | Meaning |
| --- | --- |
| `schema` | Always `receipts/v1`. |
| `environment` | `production`, `test` or `demo`. |
| `id` | Ten characters from `0-9 A-Z` without `I`, `L`, `O` and `U`. |
| `version`, `supersedes` | A receipt never changes. A correction is a new receipt with the next `version`, and `supersedes` names the `id` before it. |
| `key_id` | The key that signed. |
| `issuer` | `name`, `domain`, `slug` (the address of the issuer's page) and `verification`: `dns` for a domain proven by a DNS entry, `email` for a confirmed mailbox only, `demo` for an invented company. |
| `metric` | For example `mrr`. The definition says what it means. |
| `currency` | `EUR`, `USD`, `GBP`, `CHF`, `CAD`, `AUD`, `JPY`, or `COUNT` for numbers that aren't money. |
| `period` | `start` and `end` as days, both included, and `time_zone`, always `UTC`. |
| `definition` | What exactly was counted: `name`, `description`, `formula`, `inclusions`, `exclusions`, `scope`, `fx`, `period` and `limitations`, each as `{ "en": "…", "de": "…" }`. Also `id`, `version`, and `custom`, which is `true` if the issuer wrote it. |
| `definition_ref`, `definition_hash` | `id@version` of the definition, and its fingerprint. |
| `tier` | `1`: receipts.pub read the records and computed the figure. `2`: a person entered it. |
| `check_type` | `snapshot`: one moment, can't be computed again later. `rechecked`: a closed period, computed again on a schedule. `self`: entered by a person. |
| `disclosure` | The figure, as far as the issuer shows it. See below. |
| `commitment` | A fingerprint of the exact figure, see [private proofs](#private-proofs). `null` if the figure is shown exactly. |
| `evidence` | Where the figure came from. See below. |
| `signers` | One or two people: `name`, `signed_at`, `domain` and *optional* `statement_ref`, the statement they confirmed. They type their name in themselves. `domain` belongs to the account they signed with. |
| `issued_at` | When the receipt was signed. |

| `disclosure` | Reads as |
| --- | --- |
| `{ "mode": "exact", "value": "12400000" }` | €124,000 |
| `{ "mode": "rounded", "value": "12000000", "step": "1000000" }` | ≈ €120,000 |
| `{ "mode": "threshold", "min": "10000000" }` | At least €100,000 |
| `{ "mode": "range", "min": "10000000", "max": "50000000" }` | €100,000 – €500,000 |

| `evidence` | Meaning |
| --- | --- |
| `connector` | `stripe`, `manual` for a figure that was entered, or `fixture` for invented demo data. |
| `stripe_mode` | *Optional.* `live` or `test`. |
| `access` | *Optional.* How Stripe was reached: `stripe_app` or `restricted_key`. |
| `account`, `business`, `website` | The Stripe account, masked, and what it says about itself. Compare that with the issuer. Each can be `null`. |
| `fetched_at`, `records`, `query_hash` | When the records were read, how many, and a fingerprint of the question. Each can be `null`. |
| `merkle_root` | For snapshots, a root over the line items, otherwise `null`. With it, the issuer can prove the calculation in private later on. |
| `merkle_scheme` | *Optional.* How the root was made, always `sha256-v2`. Older snapshots don't have it. |
| `file_hash` | A fingerprint of a private supporting file, or `null`. |

## How values are written

| Kind | Rule |
| --- | --- |
| Amounts | Whole numbers in the smallest unit, as text: `^(0\|-?[1-9][0-9]{0,26})$`. `"12400000"` in `EUR` is €124,000.00. `JPY` and `COUNT` have no smaller unit. Never read them as floating point numbers. |
| `step` | A power of ten, as text: `^10{0,26}$`. |
| `version`, `records` | Whole numbers up to 2^53 − 1. A `version` starts at 1. Read JSON numbers as doubles (IEEE 754), as RFC 8785 asks. |
| Times | UTC, with a `Z` and at most three digits after the second: `2026-12-22T20:43:01.165Z`. |
| Days | `2026-12-22`, and the day has to exist. |
| Fingerprints | SHA-256 as 64 lowercase hexadecimal characters. This also goes for the `salt`. |
| `signature`, `spki` | Base64 with `+`, `/` and padding, 88 and 60 characters long. |
| `key_id` | 1 to 60 characters from `A-Z a-z 0-9 _ -`. |
| Domains | At most 253 characters. Labels between the dots have 1 to 63 letters `a-z`, digits and hyphens, without a hyphen at the start or end. Upper and lower case are the same. `mail.example.com` is a subdomain of `example.com`, `myexample.com` isn't. |
| `definition.id`, `statement_ref` | `^[a-z0-9-]+$` and `^[a-z][a-z0-9-]*@[1-9][0-9]*$`. |
| All other texts | 1 to 2,000 Unicode code points, without half surrogate pairs. |
| Names of issuers and signers | Also a text, with at least one character that can be seen: not of the Unicode categories C, M or Z, and not `Default_Ignorable_Code_Point`. |

## Rules between fields

A receipt that breaks one of these is refused, even if its signature fits.

- `key_id` starts with `demo-` for demo receipts, with `test-` for test receipts, and with neither in production.
- `production` needs `stripe` in `live` mode or `manual`. `test` needs `stripe` in `test` mode or `manual`. `demo` needs `fixture` or `manual`.
- `stripe_mode` and `access` are there exactly when `connector` is `stripe`.
- `tier` is `2` exactly when `connector` is `manual`, and exactly when `check_type` is `self`.
- `tier` `1` needs `fetched_at`, `query_hash` and `account`, and an issuer whose `verification` isn't `email`.
- `verification` is `demo` only in demo receipts.
- Every signer's `domain` is the issuer's `domain` or a subdomain of it.
- `commitment` is `null` exactly when `mode` is `exact`.
- `merkle_root` is set exactly for a `snapshot`. `merkle_scheme` is only allowed there.
- `supersedes` is `null` exactly when `version` is `1`.
- `period.start` isn't after `period.end`, and `min` is less than `max`.
- `definition_ref` is `definition.id`, an `@`, and `definition.version`.

## Status

| `state` | Meaning |
| --- | --- |
| `valid` | Nothing speaks against it. |
| `changed` | The figure was computed again and is different now, noticed at `since`. `current` shows it for `exact` and `rounded`. For a minimum or a range, `relation` says `below`, `within` or `above`. |
| `revoked` | The issuer has withdrawn it, for the `reason` given. |
| `superseded` | There is a newer version, `next` is its id. |
| `lost` | It can't be computed again, because the source has not been connected `since` then. |

Rules for a status:

- `state` and `checked_at` are always there. `checked_at` isn't before `issued_at`. A snapshot and a figure that someone entered can't be computed again, so theirs stays the same. Always show it next to the state.
- `issuer_unverified` can stand in every status, and is always `true`: the issuer no longer proves that the domain is theirs.
- `since`, `current`, `relation`, `reason` and `next` only stand in the rows that name them, and can be missing there.
- `current` has the same `mode` as `disclosure`, and only comes with `exact` and `rounded`. `relation` only comes with `threshold` and `range`.

## Private proofs

An issuer can publish "At least €100,000" and show the exact figure to one investor. For this, they hand over a small file:

```json
{ "id": "ABCDEFGH12", "value": "12400000", "salt": "64 hexadecimal characters" }
```

It fits if `id` is the id of the receipt, the SHA-256 of `canonical(file)` is the receipt's `commitment`, and `value` agrees with `disclosure`: not below `min`, not above `max`, and the same as the rounded `value` once you round it to `step`. Halves round away from zero. The salt keeps others from guessing the figure.

## What a valid signature doesn't tell you

- **It is not an audit.** The figure covers one Stripe account and follows its definition. Nobody looked at contracts, invoices or other accounts.
- **Self-attested means entered by a person.** The signature shows who said it and when, not whether it is true.
- **A name is only a name.** Whoever signs types it in themselves. With `verification: dns` the domain is proven, with `email` only access to a mailbox there.
- **A Stripe account can belong to someone else.** Compare `business` and `website` with the issuer. This never decides whether a receipt is valid, but we warn when they differ. `sourceFits` in [`verify.mjs`](../verify.mjs) shows how we compare.
- **The figure has a date.** €124,000 in December says nothing about January. Don't turn a month into a year.
- **No receipt doesn't mean that a number is wrong.**

## Try your own checker

[`examples/receipt.json`](../examples/receipt.json) is a demo receipt from the website, and [`examples/demo-keys.json`](../examples/demo-keys.json) holds the key for it. Your checker has to accept the pair, and refuse it as soon as you change a single character in `payload`.

[`test/verify.test.mjs`](../test/verify.test.mjs) lists about 50 contradictions and shows how each one looks.
