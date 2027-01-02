# REPO-RULES.md

The nutrition server's own rules. `CLAUDE.md` imports `AGENTS.md` first, then this file. A governance sync never overwrites it.

## What this repo is

A remote MCP server, in TypeScript on Cloudflare Workers, that Claude reaches from every chat through one claude.ai connector. It looks up foods by name or barcode and stores a log of what the owner eats. A grade for each day against the owner's goals comes next. Why it runs on Cloudflare: `design/9-remote-server-on-workers.md`.

## Access

Only the GitHub account whose numeric id is `ALLOWED_GITHUB_ID` in `wrangler.jsonc` gets in, and only Claude's return addresses may register. The checks live in `src/github-handler.ts` and `src/registration.ts` and are critical paths (`repo-profile.json`). Never allow by GitHub login; the design record says why.

## Private data

The food log and the goals are the owner's health data. The two outside food services are USDA FoodData Central (name search and barcode, with the USDA key) and Open Food Facts (name search and barcode, no key). A lookup sends only the words or barcode, plus the key (as a header) to USDA or the app name `food-lookup/1.0` to Open Food Facts. No log line, goal or total is ever sent to one. Cloudflare adds a `CF-Worker` header, which likely names the account's workers.dev subdomain, to every outgoing request; the owner accepted the header (`design/11-food-lookup.md`). The log lives in a SQLite Durable Object in the owner's Cloudflare account, named by the signed-in GitHub id, and can be put back to any moment in the last 30 days. Lint bars `src/log/` from `fetch`, sockets, dynamic imports and the lookup clients (`eslint.config.js`).

Secrets live in Cloudflare (`npx wrangler secret put`), never in a file in this repo. The server's address (`MCP_RESOURCE`) is one of them: never write it into a file, issue, PR or commit here. `.dev.vars` is ignored by git for local secrets.

## Checks

`npm test` runs `tsc --noEmit`, then the Vitest suite inside the Workers runtime (`@cloudflare/vitest-plugin`). Both run in the `build` CI job with the shared checks.
