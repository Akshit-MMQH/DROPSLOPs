import { loadEnv } from "@dropslop/config";
import { createDb, type Db, runMigrations } from "@dropslop/db";

/** Creates an empty database next to the development one. Replaces the one from the last run. */
export async function createTestDb(name: string): Promise<Db> {
  const url = new URL(loadEnv(["DATABASE_URL"]).DATABASE_URL);
  const admin = createDb(url.href);
  await admin.$client.query(`drop database if exists ${name} with (force)`);
  await admin.$client.query(`create database ${name}`);
  await admin.$client.end();
  url.pathname = name;
  const db = createDb(url.href);
  await runMigrations(db);
  return db;
}
