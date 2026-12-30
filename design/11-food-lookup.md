## Food lookup from USDA and Open Food Facts

2026-12-30, #11

Decided: Name search uses USDA FoodData Central. A barcode tries USDA, then Open Food Facts, also when USDA is down. Open Food Facts gets the generic app name `food-lookup/1.0`. Cloudflare's `CF-Worker` header, which likely names the account's workers.dev subdomain, goes with every lookup; a Worker cannot remove the header, and the owner accepted the risk.

Why: USDA data is public domain, and its plain foods are lab-measured; Open Food Facts covers barcodes USDA lacks but is crowd-entered. No cache: nothing about a lookup is stored, and no KV writes against the free plan's 1,000 a day. The services can see the subdomain but not the server's name, so not the full address.

Gave up: Open Food Facts name search (no full-text search in its v2 API). A cache. The repo link in the app name. USDA only.
