## Food log in a Durable Object

2026-12-31, #15

Decided: The log is a SQLite Durable Object named by the signed-in GitHub id. Each line saves its numbers when logged; a lookup line also saves its per-100 numbers, so a portion change rescales in code. A day runs from 4 am to 4 am Pacific. Restore puts back the whole object, so goals get a separate object.

Why: No new wrangler login scope, and the sign-in cap runs on a Durable Object. Recovery reaches 30 days back from code, so Claude can undo on request. Saved numbers mean a total never moves by itself. The owner is a night owl.

Gave up: D1, which stores 7 days on the free plan and restores only from the command line. A log inside one chat, which starts blank in the next. Looking foods up again at each read.
