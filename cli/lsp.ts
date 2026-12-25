import { stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkShared, checkTemplate, parse, type Diagnostic } from "../src/index.ts";
import { CONFIG_FILE, loadConfig, type ResolvedView } from "./config.ts";

/** A JSON-RPC message of the Language Server Protocol. */
type Message = {
  readonly id?: number | string | null;
  readonly method?: string;
  readonly params?: unknown;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const toMessage = (value: unknown): Message | undefined => {
  if (!isRecord(value)) return undefined;
  const { id, method, params } = value;
  return {
    id: typeof id === "number" || typeof id === "string" || id === null ? id : undefined,
    method: typeof method === "string" ? method : undefined,
    params,
  };
};

/** Splits a byte stream into messages framed by `Content-Length` headers. */
export const createMessageReader = (onMessage: (message: Message) => void) => {
  let buffer = Buffer.alloc(0);
  return (chunk: Buffer): void => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const headerEnd = buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) return;
      const header = buffer.subarray(0, headerEnd).toString("ascii");
      const match = /(?:^|\r\n)Content-Length:[ \t]*(\d+)[ \t]*(?:\r\n|$)/i.exec(header);
      if (match === null) {
        buffer = buffer.subarray(headerEnd + 4);
        continue;
      }
      const length = Number(match[1]);
      const start = headerEnd + 4;
      if (buffer.length < start + length) return;
      const body = buffer.subarray(start, start + length).toString("utf8");
      buffer = buffer.subarray(start + length);
      let parsed: unknown;
      try {
        parsed = JSON.parse(body);
      } catch {
        continue;
      }
      const message = toMessage(parsed);
      if (message !== undefined) onMessage(message);
    }
  };
};

/**
 * Converts a checker diagnostic (1-based) to an LSP diagnostic (0-based). A diagnostic inside a
 * shared file other than `file` is shown at the start of the document, with its position in the
 * message.
 */
export const toLspDiagnostic = (d: Diagnostic, file?: string) => {
  const elsewhere = d.loc.file !== undefined && d.loc.file !== file;
  const line = elsewhere ? 0 : Math.max(0, d.loc.line - 1);
  const character = elsewhere ? 0 : Math.max(0, d.loc.column - 1);
  return {
    range: { start: { line, character }, end: { line, character: character + 1 } },
    severity: 1,
    code: d.code,
    source: "loominate",
    message: elsewhere
      ? `${d.loc.file ?? ""}:${d.loc.line}:${d.loc.column}: ${d.message}`
      : d.message,
  };
};

/** Finds the nearest configuration file in the directory of `file` or its ancestors. */
const findConfig = async (file: string): Promise<string | undefined> => {
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    const candidate = join(dir, CONFIG_FILE);
    if (
      await stat(candidate).then(
        (s) => s.isFile(),
        () => false,
      )
    )
      return candidate;
    if (dirname(dir) === dir) return undefined;
  }
};

/**
 * Starts a language server on standard input and output. It publishes the checker's
 * diagnostics for each open template. A template listed in a configuration file is checked
 * with its view type; any other template is only parsed.
 */
