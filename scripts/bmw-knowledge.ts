// Rebuild a standalone, read-only reference from the same data as the web UI.
// No garage database, customer records or external requests are involved.
import archive from "../web/src/lib/bmw-archive.ts";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";
import { engines, generations, issues, transmissions, variants, variantId, applies } from "../web/src/lib/bmw-guide.ts";

interface KnowledgeArticle {
  id: string;
  title: string;
  system?: string;
  symptoms?: string;
  description: string;
  check: string;
  scope: string;
  since?: number;
  until?: number;
  source?: string;
  url: string;
  chassis: string[];
  engines: string[];
  models?: string[];
  drive?: string;
  excludeEngines?: string[];
  excludeModels?: string[];
}

const output = process.argv[2] && resolve(process.argv[2]);
const db = new DatabaseSync(":memory:");
db.exec(`
  PRAGMA foreign_keys=ON;
  PRAGMA user_version=1;
  CREATE TABLE metadata(key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  INSERT INTO metadata VALUES
    ('snapshot', '2026-12-12'),
    ('period','2006–2026. По пересечению периода кузова с интервалом. Не все версии и рынки.'),
    ('scope','Связи с материалами — кандидаты. Проверьте рынок, модель, даты, ревизию и VIN по источнику.'),
    ('coverage','Годы относятся к кузову. Пустое поле означает отсутствие данных. Примеры коробок могут зависеть от рынка и года.'),
    ('archive','${archive.length ? "BimmerArchive Open Data 58b012a. См. DATA.md в исходном репозитории о происхождении и ограничениях базы." : "Excluded"}');
  CREATE TABLE generations (
    code TEXT PRIMARY KEY, series TEXT NOT NULL, body TEXT NOT NULL,
    first_year INTEGER NOT NULL CHECK(first_year<=2026),
    last_year INTEGER CHECK(last_year>=first_year AND last_year>=2006), url TEXT NOT NULL
  ) STRICT;
  CREATE TABLE engines (
    code TEXT PRIMARY KEY, fuel TEXT NOT NULL, layout TEXT NOT NULL, volume TEXT,
    description TEXT NOT NULL, url TEXT NOT NULL
  ) STRICT;
  CREATE TABLE variants (
    id TEXT PRIMARY KEY, chassis TEXT NOT NULL REFERENCES generations(code),
    model TEXT NOT NULL, engine TEXT NOT NULL REFERENCES engines(code), market TEXT,
    drive TEXT, gearbox TEXT, volume TEXT, specification TEXT, url TEXT NOT NULL, gearbox_url TEXT,
    UNIQUE (chassis,model,engine)
  ) STRICT;
  CREATE INDEX by_engine ON variants(engine,chassis);
  CREATE TABLE articles (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('issue','transmission')),
    title TEXT NOT NULL, system TEXT NOT NULL, symptoms TEXT, description TEXT NOT NULL,
    workshop_question TEXT NOT NULL, scope TEXT NOT NULL, since INTEGER, until INTEGER,
    source TEXT NOT NULL, url TEXT NOT NULL, criteria TEXT NOT NULL CHECK(json_valid(criteria))
  ) STRICT;
  CREATE TABLE variant_articles (
    variant_id TEXT REFERENCES variants(id), article_id TEXT REFERENCES articles(id),
    PRIMARY KEY(variant_id,article_id)
  ) WITHOUT ROWID, STRICT;
  CREATE INDEX by_article ON variant_articles(article_id);
  CREATE VIRTUAL TABLE search USING fts5(id UNINDEXED,title,system,symptoms,description,scope,workshop_question);
  CREATE VIEW catalog AS SELECT v.*, g.series,g.body,g.first_year,g.last_year,e.layout,e.fuel,
    e.volume AS family_volume FROM variants v JOIN generations g ON v.chassis=g.code JOIN engines e ON v.engine=e.code;
  CREATE VIEW candidates AS SELECT v.chassis,v.model,v.engine,a.* FROM variant_articles va
    JOIN variants v ON v.id=va.variant_id JOIN articles a ON a.id=va.article_id;
`);

function insert(table: string, size: number) {
  const statement = db.prepare("INSERT INTO " + table + " VALUES (" + Array(size).fill("?").join(",") + ")");
  return (...fields: (string | number | null | undefined)[]) =>
    statement.run(...fields.map((x) => (x === "" || x === undefined ? null : x)));
}
const generation = insert("generations", 6);
const engine = insert("engines", 6);
const variant = insert("variants", 11);
const article = insert("articles", 13);
const link = insert("variant_articles", 2);

db.exec("BEGIN");
for (const g of generations) generation(g.code, g.series, g.body, g.from, g.to, g.url);
for (const e of engines) engine(e.code, e.fuel, e.layout, e.volume === "—" ? null : e.volume, e.description, e.url);
for (const v of variants) variant(variantId(v), v.chassis, v.model, v.engine, v.market,
  v.drive, v.gearbox, v.volume, v.specification, v.url, v.gearboxUrl);
const articles: KnowledgeArticle[] = [...issues, ...transmissions];
for (const a of articles) {
  const rows = variants.filter((v) => applies(a, v));
  if (!archive.length && !rows.length) continue;
  const { chassis, engines, models, drive, excludeEngines, excludeModels } = a;
  article(a.id, a.symptoms ? "issue" : "transmission", a.title, a.system ?? "Трансмиссия", a.symptoms,
    a.description, a.check, a.scope, a.since, a.until, a.source ?? new URL(a.url).hostname, a.url,
    JSON.stringify({ chassis, engines, models, drive, excludeEngines, excludeModels }));
  assert.ok(rows.length, "Unreachable article " + a.id);
  for (const v of rows) link(variantId(v), a.id);
}
db.exec(`INSERT INTO search SELECT id,title,system,symptoms,description,scope,workshop_question FROM articles;
  COMMIT;`);
assert.equal(db.prepare("PRAGMA integrity_check").get()?.integrity_check, "ok");
assert.equal(db.prepare("PRAGMA foreign_key_check").all().length, 0);
assert.equal(db.prepare("SELECT count(*) AS n FROM catalog").get()?.n, variants.length);
assert.ok(db.prepare("SELECT id FROM search WHERE search MATCH 'антифриз*'").get());
console.table({ generations: generations.length, engines: engines.length, variants: variants.length,
  gearbox: variants.filter((v) => v.gearbox).length, drive: variants.filter((v) => v.drive).length,
  transmissions: db.prepare("SELECT count(*) AS n FROM articles WHERE kind='transmission'").get()?.n,
  issues: db.prepare("SELECT count(*) AS n FROM articles WHERE kind='issue'").get()?.n,
  candidateLinks: db.prepare("SELECT count(*) AS n FROM variant_articles").get()?.n });
// VACUUM INTO refuses to overwrite an existing non-empty file.
if (output) db.prepare("VACUUM INTO ?").run(output);
db.close();
