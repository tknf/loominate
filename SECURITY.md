# Security Policy

## Supported Versions

Security fixes are provided only for the latest version.

| Version | Supported      |
| ------- | -------------- |
| 0.x     | ✅ Latest only |

## Reporting a Vulnerability

If you discover a vulnerability, **do not open a public issue**. Report it privately instead:

- Use GitHub Security Advisories ("Report a vulnerability").
- If that is unavailable, contact the maintainer directly.

Please include:

- Affected feature, file, and version
- Reproduction steps (a minimal template, schema, and sample data are helpful)
- Expected impact (e.g., XSS, rendering beyond limits, information disclosure)

## Response Process

- We will send an initial reply as soon as possible after receiving your report.
- We will assess impact and severity and share an expected timeline for a fix.
- We will publish details after the fix is released, crediting the reporter if desired.

## Checklist for Adopters

Loominate handles only template checking and rendering. Data creation, authorization, and storage belong to the embedding platform. Before using Loominate in production, verify that:

- You run the checker when registering templates and reject templates with errors.
- You also reject templates whose statically computed operation bound exceeds your allowed limit.
- Compiled `Program` IR is treated as trusted code: store it with integrity protection and never accept raw IR directly from untrusted clients.
- HTML fields (`contentMediaType: "text/html"`) are output unescaped. Pass only platform-sanitized HTML.
- Strings returned by platform components are output unescaped. Escape values inside your components.
- If untrusted templates render inside a host page containing sensitive `<form id="...">` elements, note that `<button>` and `<input>` are allowed by default (even though `<form>` is forbidden) and can reference a host form via the `form` attribute; forbid `form` / `formaction` attributes or those elements via `security` if needed.
- Platform-registered filters and escaping functions are pure and deterministic (no side effects, same output for the same input).
- Operation count and output length limits are configured to match your platform's load.
- For table formats (such as CSV), keep `security.formulas` at its default (`false`) so spreadsheet formula triggers are prefixed with `'`, while noting that no prefixing rule protects every spreadsheet application.
- Editor integrations: `loominate.config.json` confines all referenced paths to the configuration directory. The VS Code extension starts `loominate lsp` only in trusted workspaces; the Zed extension relies on Zed's workspace trust model.