export const startLanguageServer = (configPath: string | undefined): void => {
  const documents = new Map<string, string>();
  /** Loaded configurations, with the modification times of the files they were read from. */
  const configs = new Map<
    string,
    { readonly mtimes: readonly number[]; readonly views: readonly ResolvedView[] }
  >();

  const send = (message: Record<string, unknown>): void => {
    const body = JSON.stringify({ jsonrpc: "2.0", ...message });
    process.stdout.write(`Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n${body}`);
  };

  const mtimesOf = (paths: readonly string[]): Promise<number[]> =>
    Promise.all(
      paths.map((p) =>
        stat(p).then(
          (s) => s.mtimeMs,
          () => -1,
        ),
      ),
    );

  /** The files a loaded configuration was read from. */
  const watched = (path: string, views: readonly ResolvedView[]): string[] => [
    path,
    ...views.flatMap((v) => [v.schemaPath, ...v.sharedPaths]),
  ];

  /** Reloads a configuration when the file or one of its schema or shared files changed. */
  const viewsOf = async (path: string): Promise<readonly ResolvedView[]> => {
    const cached = configs.get(path);
    if (cached !== undefined) {
      const mtimes = await mtimesOf(watched(path, cached.views));
      if (mtimes.every((m, i) => m === cached.mtimes[i])) return cached.views;
    }
    // Load again after reading the times, and cache only if no file changed in between, so a
    // change during loading cannot leave stale views with new times.
    const first = await loadConfig(path);
    const mtimes = await mtimesOf(watched(path, first));
    const views = await loadConfig(path);
    const after = await mtimesOf(watched(path, views));
    if (after.length === mtimes.length && after.every((m, i) => m === mtimes[i])) {
      configs.set(path, { mtimes, views });
    }
    return views;
  };

  const diagnose = async (uri: string, text: string): Promise<readonly Diagnostic[]> => {
    if (!uri.startsWith("file:")) return parse(text).diagnostics;
    const file = resolve(fileURLToPath(uri));
    const config = configPath ?? (await findConfig(file));
    if (config === undefined) return parse(text).diagnostics;
    const views = await viewsOf(config);
    const view = views.find((v) => v.files.includes(file));
    if (view !== undefined) return checkTemplate(text, view.options).diagnostics;
    // A shared file is checked on its own, with the open text in place of the saved one.
    const owner = views.find((v) => v.sharedPaths.includes(file));
    if (owner === undefined) return parse(text).diagnostics;
    const shared = { ...owner.options.shared, [file]: text };
    return checkShared(shared, owner.options).diagnostics.filter((d) => d.loc.file === file);
  };

  const publish = (uri: string): void => {
    const text = documents.get(uri);
    if (text === undefined) return;
    diagnose(uri, text).then(
      (diagnostics) => {
        // Skip the result if the document changed or closed, or the server shut down, while it
        // was checked.
        if (shutdown || documents.get(uri) !== text) return;
        send({
          method: "textDocument/publishDiagnostics",
          params: {
            uri,
            diagnostics: diagnostics.map((d) =>
              toLspDiagnostic(d, uri.startsWith("file:") ? resolve(fileURLToPath(uri)) : undefined),
            ),
          },
        });
      },
      (error: unknown) => {
        send({
          method: "window/logMessage",
          params: { type: 1, message: error instanceof Error ? error.message : String(error) },
        });
      },
    );
  };

  const textDocument = (params: unknown): { uri: string; text?: string } | undefined => {
    if (!isRecord(params) || !isRecord(params["textDocument"])) return undefined;
    const { uri, text } = params["textDocument"];
    if (typeof uri !== "string") return undefined;
    return { uri, text: typeof text === "string" ? text : undefined };
  };

  let shutdown = false;
  const handle = (message: Message): void => {
    const { id, method, params } = message;
    // After `shutdown`, only `exit` is handled; requests get an error (LSP 3.17).
    if (shutdown && method !== "exit") {
      if (id !== undefined)
        send({ id, error: { code: -32600, message: "the server is shut down" } });
      return;
    }
    switch (method) {
      case "initialize":
        send({
          id,
          result: {
            capabilities: { textDocumentSync: { openClose: true, change: 1 } },
            serverInfo: { name: "loominate" },
          },
        });
        return;
      case "textDocument/didOpen": {
        const doc = textDocument(params);
        if (doc?.text === undefined) return;
        documents.set(doc.uri, doc.text);
        publish(doc.uri);
        return;
      }
      case "textDocument/didChange": {
        const doc = textDocument(params);
        const changes = isRecord(params) ? params["contentChanges"] : undefined;
        const last = Array.isArray(changes) ? changes.at(-1) : undefined;
        if (doc === undefined || !isRecord(last) || typeof last["text"] !== "string") return;
        documents.set(doc.uri, last["text"]);
        publish(doc.uri);
        return;
      }
      case "textDocument/didClose": {
        const doc = textDocument(params);
        if (doc === undefined) return;
        documents.delete(doc.uri);
        send({
          method: "textDocument/publishDiagnostics",
          params: { uri: doc.uri, diagnostics: [] },
        });
        return;
      }
      case "shutdown":
        shutdown = true;
        send({ id, result: null });
        return;
      case "exit":
        process.exit(shutdown ? 0 : 1);
        return;
      default:
        // Requests the server does not support get an error; notifications are ignored.
        if (id !== undefined && method !== undefined) {
          send({ id, error: { code: -32601, message: `unsupported method: ${method}` } });
        }
    }
  };

  process.stdin.on("data", createMessageReader(handle));
};
