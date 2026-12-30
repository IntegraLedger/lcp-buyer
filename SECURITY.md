# Security policy

## Reporting a vulnerability

Report a vulnerability privately, through GitHub's
[private vulnerability reporting](https://github.com/IntegraLedger/lcp-buyer/security/advisories/new) on this
repository. Do not open a public issue or pull request for it.

Include the package and its version, the smallest seller's answer or input that shows the problem, what the package did,
and what that allows.

The maintainers acknowledge the report in the advisory, work on a fix with you there, and publish the advisory with the
fixed release. Credit is given to the reporter unless you ask otherwise.

## Supported versions

Security fixes are released for the latest published version.

## What counts

- a payment signed for an agreement other than the one accepted, or that does not carry its H;
- a payment signed when nothing was accepted, or signed again by `continue`;
- a second payment signed for the same H on a ledger that takes one, or for longer than was shown;
- a payment that can still be taken and is forgotten, or is not told;
- an answer that says money did not move when the package could not know that;
- an agreement given back as the one offered when its SHA-256 is not H;
- a seller's answer that makes the package use unbounded memory or time, or send the request's login headers to another
  host.

## What does not

By design, the package does not judge the terms of an agreement, does not read a ledger, and reports what the seller
says of a sale. A report that relies on one of these is not a vulnerability in this repository.

**Known, and left as it is:** two processes buy the same thing under one agreement and share no store. One of them pays.
The other's agreement had no answer, and the seller then tells it that the sale has `ended`, though it was paid. It is
told `not-moved`, for all that it sent was an agreement. A seller that answers `settled`, as [SELLERS.md](./SELLERS.md)
asks, is told as `moved`. Give both processes one store.

## Bugs that are not vulnerabilities

Open a [public issue](https://github.com/IntegraLedger/lcp-buyer/issues).
