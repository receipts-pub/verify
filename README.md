<a href="https://receipts.pub/r/7KM4X9P2A8">
  <picture>
    <source media="(max-width: 600px)" srcset="docs/banner-phone.jpg">
    <img src="docs/banner.jpg" width="100%" alt="Check it yourself. One command, no dependencies, no account. Next to it a paper receipt with five checks: format, key, definition, signature and status. It is a demo receipt, not a real business figure.">
  </picture>
</a>

# Check a receipt yourself

[receipts.pub](https://receipts.pub) turns a revenue figure into a signed link that you can put in a post, a pitch deck or an investor update. This tool checks such a link **on your own computer**. Our website only supplies the receipt, the public key and today's status. The math happens on your side.

```sh
npx github:receipts-pub/verify https://receipts.pub/r/7KM4X9P2A8 --allow-demo
```

```
  €124,000  Monthly recurring revenue on 22 December 2026
  by Lindenblick Software, lindenblick.example (domain not verified)
  signed by Jonas Hartmann on 22 December 2026

  ✓ format      receipts/v1
  ✓ key         demo-examples-20261222
  ✓ definition  mrr@4
  ✓ signature   Ed25519
  ✓ status      valid, as of 22 December 2026, 20:43 UTC

  DEMO. Simulated data, signed with a demo key. Not a real business figure.
  Not an audit. Definition and limits: https://receipts.pub/r/7KM4X9P2A8
```

The company in this example is invented, so you need `--allow-demo` to try it. Without that, only real receipts pass.

You need [Node.js](https://nodejs.org) 22.13 or newer and Git. Nothing else gets installed. No Node.js? [Check it in your browser](https://receipts.pub/verify).

## What it checks

- **format**: Does it know every field, and do the fields fit together? If not, it refuses the receipt instead of guessing.
- **key**: Is the key published on receipts.pub, and was it in use on that day? If not, nobody can say who signed.
- **definition**: Is this the exact text that says what was counted? If not, it belongs to another figure.
- **signature**: Is every character the way it was signed? If not, this isn't what the issuer signed.
- **status**: Does the website still call it valid today? If not, it was revoked or replaced, or the source shows a different figure now.

The check itself is in one file, [`verify.mjs`](verify.mjs). It has no dependencies and about 460 lines, so you can read it in one sitting. The [format](docs/format.md) is documented as well, in case you would rather write your own check.

## What it can't tell you

**A receipt is not an audit.** The signature shows that nobody changed the figure since it was signed. It doesn't show that the books behind it are complete.

- *Verified at source* means that receipts.pub read the records from Stripe and computed the figure itself. It covers that one Stripe account.
- *Self-attested* means that a named person entered the figure. Nobody compared it with source records.

The last lines of the output always say which one it is.

**You still rely on us for two things:** the public key and today's status. Save the key, and you can compare it with the one we publish later.

## Keep a receipt for later

Save the receipt, the keys and this tool. Then you can still check the signature in ten years, even if our website is gone.

```sh
git clone https://github.com/receipts-pub/verify
curl -O https://receipts.pub/r/7KM4X9P2A8.json
curl -O https://receipts.pub/.well-known/receipts/demo-keys.json   # for real receipts: keys.json
node verify/cli.mjs 7KM4X9P2A8.json --keys demo-keys.json --offline --allow-demo
```

Without the network nobody can tell the current status, so the exit code is `3` then.

## Watch the badge in your README

Do you show your revenue in a README or on your website? This job checks the receipt every Monday and tells you when it no longer holds.

```yaml
# .github/workflows/receipt.yml
name: Receipt
on:
  schedule: [{ cron: '0 6 * * 1' }]
  workflow_dispatch:
permissions: {}
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: receipts-pub/verify@v1
        id: receipt
        with:
          receipt: https://receipts.pub/r/YOUR-RECEIPT
```

Later steps can read `figure`, `trust`, `state` and `current`, for example as `steps.receipt.outputs.figure`. They are also set when the receipt was revoked or replaced. They stay empty when its signature doesn't hold.

## Use it in scripts and with AI assistants

`--json` prints the same answer for programs, including the definition, its limits and the signers.

| Exit code | Meaning |
| --- | --- |
| `0` | The signature holds, and the receipt is valid today. |
| `1` | The check failed. |
| `2` | It is a demo or test receipt, and `--allow-demo` is missing. |
| `3` | The signature holds, but the receipt is no longer valid or its status is unknown. |

In JavaScript:

```js
import { checkReceipt } from './verify.mjs'

const receipt = await checkReceipt('https://receipts.pub/r/7KM4X9P2A8', { allowDemo: true })
receipt.figure // '€124,000'
receipt.trust // 'demo', 'test', 'self-attested' or 'verified'
receipt.current // true: signed, unchanged and valid today
```

It throws a `ReceiptError` when a check fails. A receipt that was revoked or replaced does **not** throw, because its signature is still good. So look at `current` before you show the figure.

`receipts-verify --help` lists all options, for example `--proof` for the exact figure behind "At least €100,000".

## Found a mistake?

A wrong receipt that this tool accepts is a security problem. Please write to [security@receipts.pub](mailto:security@receipts.pub), see [SECURITY.md](SECURITY.md). For everything else, open an [issue](https://github.com/receipts-pub/verify/issues).

## License

[MIT](LICENSE). The name receipts.pub and the logo are not part of it.

---

**Auf Deutsch:** Mit diesem Werkzeug prüfst du einen Beleg von receipts.pub auf deinem eigenen Rechner. Unsere Website liefert nur den Beleg, den öffentlichen Schlüssel und den aktuellen Status. Im Browser geht es auch: [Beleg prüfen](https://receipts.pub/de/verify).

**Your own number?** [Issue a receipt for it](https://receipts.pub). Free.
