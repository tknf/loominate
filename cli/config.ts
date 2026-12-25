import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type {
  CheckOptions,
  JsonSchema,
  Message,
  Messages,
  OptionalRule,
  PlatformComponent,
  SecurityRules,
} from "../src/index.ts";

/** The name of the configuration file the CLI and the language server read. */
export const CONFIG_FILE = "loominate.config.json";

/**
 * A view type: the templates, the data schema, and the output format they share. Without a
 * schema, the templates read any name from the data.
 */
export type ViewConfig = {
  readonly files: readonly string[];
  readonly schema?: string;
  readonly format?: string;
  readonly requiredComponents?: readonly string[];
  /** Files that define components the templates of this view can place. */
  readonly shared?: readonly string[];
};

export type Config = {
  readonly common?: readonly string[];
  readonly platformComponents?: Readonly<Record<string, PlatformComponent>>;
  readonly messageKeys?: readonly string[];
  /** A JSON file of messages by key, in any one language. */
  readonly messages?: string;
  /** The rules of the HTML format. `false` turns every rule off. */
  readonly security?: SecurityRules | false;
  /** Rules to turn off, by their diagnostic code. */
  readonly disable?: readonly OptionalRule[];
  readonly views: readonly ViewConfig[];
};

/** A view type with its paths resolved against the directory of the configuration file. */
export type ResolvedView = {
  readonly files: readonly string[];
  /** The absolute path of the schema file, if the view has one. */
  readonly schemaPath?: string;
  /** The absolute paths of the shared files. They are the names of the shared sources. */
  readonly sharedPaths: readonly string[];
  readonly options: CheckOptions;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

const optionalStrings = (value: unknown, name: string): readonly string[] | undefined => {
  if (value === undefined) return undefined;
  if (!isStringArray(value)) throw new Error(`${name} must be an array of strings`);
  return value;
};

const optionalString = (value: unknown, name: string): string | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new Error(`${name} must be a string`);
  return value;
};

const parsePlatformComponents = (
  value: unknown,
): Readonly<Record<string, PlatformComponent>> | undefined => {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new Error("platformComponents must be an object");
  // `Object.fromEntries` defines own properties, so a name such as `__proto__` stays a name.
  return Object.fromEntries(
    Object.entries(value).map(([name, definition]) => {
      if (!isRecord(definition) || !isStringArray(definition["props"])) {
        throw new Error(`platformComponents.${name} must be an object with a props array`);
      }
      return [name, { props: definition["props"] }];
    }),
  );
};

const parseSecurity = (value: unknown): SecurityRules | false | undefined => {
  if (value === undefined || value === false) return value;
  if (!isRecord(value)) throw new Error("security must be false or an object");
  const { urlSchemes, externalResources, formulas } = value;
  if (externalResources !== undefined && typeof externalResources !== "boolean") {
    throw new Error("security.externalResources must be true or false");
  }
  if (formulas !== undefined && typeof formulas !== "boolean") {
    throw new Error("security.formulas must be true or false");
  }
  const forbiddenElements = optionalStrings(
    value["forbiddenElements"],
    "security.forbiddenElements",
  );
  const forbiddenAttributes = optionalStrings(
    value["forbiddenAttributes"],
    "security.forbiddenAttributes",
  );
  return {
    ...(forbiddenElements === undefined ? {} : { forbiddenElements }),
    ...(forbiddenAttributes === undefined ? {} : { forbiddenAttributes }),
    ...(urlSchemes === undefined
      ? {}
      : { urlSchemes: urlSchemes === false ? false : optionalStrings(urlSchemes, URL_SCHEMES) }),
    ...(externalResources === undefined ? {} : { externalResources }),
    ...(formulas === undefined ? {} : { formulas }),
  };
};

const URL_SCHEMES = "security.urlSchemes";
const OPTIONAL_RULES = [
  "a11y/img-alt",
  "structure/unknown-element",
  "schema/description",
  "schema/max-items",
] as const satisfies readonly OptionalRule[];

const isOptionalRule = (value: string): value is OptionalRule =>
  OPTIONAL_RULES.some((rule) => rule === value);

const parseDisable = (value: unknown): readonly OptionalRule[] | undefined => {
  const rules = optionalStrings(value, "disable");
  if (rules === undefined) return undefined;
  const known = rules.filter(isOptionalRule);
  if (known.length !== rules.length) {
    throw new Error(`disable accepts only ${OPTIONAL_RULES.join(", ")}`);
  }
  return known;
};

