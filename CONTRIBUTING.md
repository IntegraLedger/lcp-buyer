# Contributing to lcp-buyer

Thank you for helping. Bug reports, fixes and clearer documentation are all welcome.

## Before you start

- **A bug:** open an issue with the seller's answer that shows it, what you expected, and what the package returned.
  Remove your own headers and signatures first.
- **A vulnerability:** do not open an issue. Report it privately; see [SECURITY.md](./SECURITY.md).
- **A new outcome, or a change to one:** open an issue first. The table in
  [`shared/outcomes.json`](./shared/outcomes.json) is one that sellers can follow too, so it changes before any code
  does.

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
`shared/`, never in `src/shared.ts`.

One more check runs in CI, and here if you have the four programs: all of those that need no disk, in Chrome, in
Firefox, in WebKit and in workerd, the runtime of Cloudflare Workers.

```sh
CHROME=… FIREFOX=… WEBKIT=… WORKERD=… node runtimes.mjs
```

Every dependency is pinned to an exact version, but `viem` and the ledgers' own libraries, which the developer brings.
The workspace, `typescript/`, installs no package version younger than a day (`minimumReleaseAge: 1440`), with
`trustPolicy: no-downgrade` and `strictDepBuilds: true`. `minimumReleaseAgeExclude` names two exact versions, those of
`@integraledger/lcp-core` and `@integraledger/lcp` that this package depends on, so that a release of either can be
taken the day it is published.

## Adding a ledger

[`src/ledger.ts`](./typescript/src/ledger.ts) is all that the package asks of one. A ledger is a file beside it, with an
entry of its own in `package.json`, so that nobody loads what they do not use. Its library is an optional peer. Give it
a row in [`checks/ledgers.mjs`](./typescript/checks/ledgers.mjs), and every check in `ledger.test.mjs` runs on it, with
its real acts and signatures. What is its own has a file of checks of its own, and a section in the README whose sample
runs. Before it is released it has sold on its public test network.

## The rules the code follows

- **It follows one table of words, which sellers can follow too.** Every state of a sale has one row in it.
- **One record, one voice.** Everything that was signed, and what the seller said of it, stands in the purchase's
  record. `standing` alone says from it what happened, what is known of the money, and what can be done.
- **It enables and does not enforce.** It does each step correctly and reports what is known. What to do about it is the
  developer's, so every default can be changed and every step can be used on its own.
- **It never says that money did not move when it cannot know,** and never takes back that it did.
- **It never signs twice for one acceptance.** A lost answer is followed by the same payment again. On a ledger that
  takes a second payment for one H, it signs one act for that H, and never another.
- **Nothing signed is forgotten while it can still be taken.** What is forgotten is paid again.
- **It pays no price that it has not shown,** and signs nothing for longer than it has shown.
- **It never sees a card number.** The developer's own payment client makes a card's payment.
- **The flow knows no rail, and no protocol but for a card's payment.** What knows one is behind `PaymentProtocol`, and
  what a card's payment has of MPP is in `card.ts`. Where H goes comes from `@integraledger/lcp` and
  `@integraledger/lcp-core`.

## Commits and the Developer Certificate of Origin

Every commit is signed off under the [Developer Certificate of Origin 1.1](https://developercertificate.org): use
`git commit -s`. On every pull request and every push to `main`, CI reads every commit in the history of the commit that
it checks, and fails if one has no `Signed-off-by:` trailer, or if its message contains one of the strings the
commit-message step in `.github/workflows/ci.yml` lists. Name a human co-author in the pull request's description.

A pull request is merged by a rebase, which keeps each commit's message as it was checked. A squash or a merge commit
has a message that GitHub writes, without a sign-off, and CI would fail on `main` from then on.

## Releases

A release is the annotated tag `v<version>` on the commit on `main` that sets the version in `typescript/package.json`
and adds its entry to `typescript/CHANGELOG.md`. A maintainer dispatches the `release` workflow from the tag. Its first
job fails unless the run's ref is the annotated tag of that version and the tag's commit is on `main`. CI then runs
every check on that commit, packs the tarball, and runs the checks again on what it packed, on the oldest Node.js that
the package allows. That tarball and no other is staged on npm by trusted publishing, and a maintainer approves it.

## Code of conduct

This project follows the [Contributor Covenant](./CODE_OF_CONDUCT.md).

## License

By contributing, you agree that your contributions are licensed under the [Apache License 2.0](./LICENSE).
