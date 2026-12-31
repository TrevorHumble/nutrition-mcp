## Name search also asks Open Food Facts

2026-12-31, #13

Decided: A name search asks USDA and Open Food Facts at once: USDA's top 5 and Open Food Facts' 5 most-scanned with at least 5 scans, in turn, USDA first. Both get lowercased words without search syntax. This reverses design/11's "Name search uses USDA FoodData Central" and "Gave up: Open Food Facts name search".

Why: USDA has no plain Oreo for "oreo"; Open Food Facts' scan count puts the cookie first. Asking both at once waits only for the slower service. Five found foods three missed; taking turns puts Open Food Facts' top product at row 2. The scan floor stops look-alikes. Live, uppercase AND, OR or NOT, or a lone bracket, quote or hyphen, failed both searches.

Gave up: asking Open Food Facts only when USDA finds nothing. Filtering by country (not possible). Merging a product both list.
