import pg from "pg";
import { migrate } from "../src/migrate.js";
import { ADMIN_URL, SERVER_URL } from "./env.js";

/** Rebuilds the test database from scratch before the test run. */
export default async function setup() {
  const server = new pg.Client({ connectionString: SERVER_URL });
  await server.connect();
  await server.query("DROP DATABASE IF EXISTS verity_test WITH (FORCE)");
  await server.query("CREATE DATABASE verity_test");
  await server.end();
  await migrate(ADMIN_URL, "devpass");
}
