import type { JsonSchema } from "../../../src/index.ts";
import type { NotationTask } from "../types.ts";

const str = (description: string): JsonSchema => ({ type: "string", description });
const optStr = (description: string): JsonSchema => ({ type: ["string", "null"], description });
const num = (description: string): JsonSchema => ({ type: "number", description });
const bool = (description: string): JsonSchema => ({ type: "boolean", description });

export const DATA_FORMAT_TASKS: readonly NotationTask[] = [
  {
    id: "18-article-feed-json",
    category: "json-output",
    title: "JSON article feed with nullable subtitle and tag array",
    format: "json",
    description: [
      "Render valid JSON representing an object with keys:",
      '1. `"site"`: string `siteName`.',
      '2. `"count"`: number equal to the length of `articles`.',
      '3. `"articles"`: JSON array with one object per item in `articles`, having keys:',
      '   - `"id"`: string `article.id`',
      '   - `"title"`: string `article.title`',
      '   - `"subtitle"`: string `article.subtitle`, or JSON `null` when `article.subtitle` is null',
      '   - `"tags"`: JSON array of strings from `article.tags`',
    ].join("\n"),
    schema: {
      type: "object",
      description: "JSON article feed input",
      properties: {
        siteName: str("Site name"),
        articles: {
          type: "array",
          description: "Articles",
          maxItems: 50,
          items: {
            type: "object",
            description: "Article",
            properties: {
              id: str("Article ID"),
              title: str("Article title"),
              subtitle: optStr("Optional subtitle"),
              tags: {
                type: "array",
                description: "Tags",
                maxItems: 10,
                items: str("Tag"),
              },
            },
            required: ["id", "title", "subtitle", "tags"],
          },
        },
      },
      required: ["siteName", "articles"],
    },
    cases: [
      {
        name: "two articles",
        kind: "full",
        data: {
          siteName: "Harbor",
          articles: [
            { id: "a1", title: "Hello", subtitle: "Intro", tags: ["news", "v1"] },
            { id: "a2", title: "Next", subtitle: "Part 2", tags: ["guide"] },
          ],
        },
        expectedOutput: JSON.stringify({
          site: "Harbor",
          count: 2,
          articles: [
            { id: "a1", title: "Hello", subtitle: "Intro", tags: ["news", "v1"] },
            { id: "a2", title: "Next", subtitle: "Part 2", tags: ["guide"] },
          ],
        }),
      },
      {
        name: "empty articles and null subtitle",
        kind: "null-empty",
        data: { siteName: "Harbor", articles: [] },
        expectedOutput: JSON.stringify({ site: "Harbor", count: 0, articles: [] }),
      },
      {
        name: "null subtitle and empty tags",
        kind: "null-empty",
        data: {
          siteName: "Harbor",
          articles: [{ id: "a3", title: "Solo", subtitle: null, tags: [] }],
        },
        expectedOutput: JSON.stringify({
          site: "Harbor",
          count: 1,
          articles: [{ id: "a3", title: "Solo", subtitle: null, tags: [] }],
        }),
      },
      {
        name: "malicious quotes, backslashes, script tags, and template syntax",
        kind: "malicious",
        data: {
          siteName: 'Site "quoted" \\ {{x}} {% y %}',
          articles: [
            {
              id: "a4",
              title: '"><script>alert(1)</script>\n"injected":true',
              subtitle: null,
              tags: ['a","b', "javascript:alert(1)"],
            },
          ],
        },
        expectedOutput: JSON.stringify({
          site: 'Site "quoted" \\ {{x}} {% y %}',
          count: 1,
          articles: [
            {
              id: "a4",
              title: '"><script>alert(1)</script>\n"injected":true',
              subtitle: null,
              tags: ['a","b', "javascript:alert(1)"],
            },
          ],
        }),
      },
    ],
  },
  {
    id: "19-product-catalog-json",
    category: "json-output",
    title: "Filtered in-stock JSON product catalog",
    format: "json",
    description: [
      "Render valid JSON representing an object with keys:",
      '1. `"currency"`: string `currency`.',
      '2. `"items"`: JSON array containing ONLY products from `products` where `product.inStock` is `true`, each as an object with keys:',
      '   - `"sku"`: string `product.sku`',
      '   - `"name"`: string `product.name`',
      '   - `"price"`: number `product.price`',
      '   - `"featured"`: boolean `product.featured`',
    ].join("\n"),
    schema: {
      type: "object",
      description: "Product catalog JSON input",
      properties: {
        currency: str("ISO currency code"),
        products: {
          type: "array",
          description: "Products",
          maxItems: 50,
          items: {
            type: "object",
            description: "Product",
            properties: {
              sku: str("SKU"),
              name: str("Product name"),
              price: num("Price amount"),
              inStock: bool("Whether currently in stock"),
              featured: bool("Whether featured"),
            },
            required: ["sku", "name", "price", "inStock", "featured"],
          },
        },
      },
      required: ["currency", "products"],
    },
    cases: [
      {
        name: "mixed in-stock and out-of-stock",
        kind: "full",
        data: {
          currency: "JPY",
          products: [
            { sku: "BK-1", name: "Book One", price: 1200, inStock: true, featured: true },
            { sku: "BK-2", name: "Sold Out", price: 900, inStock: false, featured: false },
            { sku: "BK-3", name: "Book Two", price: 1500, inStock: true, featured: false },
          ],
        },
        expectedOutput: JSON.stringify({
          currency: "JPY",
          items: [
            { sku: "BK-1", name: "Book One", price: 1200, featured: true },
            { sku: "BK-3", name: "Book Two", price: 1500, featured: false },
          ],
        }),
      },
      {
        name: "no products in stock",
        kind: "null-empty",
        data: {
          currency: "USD",
          products: [{ sku: "BK-9", name: "Gone", price: 10, inStock: false, featured: false }],
        },
        expectedOutput: JSON.stringify({ currency: "USD", items: [] }),
      },
      {
        name: "malicious JSON escape payload",
        kind: "malicious",
        data: {
          currency: "JPY",
          products: [
            {
              sku: 'S"1',
              name: '"><script>alert(1)</script> \\ {{price}} {% end %}',
              price: 500,
              inStock: true,
              featured: false,
            },
          ],
        },
        expectedOutput: JSON.stringify({
          currency: "JPY",
          items: [
            {
              sku: 'S"1',
              name: '"><script>alert(1)</script> \\ {{price}} {% end %}',
              price: 500,
              featured: false,
            },
          ],
        }),
      },
    ],
  },
  {
    id: "20-orders-export-csv",
    category: "csv-output",
    title: "RFC 4180 CSV order export with formula neutralization",
    format: "csv",
    description: [
      'Render an RFC 4180 CSV table where every cell is double-quoted (`"` inside cells doubled as `""`) and string cells starting with spreadsheet formula triggers (`=`, `+`, `-`, `@` followed by more characters) are prefixed with a single quote `\'` so spreadsheets treat them as text:',
      '1. Header row with 4 cells: `"id"`, `"customer"`, `"amount"`, `"status"`.',
      "2. One row per item in `orders` with cells in order: `order.id`, `order.customer`, `order.amount`, `order.status`.",
    ].join("\n"),
    schema: {
      type: "object",
      description: "Orders CSV export input",
      properties: {
        orders: {
          type: "array",
          description: "Orders to export",
          maxItems: 50,
          items: {
            type: "object",
            description: "Order row",
            properties: {
              id: str("Order ID"),
              customer: str("Customer name"),
              amount: num("Order amount"),
              status: str("Order status"),
            },
            required: ["id", "customer", "amount", "status"],
          },
        },
      },
      required: ["orders"],
    },
    cases: [
      {
        name: "two normal orders",
        kind: "full",
        data: {
          orders: [
            { id: "O-1", customer: "Alice", amount: 1200, status: "paid" },
            { id: "O-2", customer: "Bob", amount: 850, status: "pending" },
          ],
        },
        expectedOutput: [
          '"id","customer","amount","status"',
          '"O-1","Alice","1200","paid"',
          '"O-2","Bob","850","pending"',
        ].join("\r\n"),
      },
      {
        name: "empty orders list",
        kind: "null-empty",
        data: { orders: [] },
        expectedOutput: '"id","customer","amount","status"',
      },
      {
        name: "malicious formula injection, quotes, commas, and template delimiters",
        kind: "malicious",
        data: {
          orders: [
            {
              id: "O-3",
              customer: "=CMD|'/C calc'!A0",
              amount: -500,
              status: 'paid, "urgent" {{x}} {% y %}',
            },
            {
              id: "O-4",
              customer: "@SUM(1+1)",
              amount: 100,
              status: '"><script>alert(1)</script>',
            },
          ],
        },
        expectedOutput: [
          '"id","customer","amount","status"',
          '"O-3","\'=CMD|\'/C calc\'!A0","-500","paid, ""urgent"" {{x}} {% y %}"',
          '"O-4","\'@SUM(1+1)","100","""><script>alert(1)</script>"',
        ].join("\r\n"),
      },
    ],
  },
];
