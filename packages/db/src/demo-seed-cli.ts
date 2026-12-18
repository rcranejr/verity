import { seedDemo } from "./demo-seed.js";

const url = process.env.DATABASE_ADMIN_URL;
if (!url) { console.error("DATABASE_ADMIN_URL is not set"); process.exit(1); }
const r = await seedDemo(url);
console.log(r.created ? `Created Demo Co (${r.tenantId}). Sign in as jordan@demo.verity, alex@demo.verity, chris@demo.verity or admin@demo.verity.` : "Demo Co already exists.");
