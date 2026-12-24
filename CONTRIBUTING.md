# Contributing to lcp-buyer

Thank you for helping. Bug reports, fixes and clearer documentation are all welcome.

## Before you start

- **A bug:** open an issue with the seller's answer that shows it, what you expected, and what the package returned.
  Remove your own headers and signatures first.
- **A vulnerability:** do not open an issue. Report it privately; see [SECURITY.md](./SECURITY.md).
- **A new outcome, or a change to one:** open an issue first. The table in
  [`shared/outcomes.json`](./shared/outcomes.json) is one that sellers can follow too, so it changes before any code does.

## Setting up

You need the Node.js in `.node-version` and pnpm `12.11.2`.

```sh
git clone https://github.com/IntegraLedger/lcp-buyer.git
cd lcp-buyer/typescript
pnpm install --frozen-lockfile
pnpm run check
```

`pnpm run build` writes `src/shared.ts` from [`shared/`](./shared) and then compiles. `pnpm run check` does that, and
then runs [`checks/`](./typescript/checks) on your own machine: every record that a purchase can come to; every
outcome, against a stand-in seller that is honest, and one that lies or breaks; and the README's own samples, as they
are printed. A new outcome, or a mend, comes with a check that fails without it. Change the table or the rules in
`shared/`, never in `src/shared.ts`. Every dependency is pinned to an exact version, but `viem`, which the developer
brings.

## The rules the code follows

- **It follows one table of words, which sellers can follow too.** Every state of a sale has one row in it.
- **One record, one voice.** Everything that was signed, and what the seller said of it, stands in the purchase's record.
  `standing` alone says from it what happened, what is known of the money, and what can be done.
- **It enables and does not enforce.** It does each step correctly and reports what is known. What to do about it is the
  developer's, so every default can be changed and every step can be used on its own.
- **It never says that money did not move when it cannot know,** and never takes back that it did.
- **It never signs twice for one acceptance.** A lost answer is followed by the same payment again.
- **It pays no price that it has not shown,** and signs nothing for longer than it has shown.
- **It never sees a card number.** The developer's own payment client makes a card's payment.
- **The flow knows no protocol and no rail.** What knows one is behind `PaymentProtocol`, and where H goes comes from
  `@integraledger/lcp` and `@integraledger/lcp-core`.

## Commits and the Developer Certificate of Origin

Every commit is signed off under the [Developer Certificate of Origin 1.1](https://developercertificate.org): use `git
commit -s`. On every push to `main`, CI reads every commit in `main`'s history and fails if one has no `Signed-off-by:`
trailer, or if its message contains one of the strings the commit-message step in `.github/workflows/ci.yml` lists. Name
a human co-author in the pull request's description.

## Releases

A release is the annotated tag `v<version>` on the commit on `main` that sets the version in `typescript/package.json`
and adds its entry to `typescript/CHANGELOG.md`. A maintainer dispatches the `publish` workflow from the tag. CI runs on
that commit, the package is packed and staged on npm by trusted publishing, and a maintainer approves it.

## Code of conduct

This project follows the [Contributor Covenant](./CODE_OF_CONDUCT.md).

## License

By contributing, you agree that your contributions are licensed under the [Apache License 2.0](./LICENSE).
