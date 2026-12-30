CREATE TABLE "dependency_caches" (
	"project_id" uuid NOT NULL,
	"key" text NOT NULL,
	"package_manager" text NOT NULL,
	"node_version" text NOT NULL,
	"lockfile_hash" text NOT NULL,
	"bytes" bigint NOT NULL,
	"install_ms" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dependency_caches_project_id_key_pk" PRIMARY KEY("project_id","key")
);
--> statement-breakpoint
CREATE TABLE "environment_variables" (
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"encrypted_value" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "environment_variables_project_id_name_pk" PRIMARY KEY("project_id","name"),
	CONSTRAINT "environment_variables_name_format" CHECK ("environment_variables"."name" ~ '^[A-Za-z_][A-Za-z0-9_]{0,127}$')
);
--> statement-breakpoint
ALTER TABLE "deployments" ADD COLUMN "cache" jsonb;--> statement-breakpoint
ALTER TABLE "dependency_caches" ADD CONSTRAINT "dependency_caches_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "environment_variables" ADD CONSTRAINT "environment_variables_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;