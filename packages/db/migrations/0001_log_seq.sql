ALTER TABLE "build_logs" ADD COLUMN "seq" integer;--> statement-breakpoint
UPDATE "build_logs" SET "seq" = "numbered"."seq" FROM (
	SELECT "id", row_number() OVER (PARTITION BY "deployment_id" ORDER BY "id") AS "seq" FROM "build_logs"
) AS "numbered" WHERE "build_logs"."id" = "numbered"."id";--> statement-breakpoint
ALTER TABLE "build_logs" ALTER COLUMN "seq" SET NOT NULL;
