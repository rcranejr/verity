export const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL ?? "postgres://verity_admin:devpass@localhost:5432/verity_test";
export const APP_URL = process.env.TEST_DATABASE_URL ?? "postgres://verity_app:devpass@localhost:5432/verity_test";
export const SERVER_URL = ADMIN_URL.replace(/\/[^/]+$/, "/postgres");
