import { Ajv2020, type AnySchema } from "ajv/dist/2020.js";

export function createSchemaValidatorFromSchemas(
  schema: AnySchema,
  definitions: AnySchema,
  schemaLabel: string
): (value: unknown, label: string) => void {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  ajv.addSchema(definitions);
  const validate = ajv.compile(schema);

  return (value: unknown, label: string): void => {
    if (!validate(value)) {
      throw new Error(`${label} does not match schema '${schemaLabel}': ${ajv.errorsText(validate.errors)}`);
    }
  };
}
