import { readFile } from "node:fs/promises";
import path from "node:path";

import type { AnySchema } from "ajv/dist/2020.js";

import { createSchemaValidatorFromSchemas } from "./schema-validation.js";
import type { RepositoryRecord } from "./types.js";

export async function validateRecordsWithSchema(records: readonly RepositoryRecord[], schemaPath: string): Promise<void> {
  await validateValueWithSchema(records, schemaPath, "Generated data");
}

export async function validateValueWithSchema(value: unknown, schemaPath: string, label: string): Promise<void> {
  const validate = await createSchemaValidator(schemaPath);
  validate(value, label);
}

export async function createSchemaValidator(schemaPath: string): Promise<(value: unknown, label: string) => void> {
  const schema = JSON.parse(await readFile(schemaPath, "utf8")) as AnySchema;
  const definitionsPath = path.join(path.dirname(schemaPath), "GitHubRepositoryDefinitions.schema.json");
  const definitions = JSON.parse(await readFile(definitionsPath, "utf8")) as AnySchema;
  return createSchemaValidatorFromSchemas(schema, definitions, schemaPath);
}
