import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { CheckOptions, JsonSchema, PlatformComponent } from "../src/index.ts";

/** The name of the configuration file the CLI and the language server read. */
export const CONFIG_FILE = "loominate.config.json";

/** A view type: the templates, the data schema, and the output format they share. */
export type ViewConfig = {
  readonly files: readonly string[];
  readonly schema: string;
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
  readonly views: readonly ViewConfig[];
};

/** A view type with its paths resolved against the directory of the configuration file. */
export type ResolvedView = {
  readonly files: readonly string[];
  /** The absolute path of the schema file. */
  readonly schemaPath: string;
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

const parseView = (value: unknown, index: number): ViewConfig => {
  const name = `views[${index}]`;
  if (!isRecord(value)) throw new Error(`${name} must be an object`);
  const { files, schema, format } = value;
  if (!isStringArray(files)) throw new Error(`${name}.files must be an array of strings`);
  if (typeof schema !== "string") throw new Error(`${name}.schema must be a string`);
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

/** Reads a JSON file of messages: an object whose values are all strings. */
export const readMessages = async (path: string): Promise<Readonly<Record<string, string>>> => {
  const messages = await readJson(path);
  if (!isRecord(messages)) throw new Error(`${path} must contain an object of messages`);
  // `Object.fromEntries` defines own properties, so a key such as `__proto__` stays a key.
  return Object.fromEntries(
    Object.entries(messages).map(([key, message]) => {
      if (typeof message !== "string") throw new Error(`${path}: message ${key} must be a string`);
      return [key, message];
    }),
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
      return {
        files: view.files.map((file) => resolve(base, file)),
        schemaPath: resolve(base, view.schema),
        sharedPaths,
        options: {
          schema: await readSchema(resolve(base, view.schema)),
          common: config.common ?? [],
          platformComponents: config.platformComponents ?? {},
          requiredComponents: view.requiredComponents ?? [],
          messageKeys: config.messageKeys,
          messages,
          format: view.format,
          shared: await readShared(sharedPaths),
        },
      };
    }),
  );
};
