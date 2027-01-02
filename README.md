# nutrition-mcp

A private MCP server that Claude can use from every chat: Claude on the web and phone, Claude Code, and Claude Code cloud sessions. It runs on Cloudflare's free plan, so it answers when your computer is off. Only your GitHub account can sign in.

It looks up a food's nutrition by name or barcode, from USDA FoodData Central and Open Food Facts, and saves a food log you can read from any chat. The daily grade comes next.

## Setup

You need a Cloudflare account (the free plan is enough), a GitHub account, and Node 22.19 or newer.

1. Install the tools:

   ```
   npm install
   ```

2. Sign Wrangler in to Cloudflare. A browser page opens; click Allow.

   ```
   npx wrangler login --scopes account:read user:read workers:write workers_scripts:write workers_kv:write
   ```

3. Make the storage for sign-in tokens, then put the `id` it prints into `wrangler.jsonc` under `kv_namespaces`, in place of the id there, which belongs to this repo's owner. If Wrangler offers to add it for you, accept the defaults.

   ```
   npx wrangler kv namespace create OAUTH_KV
   ```

4. Find your workers.dev subdomain in the Cloudflare dashboard, under Workers & Pages (if none shows, pick one there). The server's address is `https://nutrition-mcp.<subdomain>.workers.dev`. Keep it to yourself: it goes into Cloudflare as a secret in step 8, never into this repo.

5. In `wrangler.jsonc`, set `ALLOWED_GITHUB_ID` to your numeric GitHub id. The value in the file belongs to this repo's owner. To find yours: `gh api user --jq .id`, or open `https://api.github.com/users/<your-username>` and read `id`.

6. Make a GitHub sign-in app at https://github.com/settings/applications/new:
   - Application name: `nutrition-mcp`
   - Homepage URL: the address from step 4
   - Authorization callback URL: the address from step 4 with `/callback` on the end

   Then make a client secret on the app's page.

7. Get a free USDA FoodData Central key at https://fdc.nal.usda.gov/api-key-signup and copy the key it gives you.

8. Give Cloudflare the five secrets. Each command asks you to paste the value. The first one asks whether to create the Worker; answer yes.

   ```
   npx wrangler secret put MCP_RESOURCE
   npx wrangler secret put GITHUB_CLIENT_ID
   npx wrangler secret put GITHUB_CLIENT_SECRET
   npx wrangler secret put COOKIE_ENCRYPTION_KEY
   npx wrangler secret put USDA_API_KEY
   ```

   For `MCP_RESOURCE`, paste the address from step 4 with `/mcp` on the end. For `COOKIE_ENCRYPTION_KEY`, paste random text of 32 characters or more, such as the output of `node -e "console.log(crypto.randomBytes(32).toString('hex'))"`.

9. Deploy:

   ```
   npm run deploy
   ```

10. In claude.ai, open Customize, then Connectors, then Add custom connector. Paste the address from step 4 with `/mcp` on the end. The server shows an Allow page, then sends you to GitHub to sign in.

You add the connector once. Claude on the web and phone, Claude Code signed in to the same account, and Claude Code cloud sessions all pick it up. In Claude Code, `/mcp` lists it as a claude.ai server.

## Connection check

Ask Claude: "Is the nutrition server running?" It answers with the server's name and version.

## Food lookup

Ask Claude about a food by name ("How many calories are in an Oreo?") or by barcode. Each answer gives calories, protein, carbs, fat, fiber, sugar and sodium per 100 g (per 100 ml for a drink), with n/a where the record has none, plus per serving when the label gives the serving in that unit. A name search asks USDA and Open Food Facts together: up to five USDA foods and up to five of the packaged products people scan most on Open Food Facts, each scanned at least 5 times, in turn with USDA first. The tool tells Claude to use USDA's numbers when both have the same food. If one service is down, the other's results still come back. A barcode tries USDA, then Open Food Facts. What each lookup sends: `REPO-RULES.md`, Private data.

## Food log

Tell Claude what you ate ("I had two Oreos") and it saves a line to your log, with the numbers worked out from the food's lookup. A food neither service has, such as a homemade burrito, is saved with the numbers you give. Ask "what did I eat today?" for the day's lines and totals, from any chat. A day runs from 4 am to 4 am Pacific time, so a 1 am snack counts toward the day before (`OWNER_TIME_ZONE` and `DAY_STARTS_AT_HOUR` in `wrangler.jsonc`).

To fix a line, say so: "that was one Oreo, not two", "that burrito was yesterday" or "remove the Oreos". To undo more, ask Claude to put the log back the way it was at a time in the last 30 days; the reply gives a code that reverses the undo. The log lives in a Durable Object in your Cloudflare account, named by your GitHub id. Why: `design/15-food-log.md`.

## Access

Only the GitHub account in `ALLOWED_GITHUB_ID` gets in. Anyone else who signs in sees "This server is private." Only Claude can register to connect: a sign-in app that would send tokens anywhere but claude.ai or claude.com is refused. Sign-in attempts are capped at 100 a day, so strangers can't use up the free plan's storage. The address itself is kept out of this repo. If the cap is reached, a new sign-in waits until the next day; a connection you already have goes on working. Why the check uses the id: `design/9-remote-server-on-workers.md`.

## Development

```
npm install
npm test
npm run lint
```

`npm test` type-checks the code, then runs the tests inside the Workers runtime.
