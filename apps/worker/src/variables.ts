import { type Db, environmentVariables } from "@dropslop/db";
import { type Vault, variableContext } from "@dropslop/services";
import { eq } from "drizzle-orm";

export type Variables = Record<string, string>;

/** Shorter values, such as "true", are in almost every file by chance. */
const MIN_LENGTH = 8;

export async function loadVariables(db: Db, vault: Vault, projectId: string): Promise<Variables> {
  const rows = await db.select().from(environmentVariables).where(eq(environmentVariables.projectId, projectId));
  return Object.fromEntries(
    rows.map(({ name, encryptedValue }) => [name, vault.decrypt(encryptedValue, variableContext(projectId, name))]),
  );
}

/** Looks for the values of variables in the files that are about to become public. */
export class LeakDetector {
  private readonly found = new Map<string, string>();
  private readonly variables: [name: string, value: string][];

  constructor(variables: Variables) {
    this.variables = Object.entries(variables).filter(([, value]) => value.length >= MIN_LENGTH);
  }

  check(path: string, content: Buffer) {
    for (const [name, value] of this.variables) {
      if (!this.found.has(name) && content.includes(value)) this.found.set(name, path);
    }
  }

  /** One message for each variable that was found. They never contain the value. */
  warnings(): string[] {
    return [...this.found].map(
      ([name, path]) => `Warning: the value of ${name} is in ${path}, which every visitor can read`,
    );
  }
}
