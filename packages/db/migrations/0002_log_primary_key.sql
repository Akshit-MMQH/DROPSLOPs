DROP INDEX "build_logs_deployment_id_id_idx";--> statement-breakpoint
ALTER TABLE "build_logs" DROP COLUMN "id";--> statement-breakpoint
ALTER TABLE "build_logs" ADD CONSTRAINT "build_logs_deployment_id_seq_pk" PRIMARY KEY("deployment_id","seq");
