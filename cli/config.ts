import { readFile, realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import type {
  CheckOptions,
  JsonSchema,
  Message,
  Messages,
  OptionalRule,
  PlatformComponent,
  SecurityRules,
} from "../src/index.ts";

/** Name of the configuration file read by the CLI and language server. */
export const CONFIG_FILE = "loominate.config.json";

/**
 * A view configuration: templates, optional data schema, and output format.
 * Without a schema, templates are checked and rendered without field or type validation.
 */
export type ViewConfig = {
  readonly files: readonly string[];
  readonly schema?: string;
  readonly format?: string;
  readonly requiredComponents?: readonly string[];
  /** Files defining shared components available to templates in this view. */
  readonly shared?: readonly string[];
};

export type Config = {
  readonly common?: readonly string[];
  readonly platformComponents?: Readonly<Record<string, PlatformComponent>>;
  readonly messageKeys?: readonly string[];
  /** Path to a JSON file of localized messages in a single reference language. */
  readonly messages?: string;
  /** Security rules for HTML output and table formats. `false` disables all rules. */
  readonly security?: SecurityRules | false;
  /** Diagnostic rules to disable by code. */
  readonly disable?: readonly OptionalRule[];
  readonly views: readonly ViewConfig[];
};

/** A view with paths resolved against the configuration file's directory. */
export type ResolvedView = {
  readonly files: readonly string[];
  /** Absolute path of the schema file, if configured. */
  readonly schemaPath?: string;
  /** Absolute path of the messages file, if configured. */
  readonly messagesPath?: string;
  /** Absolute paths of shared component files. */
  readonly sharedPaths: readonly string[];
  readonly options: CheckOptions;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

const checkAllowedKeys = (
  value: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  context: string,
): void => {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      throw new Error(`${context} has unknown property \`${key}\``);
    }
  }
};

const CONFIG_KEYS = new Set([
  "$schema",
  "common",
  "platformComponents",
  "messageKeys",
  "messages",
  "security",
  "disable",
  "views",
]);
const VIEW_KEYS = new Set(["files", "schema", "format", "requiredComponents", "shared"]);
const SECURITY_KEYS = new Set([
  "forbiddenElements",
  "forbiddenAttributes",
  "urlSchemes",
  "externalResources",
  "formulas",
]);
const PLATFORM_COMPONENT_KEYS = new Set(["props"]);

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
      checkAllowedKeys(definition, PLATFORM_COMPONENT_KEYS, `platformComponents.${name}`);
      return [name, { props: definition["props"] }];
    }),
  );
};

const parseSecurity = (value: unknown): SecurityRules | false | undefined => {
  if (value === undefined || value === false) return value;
  if (!isRecord(value)) throw new Error("security must be false or an object");
  checkAllowedKeys(value, SECURITY_KEYS, "security");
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
    throw new Error(`disable contains an unsupported rule; allowed: ${OPTIONAL_RULES.join(", ")}`);
  }
  return known;
};

const parseView = (value: unknown, index: number): ViewConfig => {
  const name = `views[${index}]`;
  if (!isRecord(value)) throw new Error(`${name} must be an object`);
  checkAllowedKeys(value, VIEW_KEYS, name);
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
  checkAllowedKeys(value, CONFIG_KEYS, "configuration");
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

/** Validates one message: either a plain string or a plural forms object. */
const parseMessage = (path: string, key: string, message: unknown): Message => {
  if (typeof message === "string") return message;
  if (!isRecord(message)) {
    throw new Error(`${path}: message \`${key}\` must be a string or a plural forms object`);
  }
  const forms = Object.entries(message).map(([form, text]): [string, string] => {
    if (!PLURAL_FORMS.includes(form)) {
      throw new Error(
        `${path}: message \`${key}\` has unknown plural form \`${form}\` (expected one of ${PLURAL_FORMS.join(", ")})`,
      );
    }
    if (typeof text !== "string") {
      throw new Error(`${path}: message \`${key}\` form \`${form}\` must be a string`);
    }
    return [form, text];
  });
  if (!forms.some(([form]) => form === "other")) {
    throw new Error(`${path}: plural message \`${key}\` is missing the required \`other\` form`);
  }
  return Object.fromEntries(forms);
};

/**
 * Reads a JSON file of localized messages (strings or plural forms objects).
 */
export const readMessages = async (path: string): Promise<Messages> => {
  const messages = await readJson(path);
  if (!isRecord(messages)) throw new Error(`${path} must contain an object of messages`);
  // `Object.fromEntries` defines own properties, so keys such as `__proto__` stay keys.
  return Object.fromEntries(
    Object.entries(messages).map(([key, message]) => [key, parseMessage(path, key, message)]),
  );
};

/** Reads shared files into sources keyed by their absolute paths, or `undefined` when empty. */
export const readShared = async (
  paths: readonly string[],
): Promise<Readonly<Record<string, string>> | undefined> => {
  if (paths.length === 0) return undefined;
  const sources = await Promise.all(paths.map((path) => readFile(path, "utf8")));
  return Object.fromEntries(paths.map((path, i) => [path, sources[i] ?? ""]));
};

const isWithin = (base: string, target: string): boolean => {
  const rel = relative(base, target);
  return rel !== ".." && !rel.startsWith("../") && !rel.startsWith("..\\") && !isAbsolute(rel);
};

/** Resolves the real path of `target` or its nearest existing ancestor (for not-yet-created files). */
const realNearestAncestor = async (target: string): Promise<string | undefined> => {
  let current = target;
  for (;;) {
    try {
      return await realpath(current);
    } catch {
      const parent = dirname(current);
      if (parent === current) return undefined;
      current = parent;
    }
  }
};

/** Resolves a path from `loominate.config.json` and rejects paths escaping the config directory (including symlinks). */
const resolveWithin = async (
  base: string,
  realBase: string,
  file: string,
  field: string,
): Promise<string> => {
  if (isAbsolute(file)) {
    throw new Error(`${field} path \`${file}\` must be relative to the configuration directory`);
  }
  const resolved = resolve(base, file);
  if (!isWithin(base, resolved)) {
    throw new Error(`${field} path \`${file}\` must stay within the configuration directory`);
  }
  const realTarget = await realNearestAncestor(resolved);
  if (realTarget !== undefined && !isWithin(realBase, realTarget)) {
    throw new Error(
      `${field} path \`${file}\` resolves outside the configuration directory via symlink`,
    );
  }
  return resolved;
};

/** Reads a configuration file and resolves the views it lists. */
export const loadConfig = async (path: string): Promise<readonly ResolvedView[]> => {
  const config = parseConfig(await readJson(path));
  const base = resolve(dirname(path));
  const realBase = await realpath(base).catch(() => base);
  const messagesPath =
    config.messages === undefined
      ? undefined
      : await resolveWithin(base, realBase, config.messages, "messages");
  const messages = messagesPath === undefined ? undefined : await readMessages(messagesPath);
  return Promise.all(
    config.views.map(async (view, i) => {
      const prefix = `views[${i}]`;
      const files = await Promise.all(
        view.files.map((file) => resolveWithin(base, realBase, file, `${prefix}.files`)),
      );
      const sharedPaths = await Promise.all(
        (view.shared ?? []).map((file) => resolveWithin(base, realBase, file, `${prefix}.shared`)),
      );
      const schemaPath =
        view.schema === undefined
          ? undefined
          : await resolveWithin(base, realBase, view.schema, `${prefix}.schema`);
      return {
        files,
        schemaPath,
        messagesPath,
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
