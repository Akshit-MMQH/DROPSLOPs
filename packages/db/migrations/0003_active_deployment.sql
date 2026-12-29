ALTER TABLE "projects" ADD COLUMN "active_deployment_id" uuid;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_active_deployment_id_deployments_id_fk" FOREIGN KEY ("active_deployment_id") REFERENCES "public"."deployments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
UPDATE "projects" SET "active_deployment_id" = (
	SELECT "id" FROM "deployments"
	WHERE "project_id" = "projects"."id" AND "status" = 'ready' AND "branch" = "projects"."production_branch"
	ORDER BY "created_at" DESC LIMIT 1
);
