import { migrate } from "./migrate.js";

const url = process.env.DATABASE_ADMIN_URL;
if (!url) {
  console.error("DATABASE_ADMIN_URL is not set");
  process.exit(1);
}
const applied = await migrate(url, process.env.VERITY_APP_PASSWORD);
console.log(applied.length ? `Applied: ${applied.join(", ")}` : "Database is up to date");