const parseView = (value: unknown, index: number): ViewConfig => {
  const name = `views[${index}]`;
  if (!isRecord(value)) throw new Error(`${name} must be an object`);
  const { files, schema, format } = value;
  if (!isStringArray(files)) throw new Error(`${name}.files must be an array of strings`);
  if (schema !== undefined && typeof schema !== "string") {
    throw new Error(`${name}.schema must be a string`);
  }
  if (format !== undefined && typeof format !== "string") {
    throw new Error(`${name}.format must be a string`);
  }
  return {
    files,
    schema,
    format,
    requiredComponents: optionalStrings(value["requiredComponents"], `${name}.requiredComponents`),
    shared: optionalStrings(value["shared"], `${name}.shared`),
  };
};

/** Validates the parsed JSON of a configuration file. */
export const parseConfig = (value: unknown): Config => {
  if (!isRecord(value)) throw new Error("the configuration must be an object");
  const { views } = value;
  if (!Array.isArray(views)) throw new Error("views must be an array");
  return {
    common: optionalStrings(value["common"], "common"),
    platformComponents: parsePlatformComponents(value["platformComponents"]),
    messageKeys: optionalStrings(value["messageKeys"], "messageKeys"),
    messages: optionalString(value["messages"], "messages"),
    security: parseSecurity(value["security"]),
    disable: parseDisable(value["disable"]),
    views: views.map(parseView),
  };
};

/** Reads a JSON file. */
export const readJson = async (path: string): Promise<unknown> => {
  const text = await readFile(path, "utf8");
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch (error) {
    throw new Error(`${path} is not valid JSON: ${error instanceof Error ? error.message : ""}`);
  }
};

/** Reads a JSON Schema file. The checker validates the schema itself. */
export const readSchema = async (path: string): Promise<JsonSchema> => {
  const schema = await readJson(path);
  if (!isRecord(schema)) throw new Error(`${path} must contain a JSON Schema object`);
  return schema;
};

const PLURAL_FORMS = ["zero", "one", "two", "few", "many", "other"];

/** Validates one message: a string, or an object with a string for each form of a count. */
const parseMessage = (path: string, key: string, message: unknown): Message => {
  if (typeof message === "string") return message;
  if (!isRecord(message)) {
    throw new Error(`${path}: message ${key} must be a string or an object of forms`);
  }
  const forms = Object.entries(message).map(([form, text]): [string, string] => {
    if (!PLURAL_FORMS.includes(form) || typeof text !== "string") {
      throw new Error(
        `${path}: message ${key} has the form ${form}; a form is one of ${PLURAL_FORMS.join(", ")} and its value is a string`,
      );
    }
    return [form, text];
  });
  if (!forms.some(([form]) => form === "other")) {
    throw new Error(`${path}: message ${key} must have the form other`);
  }
  return Object.fromEntries(forms);
};

/**
 * Reads a JSON file of messages: an object whose values are strings, or objects of forms for
 * messages that depend on a count.
 */
export const readMessages = async (path: string): Promise<Messages> => {
  const messages = await readJson(path);
  if (!isRecord(messages)) throw new Error(`${path} must contain an object of messages`);
  // `Object.fromEntries` defines own properties, so a key such as `__proto__` stays a key.
  return Object.fromEntries(
    Object.entries(messages).map(([key, message]) => [key, parseMessage(path, key, message)]),
  );
};

/** Reads shared files into sources named by their absolute paths. `undefined` when there are none. */
export const readShared = async (
  paths: readonly string[],
): Promise<Readonly<Record<string, string>> | undefined> => {
  if (paths.length === 0) return undefined;
  const sources = await Promise.all(paths.map((path) => readFile(path, "utf8")));
  return Object.fromEntries(paths.map((path, i) => [path, sources[i] ?? ""]));
};

/** Reads a configuration file and resolves the views it lists. */
export const loadConfig = async (path: string): Promise<readonly ResolvedView[]> => {
  const config = parseConfig(await readJson(path));
  const base = dirname(path);
  const messages =
    config.messages === undefined ? undefined : await readMessages(resolve(base, config.messages));
  return Promise.all(
    config.views.map(async (view) => {
      const sharedPaths = (view.shared ?? []).map((file) => resolve(base, file));
      const schemaPath = view.schema === undefined ? undefined : resolve(base, view.schema);
      return {
        files: view.files.map((file) => resolve(base, file)),
        schemaPath,
        sharedPaths,
        options: {
          schema: schemaPath === undefined ? undefined : await readSchema(schemaPath),
          common: config.common ?? [],
          platformComponents: config.platformComponents ?? {},
          requiredComponents: view.requiredComponents ?? [],
          messageKeys: config.messageKeys,
          messages,
          security: config.security,
          disable: config.disable,
          format: view.format,
          shared: await readShared(sharedPaths),
        },
      };
    }),
  );
};
