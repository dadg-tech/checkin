# BMW Passenger Car Reference · December 12, 2026

This snapshot covers BMW generations with at least one production or sales year in 2006–2026 (production start may precede 2006). Years apply to the chassis overall, accounting for regional, production-start, and sales-start differences; boundaries are approximate, and an open upper bound means no end year is recorded in this snapshot.

The full dataset contains 130 chassis codes, 1,327 combinations of chassis, model name, and powertrain code, and 46 engine, hybrid, and EV designations. 987 combinations include drivetrain, and 684 include example gearboxes. 23 entries cover transmissions and 41 cover known issues; 1,128 combinations match at least one candidate known-issue card before year filtering. These counts do not reflect failure rates or global fleet coverage.

The public export includes only supplemental VIN keys and independently sourced reference rows. The counts above describe the full dataset. See [third-party notices](../../THIRD_PARTY_NOTICES.md).

## Sources and scope

| Files | Data |
|---|---|
| `generations.json` | Chassis code, series, body style, and approximate years (BMW Group Classic, BMW PressClub, code archives, industry references). |
| `engines.json` | Family/powertrain code, fuel, layout, and displacement variants (BMW and secondary references; hybrids may list only the ICE). |
| `classic.json`, `modern.json`, `supplement.json` | Example trims from catalogs, specs, price lists, and reviews. `market` refers to the example (`ECE` = market group). |
| `long-wheelbase.json` | Chinese and other regional variants; G28 specs reference [BMW China August 2022](https://www.bmw.com.cn/content/dam/bmw/marketCN/common/all-models/3-series/sedan/2022/20220825/G28_20220826.pdf.asset.1661482824084.pdf). |
| `transmissions.json` | Gearbox/drivetrain notes on concrete examples; verify the final gearbox/differential code against the actual car. |
| `issues.json` | BMW service documents and US/China regulatory notices (recalls, warranties, and TSBs differ in applicability). |
| `practice.json`, `b-series.json` | Workshop/supplier publications and owner reports; not for estimating failure probability or prescribing replacements. |

`url` links to the primary source and `gearboxUrl` to an additional spec source. In the full dataset, from the [existing VIN catalog](../../scripts/bmw-catalog.md), only matching chassis rows with a known engine code are imported; note the [BimmerArchive Open Data quality and licensing notice](https://github.com/alisacorporation/bimmerarchive-open-data/blob/58b012a2a5531f9572b86bcc4b4f86b197da3323/DATA.md). Explicit JSON rows take precedence on key collision. Two rows for one model may describe ICE and hybrid variants under different codes; markets and years are not exhaustive.

## Matching logic

Logic lives in [bmw-guide.ts](../../web/src/lib/bmw-guide.ts) and is lazy-loaded by the web app. VIN lookup runs locally against the existing catalog and never enters source URLs or SQLite; garage data stays in its own database. There are no dedicated HTTP endpoints for this reference; the MCP `search_bmw` tool reads the embedded projection regenerated from `variants` by [scripts/bmw-mcp-catalog.ts](../../scripts/bmw-mcp-catalog.ts).

Within `chassis`, `engines`, and `models`, any single match suffices; all specified groups must match together. Empty chassis or engine arrays impose no restriction. `excludeEngines` and `excludeModels` exclude specific variants. `since` and `until` year bounds are inclusive. Results are reading candidates — exact build dates, revisions, market, part supplier, and VIN limits remain in `scope`. US notices do not confirm a recall in Russia or China.

## Building the standalone SQLite database

From the repository root with Node.js 24, run the commands below. Running without an argument validates the data in memory; pass a new output path to export (requires SQLite with FTS5).

```sh
node scripts/bmw-knowledge.ts
node scripts/bmw-knowledge.ts BMW-2006-2026.sqlite
node scripts/bmw-mcp-catalog.ts
node scripts/bmw-mcp-catalog.ts --check
cd web && npm run typecheck && npm test && npm run build
```

The `catalog` view joins trims with `generations` and `engines`. `candidates` pre-applies chassis, engine, model, and drivetrain constraints (filter by year separately). `articles` stores JSON constraints and source URLs. Use `search` for full-text lookup:

```sql
SELECT model, engine, drive, gearbox, market, specification
FROM catalog WHERE chassis = 'G28' AND model = '320Li';

SELECT kind, title, scope, workshop_question, url
FROM candidates
WHERE chassis = 'G28' AND model = '320Li' AND engine = 'B48'
  AND 2022 BETWEEN coalesce(since, 0) AND coalesce(until, 9999);

SELECT title FROM search WHERE search MATCH 'антифриз*';
```

When updating, verify applicability against the primary source, keep the URL and stable article `id`, fill only known fields, run tests, and update the snapshot date, counts, and export. The repo stores source data and the builder script without a binary artifact.
