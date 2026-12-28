# Security

This tool has one job: it must never accept a receipt that receipts.pub didn't sign, and never make one look better than it is. If you find a way around that, please tell us before you tell others.

**Write to [security@receipts.pub](mailto:security@receipts.pub)**, in English or German. A receipt that is accepted by mistake, together with the command you used, is all we need. Please leave out passwords, keys and customer data.

The same address is right for problems with the website, [receipts.pub](https://receipts.pub). Its contact details are also in [`security.txt`](https://receipts.pub/.well-known/security.txt).

## What counts

- A changed or invented receipt passes.
- A demo, test or self-attested receipt is described as verified.
- A receipt from another website passes for one from receipts.pub.
- Text inside a receipt takes over the terminal or a GitHub workflow.

## What is meant to be like this

- A valid signature doesn't make a figure true. It shows who signed what and when, see [what a valid signature doesn't tell you](docs/format.md#what-a-valid-signature-doesnt-tell-you).
- The status isn't signed. That is why it only counts when it has just come from the website.

## Versions

Only the newest version gets fixes. `v1` always points to it.
