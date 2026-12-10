-- Entries written before key ids existed were sealed with the key whose default id is 'k1'.
ALTER TABLE "access_log" ADD COLUMN "key_id" TEXT NOT NULL DEFAULT 'k1';
ALTER TABLE "access_log" ALTER COLUMN "key_id" DROP DEFAULT;
