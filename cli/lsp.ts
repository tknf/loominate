import { stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkTemplate, parse, type Diagnostic } from "../src/index.ts";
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
      const match = /Content-Length: *(\d+)/i.exec(header);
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

/** Converts a checker diagnostic (1-based) to an LSP diagnostic (0-based). */
export const toLspDiagnostic = (d: Diagnostic) => {
  const line = Math.max(0, d.loc.line - 1);
  const character = Math.max(0, d.loc.column - 1);
  return {
    range: { start: { line, character }, end: { line, character: character + 1 } },
    severity: 1,
    code: d.code,
    source: "loominate",
    message: d.message,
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
  const configs = new Map<
    string,
    { readonly mtime: number; readonly views: readonly ResolvedView[] }
  >();

  const send = (message: Record<string, unknown>): void => {
    const body = JSON.stringify({ jsonrpc: "2.0", ...message });
    process.stdout.write(`Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n${body}`);
  };

  const viewsOf = async (path: string): Promise<readonly ResolvedView[]> => {
    const { mtimeMs } = await stat(path);
    const cached = configs.get(path);
    if (cached !== undefined && cached.mtime === mtimeMs) return cached.views;
    const views = await loadConfig(path);
    configs.set(path, { mtime: mtimeMs, views });
    return views;
  };

  const diagnose = async (uri: string, text: string): Promise<readonly Diagnostic[]> => {
    if (!uri.startsWith("file:")) return parse(text).diagnostics;
    const file = resolve(fileURLToPath(uri));
    const config = configPath ?? (await findConfig(file));
    if (config === undefined) return parse(text).diagnostics;
    const views = await viewsOf(config);
    const view = views.find((v) => v.files.includes(file));
    return view === undefined
      ? parse(text).diagnostics
      : checkTemplate(text, view.options).diagnostics;
  };

  const publish = (uri: string): void => {
    const text = documents.get(uri);
    if (text === undefined) return;
    diagnose(uri, text).then(
      (diagnostics) => {
        // Skip the result if the document changed or closed while it was checked.
        if (documents.get(uri) !== text) return;
        send({
          method: "textDocument/publishDiagnostics",
          params: { uri, diagnostics: diagnostics.map(toLspDiagnostic) },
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
