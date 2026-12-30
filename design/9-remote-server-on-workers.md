## Cloudflare hosting and GitHub sign-in

2026-12-29, #9

Decided: A TypeScript MCP server on Cloudflare Workers (free plan), added once as a claude.ai connector. Only the GitHub id in `ALLOWED_GITHUB_ID` gets in; the GitHub token is revoked after use. The OAuth library's helpers handle consent and state. Only Claude may register. Sign-in lasts while in use (90 days idle). Sign-in attempts are capped at 100 a day, so strangers cannot use up the storage writes refreshes need. The address stays out of the repo.

Why: Every Claude chat, always on, so public and up with the PC off. A login can be reclaimed after a rename; an id cannot.

Gave up: A local server. The demo's cookie code and Hono. Other clients connecting directly. A custom domain with a firewall rule: anyone who finds the address can still stop the server for a day with about 100,000 requests.
