import { stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkShared,
  checkTemplate,
  completeTemplate,
  formatTemplate,
  hoverTemplate,
  parse,
  type CheckOptions,
  type Completion,
  type Diagnostic,
} from "../src/index.ts";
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

const MAX_HEADER_BYTES = 8 * 1024;
const MAX_BODY_BYTES = 16 * 1024 * 1024;

/** Converts a `file:` URI to a resolved filesystem path, or `undefined` if invalid. */
const uriToFile = (uri: string): string | undefined => {
  if (!uri.startsWith("file:")) return undefined;
  try {
    return resolve(fileURLToPath(uri));
  } catch {
    return undefined;
  }
};

/** Splits a byte stream into messages framed by `Content-Length` headers in O(N) time. */
export const createMessageReader = (onMessage: (message: Message) => void) => {
  let chunks: Buffer[] = [];
  let buffered = 0;
  /** Remaining bytes of an oversized body to skip so subsequent messages stay framed. */
  let discardRemaining = 0;
  /** Parsed `Content-Length` of the message body currently being accumulated, or `undefined` when reading headers. */
  let expectedLength: number | undefined;

  const compact = (): Buffer => {
    if (chunks.length === 0) return Buffer.alloc(0);
    if (chunks.length === 1) return chunks[0] ?? Buffer.alloc(0);
    const merged = Buffer.concat(chunks, buffered);
    chunks = [merged];
    return merged;
  };

  const reset = (rest?: Buffer): void => {
    if (rest !== undefined && rest.length > 0) {
      chunks = [rest];
      buffered = rest.length;
    } else {
      chunks = [];
      buffered = 0;
    }
  };

  return (incoming: Buffer): void => {
    let chunk = incoming;
    if (chunk.length === 0) return;
    if (discardRemaining > 0) {
      if (chunk.length <= discardRemaining) {
        discardRemaining -= chunk.length;
        return;
      }
      chunk = chunk.subarray(discardRemaining);
      discardRemaining = 0;
    }
    chunks.push(chunk);
    buffered += chunk.length;

    for (;;) {
      if (expectedLength !== undefined) {
        if (buffered < expectedLength) return;
        const buffer = compact();
        const body = buffer.subarray(0, expectedLength).toString("utf8");
        reset(buffer.subarray(expectedLength));
        expectedLength = undefined;
        let parsed: unknown;
        try {
          parsed = JSON.parse(body);
        } catch {
          continue;
        }
        const message = toMessage(parsed);
        if (message !== undefined) onMessage(message);
        continue;
      }

      const buffer = compact();
      const headerEnd = buffer.indexOf("\r\n\r\n");
      if (headerEnd === -1) {
        if (buffer.length > MAX_HEADER_BYTES) reset();
        return;
      }
      if (headerEnd > MAX_HEADER_BYTES) {
        reset(buffer.subarray(headerEnd + 4));
        continue;
      }
      const header = buffer.subarray(0, headerEnd).toString("ascii");
      const match = /(?:^|\r\n)Content-Length:[ \t]*(\d+)[ \t]*(?:\r\n|$)/i.exec(header);
      const start = headerEnd + 4;
      if (match === null) {
        reset(buffer.subarray(start));
        continue;
      }
      const length = Number(match[1]);
      if (!Number.isSafeInteger(length) || length < 0) {
        reset();
        return;
      }
      const rest = buffer.subarray(start);
      if (length > MAX_BODY_BYTES) {
        if (rest.length >= length) {
          reset(rest.subarray(length));
          continue;
        }
        discardRemaining = length - rest.length;
        reset();
        return;
      }
      expectedLength = length;
      reset(rest);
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

/**
 * Builds LSP quick-fix code actions for diagnostics in `file` on lines `from`..=`to` (0-based).
 * Unambiguous `fix` edits are preferred actions; `suggestion` guesses are non-preferred actions
 * for the user to choose.
 */
export const toLspCodeActions = (
  uri: string,
  text: string,
  diagnostics: readonly Diagnostic[],
  lines: { readonly from: number; readonly to: number },
  file?: string,
) =>
  diagnostics.flatMap((d) => {
    const { fix, suggestion } = d;
    const elsewhere = d.loc.file !== undefined && d.loc.file !== file;
    const line = d.loc.line - 1;
    if (elsewhere || line < lines.from || line > lines.to) return [];
    const action = (title: string, isPreferred: boolean, edit: unknown) => ({
      title,
      kind: "quickfix",
      diagnostics: [toLspDiagnostic(d, file)],
      isPreferred,
      edit: { changes: Object.fromEntries([[uri, [edit]]]) },
    });
    const actions = [];
    if (fix !== undefined) {
      actions.push(
        action(d.message, true, {
          range: { start: positionAt(text, fix.start), end: positionAt(text, fix.end) },
          newText: fix.text,
        }),
      );
    }
    if (suggestion !== undefined) {
      const start = { line: suggestion.loc.line - 1, character: suggestion.loc.column - 1 };
      actions.push(
        action(`Change to \`${suggestion.text}\``, false, {
          range: {
            start,
            end: { line: start.line, character: start.character + suggestion.length },
          },
          newText: suggestion.text,
        }),
      );
    }
    return actions;
  });

/** An LSP position: a 0-based line and a 0-based offset in UTF-16 code units within the line. */
type Position = { readonly line: number; readonly character: number };

/** Converts an LSP position to a UTF-16 offset in `text`, clamping out-of-range coordinates. */
export const offsetAt = (text: string, position: Position): number => {
  const targetLine = Math.max(0, position.line);
  const targetChar = Math.max(0, position.character);
  let start = 0;
  for (let line = 0; line < targetLine; line++) {
    const next = text.indexOf("\n", start);
    if (next === -1) return text.length;
    start = next + 1;
  }
  const nl = text.indexOf("\n", start);
  const end = nl === -1 ? text.length : nl > start && text[nl - 1] === "\r" ? nl - 1 : nl;
  return Math.min(start + targetChar, end);
};

/** Converts a UTF-16 offset in `text` to an LSP position. */
export const positionAt = (text: string, offset: number): Position => {
  const before = text.slice(0, offset);
  const lineStart = before.lastIndexOf("\n") + 1;
  return { line: before.split("\n").length - 1, character: offset - lineStart };
};

/** `CompletionItemKind` of the Language Server Protocol for each kind of suggestion. */
const COMPLETION_KINDS: Readonly<Record<Completion["kind"], number>> = {
  value: 5,
  filter: 3,
  keyword: 14,
  element: 7,
  component: 7,
  prop: 10,
};

export const toLspCompletion = (item: Completion) => ({
  label: item.label,
  kind: COMPLETION_KINDS[item.kind],
  detail: item.detail,
  documentation: item.documentation,
});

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
 * diagnostics for each open template, completes values, filters, and components, shows the
 * type of a value on hover, and formats a document. A template listed in a configuration file
 * is checked with its view type; any other template is only parsed.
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

  /** Files a loaded configuration depends on (config, schemas, messages, and shared files). */
  const watched = (path: string, views: readonly ResolvedView[]): string[] => [
    ...new Set([
      path,
      ...views.flatMap((v) => [
        ...(v.schemaPath === undefined ? [] : [v.schemaPath]),
        ...(v.messagesPath === undefined ? [] : [v.messagesPath]),
        ...v.sharedPaths,
      ]),
    ]),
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

  /**
   * The options a document is checked with. `shared` is true for a shared file, which is checked
   * on its own. `undefined` for a document no configuration lists.
   */
  const optionsOf = async (
    uri: string,
  ): Promise<
    { readonly file: string; readonly options: CheckOptions; readonly shared: boolean } | undefined
  > => {
    const file = uriToFile(uri);
    if (file === undefined) return undefined;
    const config = configPath ?? (await findConfig(file));
    if (config === undefined) return undefined;
    const views = await viewsOf(config);
    const view = views.find((v) => v.files.includes(file));
    if (view !== undefined) return { file, options: view.options, shared: false };
    const owner = views.find((v) => v.sharedPaths.includes(file));
    return owner === undefined ? undefined : { file, options: owner.options, shared: true };
  };

  const diagnose = async (uri: string, text: string): Promise<readonly Diagnostic[]> => {
    const found = await optionsOf(uri);
    if (found === undefined) return parse(text).diagnostics;
    const { file, options } = found;
    if (!found.shared) return checkTemplate(text, options).diagnostics;
    // A shared file is checked on its own, with the open text in place of the saved one.
    const shared = { ...options.shared, [file]: text };
    return checkShared(shared, options).diagnostics.filter((d) => d.loc.file === file);
  };

  /**
   * Resolves completion and hover options for a document, treating a shared file as a template
   * alongside the view's other shared files.
   */
  const editorOptions = async (uri: string): Promise<CheckOptions | undefined> => {
    const found = await optionsOf(uri);
    if (found === undefined || !found.shared) return found?.options;
    const others = Object.entries(found.options.shared ?? {}).filter(
      ([name]) => name !== found.file,
    );
    return { ...found.options, shared: Object.fromEntries(others), requiredComponents: [] };
  };

  /** Answers a request about a position of an open document. */
  const answer = (
    id: Message["id"],
    params: unknown,
    respond: (text: string, offset: number, options: CheckOptions) => unknown,
  ): void => {
    const doc = textDocument(params);
    const position = isRecord(params) ? params["position"] : undefined;
    const text = doc === undefined ? undefined : documents.get(doc.uri);
    if (
      doc === undefined ||
      text === undefined ||
      !isRecord(position) ||
      typeof position["line"] !== "number" ||
      typeof position["character"] !== "number"
    ) {
      send({ id, result: null });
      return;
    }
    const offset = offsetAt(text, { line: position["line"], character: position["character"] });
    editorOptions(doc.uri).then(
      (options) => {
        send({ id, result: options === undefined ? null : respond(text, offset, options) });
      },
      () => {
        send({ id, result: null });
      },
    );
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
            diagnostics: diagnostics.map((d) => toLspDiagnostic(d, uriToFile(uri))),
          },
        });
      },
      (error: unknown) => {
        if (shutdown) return;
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
            capabilities: {
              textDocumentSync: { openClose: true, change: 1 },
              completionProvider: { triggerCharacters: [".", "=", "|"] },
              hoverProvider: true,
              documentFormattingProvider: true,
              codeActionProvider: { codeActionKinds: ["quickfix"] },
            },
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
      case "textDocument/completion":
        answer(id, params, (text, offset, options) =>
          completeTemplate(text, offset, options).map(toLspCompletion),
        );
        return;
      case "textDocument/hover":
        answer(id, params, (text, offset, options) => {
          const hover = hoverTemplate(text, offset, options);
          if (hover === undefined) return null;
          const description = hover.description === undefined ? "" : `\n\n${hover.description}`;
          return {
            contents: { kind: "markdown", value: `\`${hover.name}\`: ${hover.type}${description}` },
            range: { start: positionAt(text, hover.start), end: positionAt(text, hover.end) },
          };
        });
        return;
      case "textDocument/codeAction": {
        const doc = textDocument(params);
        const text = doc === undefined ? undefined : documents.get(doc.uri);
        const range = isRecord(params) ? params["range"] : undefined;
        const start = isRecord(range) ? range["start"] : undefined;
        const end = isRecord(range) ? range["end"] : undefined;
        if (
          doc === undefined ||
          text === undefined ||
          !isRecord(start) ||
          !isRecord(end) ||
          typeof start["line"] !== "number" ||
          typeof end["line"] !== "number"
        ) {
          send({ id, result: [] });
          return;
        }
        const lines = { from: start["line"], to: end["line"] };
        const file = uriToFile(doc.uri);
        diagnose(doc.uri, text).then(
          (diagnostics) => {
            send({ id, result: toLspCodeActions(doc.uri, text, diagnostics, lines, file) });
          },
          () => {
            send({ id, result: [] });
          },
        );
        return;
      }
      case "textDocument/formatting": {
        const doc = textDocument(params);
        const text = doc === undefined ? undefined : documents.get(doc.uri);
        const formatted = text === undefined ? undefined : formatTemplate(text);
        // One edit replaces the whole document; no edit when nothing changes.
        send({
          id,
          result:
            text === undefined || formatted === undefined || formatted === text
              ? []
              : [
                  {
                    range: { start: { line: 0, character: 0 }, end: positionAt(text, text.length) },
                    newText: formatted,
                  },
                ],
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
  process.stdin.on("end", () => {
    // Set exitCode rather than calling process.exit so in-flight async responses flush first.
    process.exitCode = shutdown ? 0 : 1;
  });
};
