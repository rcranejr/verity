-- Two executive roles: Chief Revenue Officer and Chief Customer Officer.
-- Added on their own: Postgres can't use a new enum value in the same transaction that adds it.
ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'cro';
ALTER TYPE user_role ADD VALUE IF NOT EXISTS 'cco';
