# lcp-buyer

For developers of buyer agents: buy from sellers that use the [Legal Context
Protocol](https://github.com/legal-context-protocol/legal-context-protocol/blob/main/spec/legal-context-protocol-v1.md) (LCP).

A seller that uses LCP asks the buyer to accept an agreement before it sells, and the payment carries the acceptance:
the buyer signs over H, the hash of that exact agreement. A buyer's agent that does not know this is refused. This
repository holds the package that makes the purchase go through, on a public ledger or by card, and the rules to give to
the AI that runs the agent.

| Language | Package | Folder |
|---|---|---|
| TypeScript | `@integraledger/lcp-buyer` | [`typescript/`](./typescript) |

**Start with the [TypeScript README](./typescript/README.md).** Sellers: [what the package reads and
sends](./SELLERS.md).

[`shared/`](./shared) holds what every language's package is made from: the table of outcomes, with the words an AI is
given for each, and the rules.

Where H goes in a payment, and how it is read back, comes from [lcp-core](https://github.com/IntegraLedger/lcp-core) and
[lcp](https://github.com/IntegraLedger/lcp).

## License

[Apache-2.0](./LICENSE)
