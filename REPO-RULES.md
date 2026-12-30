# REPO-RULES.md

The nutrition server's own rules. `CLAUDE.md` imports `AGENTS.md` first, then this file. A governance sync never overwrites it.

## What this repo is

A remote MCP server, in TypeScript on Cloudflare Workers, that Claude reaches from every chat through one claude.ai connector. It will look up foods, keep a log of what the owner eats, and grade each day against the owner's goals. Why it runs on Cloudflare: `design/9-remote-server-on-workers.md`.

## Access

Only the GitHub account whose numeric id is `ALLOWED_GITHUB_ID` in `wrangler.jsonc` gets in, and only Claude's return addresses may register. The checks live in `src/github-handler.ts` and `src/registration.ts` and are critical paths (`repo-profile.json`). Never allow by GitHub login; the design record says why.

## Private data

The food log and the goals are the owner's health data. A food search sends only the food's name to the outside food service. No log line, goal or total is ever sent to one. Where the log is stored is decided in the issue that adds it, since the server no longer runs on the owner's PC.

Secrets live in Cloudflare (`npx wrangler secret put`), never in a file in this repo. The server's address (`MCP_RESOURCE`) is one of them: never write it into a file, issue, PR or commit here. `.dev.vars` is ignored by git for local secrets.

## Checks

`npm test` runs `tsc --noEmit`, then the Vitest suite inside the Workers runtime (`@cloudflare/vitest-plugin`). Both run in the `build` CI job with the shared checks.
