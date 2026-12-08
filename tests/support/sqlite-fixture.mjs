import { DatabaseSync } from 'node:sqlite';

export function createSQLite(path, brand = 'North') {
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      CREATE TABLE "Store Types" ("State Code" TEXT, "Type ID" INTEGER, PRIMARY KEY ("State Code", "Type ID"));
      CREATE TABLE "Sales Data" (
        "Order #" INTEGER PRIMARY KEY, "State Code" TEXT NOT NULL, "Type ID" INTEGER,
        "Net ""USD""" DECIMAL(10,2), "Calculated" TEXT GENERATED ALWAYS AS ("State Code" || "Type ID") VIRTUAL,
        FOREIGN KEY ("State Code", "Type ID") REFERENCES "Store Types" ("State Code", "Type ID") ON DELETE CASCADE
      );
      CREATE VIEW "Sales View" AS SELECT "Order #", upper("State Code") AS "Region Label" FROM "Sales Data";
      INSERT INTO "Store Types" VALUES ('CA', 1);
    `);
    db.prepare('INSERT INTO "Sales Data" VALUES (9007199254740993, ?, 1, 123.5)').run('CA');
    db.prepare('CREATE TABLE "Source Name" ("Label" TEXT)').run();
    db.prepare('INSERT INTO "Source Name" VALUES (?)').run(brand);
  } finally {
    db.close();
  }
}
