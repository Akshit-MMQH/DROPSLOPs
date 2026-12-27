import { defineConfig } from "drizzle-kit";

// Only used to generate SQL from the schema. `pnpm dev` applies the migrations.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema.ts",
  out: "./migrations",
});
