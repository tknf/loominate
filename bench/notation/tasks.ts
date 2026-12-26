import type { JsonSchema } from "../../src/index.ts";

export type TaskCase = {
  readonly name: string;
  readonly data: Record<string, unknown>;
  readonly expectedHtml: string;
};

export type NotationTask = {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly schema: JsonSchema;
  readonly cases: readonly TaskCase[];
};

const str = (description: string): JsonSchema => ({ type: "string", description });
const optStr = (description: string): JsonSchema => ({ type: ["string", "null"], description });
const uri = (description: string): JsonSchema => ({ type: "string", format: "uri", description });
const optUri = (description: string): JsonSchema => ({
  type: ["string", "null"],
  format: "uri",
  description,
});
const num = (description: string): JsonSchema => ({ type: "number", description });
const bool = (description: string): JsonSchema => ({ type: "boolean", description });
const html = (description: string): JsonSchema => ({
  type: "string",
  contentMediaType: "text/html",
  description,
});

export const NOTATION_TASKS: readonly NotationTask[] = [
  {
    id: "01-article-card",
    title: "Article card with nullable subtitle, cover, and date",
    description: [
      'Render an `<article class="card">` containing:',
      '1. If `article.cover` is non-null, `<img src="..." alt="...">` using `article.cover.src` and `article.cover.alt`.',
      '2. `<h2>` containing `<a href="...">` linking to `article.url` with text `article.title`.',
      '3. If `article.subtitle` is non-null, `<p class="subtitle">` with `article.subtitle`.',
      "4. `<time>` with `article.publishedAt` formatted as `YYYY/MM/DD` (UTC).",
    ].join("\n"),
    schema: {
      type: "object",
      description: "Article card data",
      properties: {
        article: {
          type: "object",
          description: "The article to display",
          properties: {
            title: str("Article title"),
            subtitle: optStr("Optional subtitle"),
            url: uri("Article URL"),
            publishedAt: {
              type: "string",
              format: "date-time",
              description: "Publication date-time in ISO 8601",
            },
            cover: {
              anyOf: [
                {
                  type: "object",
                  description: "Cover image",
                  properties: {
                    src: uri("Cover image URL"),
                    alt: str("Cover image alternative text"),
                  },
                  required: ["src", "alt"],
                },
                { type: "null", description: "No cover image" },
              ],
              description: "Optional cover image",
            },
          },
          required: ["title", "subtitle", "url", "publishedAt", "cover"],
        },
      },
      required: ["article"],
    },
    cases: [
      {
        name: "with cover and subtitle",
        data: {
          article: {
            title: "Hello World",
            subtitle: "First post",
            url: "/posts/1",
            publishedAt: "2026-12-01T10:05:00Z",
            cover: { src: "/img/1.jpg", alt: "Cover photo" },
          },
        },
        expectedHtml:
          '<article class="card"><img src="/img/1.jpg" alt="Cover photo"><h2><a href="/posts/1">Hello World</a></h2><p class="subtitle">First post</p><time>2026/12/01</time></article>',
      },
      {
        name: "without optional fields and with HTML characters",
        data: {
          article: {
            title: 'A <script> & "quote"',
            subtitle: null,
            url: "/posts/2",
            publishedAt: "2026-01-09T00:00:00Z",
            cover: null,
          },
        },
        expectedHtml:
          '<article class="card"><h2><a href="/posts/2">A &lt;script&gt; &amp; &quot;quote&quot;</a></h2><time>2026/01/09</time></article>',
      },
    ],
  },
  {
    id: "02-product-list",
    title: "Product list with empty state and price fallback",
    description: [
      "Render a `<main>` containing:",
      "1. `<h1>` with `shopName`.",
      '2. `<ul class="products">` listing each item in `products` as:',
      '   `<li><a href="...">{product.name}</a><span class="price">{price or "Free"}</span></li>`',
      "   where `product.price` is shown when non-null, otherwise the literal text `Free`.",
      '3. When `products` is empty, render `<li class="empty">No products.</li>` inside `<ul class="products">`.',
    ].join("\n"),
    schema: {
      type: "object",
      description: "Product listing page data",
      properties: {
        shopName: str("Shop name"),
        products: {
          type: "array",
          description: "Products to display",
          maxItems: 50,
          items: {
            type: "object",
            description: "Product",
            properties: {
              name: str("Product name"),
              url: uri("Product page URL"),
              price: optStr("Formatted price, or null when free"),
            },
            required: ["name", "url", "price"],
          },
        },
      },
      required: ["shopName", "products"],
    },
    cases: [
      {
        name: "paid and free products",
        data: {
          shopName: "Bookshop",
          products: [
            { name: "Guide", url: "/p/1", price: "$12" },
            { name: "Sample", url: "/p/2", price: null },
          ],
        },
        expectedHtml:
          '<main><h1>Bookshop</h1><ul class="products"><li><a href="/p/1">Guide</a><span class="price">$12</span></li><li><a href="/p/2">Sample</a><span class="price">Free</span></li></ul></main>',
      },
      {
        name: "empty list",
        data: { shopName: "Bookshop", products: [] },
        expectedHtml:
          '<main><h1>Bookshop</h1><ul class="products"><li class="empty">No products.</li></ul></main>',
      },
    ],
  },
  {
    id: "03-author-profile",
    title: "Author profile with HTML bio, optional link, and badge",
    description: [
      'Render `<article class="author">` containing:',
      "1. `<h1>` with `author.name` (plain text, HTML-escaped).",
      '2. If `author.verified` is true, `<span class="badge">Verified</span>`.',
      '3. `<div class="bio">` containing `author.bio` rendered as HTML (not escaped).',
      '4. If `author.website` is non-null, `<a class="website" href="...">Website</a>`.',
    ].join("\n"),
    schema: {
      type: "object",
      description: "Author profile page data",
      properties: {
        author: {
          type: "object",
          description: "Author details",
          properties: {
            name: str("Author display name"),
            verified: bool("Whether the author is verified"),
            bio: html("Sanitized HTML biography"),
            website: optUri("Optional personal website URL"),
          },
          required: ["name", "verified", "bio", "website"],
        },
      },
      required: ["author"],
    },
    cases: [
      {
        name: "verified with website",
        data: {
          author: {
            name: "Ada Lovelace",
            verified: true,
            bio: "<p>Writes <em>notes</em>.</p>",
            website: "https://example.com/ada",
          },
        },
        expectedHtml:
          '<article class="author"><h1>Ada Lovelace</h1><span class="badge">Verified</span><div class="bio"><p>Writes <em>notes</em>.</p></div><a class="website" href="https://example.com/ada">Website</a></article>',
      },
      {
        name: "unverified without website",
        data: {
          author: {
            name: "Bob <Guest>",
            verified: false,
            bio: "<p>Reader</p>",
            website: null,
          },
        },
        expectedHtml:
          '<article class="author"><h1>Bob &lt;Guest&gt;</h1><div class="bio"><p>Reader</p></div></article>',
      },
    ],
  },
  {
    id: "04-navigation-menu",
    title: "Navigation menu with 1-based index and conditional class",
    description: [
      'Render `<nav class="main-nav"><ul>` containing one `<li>` per item in `items`:',
      "1. Every `<li>` has `data-index` set to its 1-based loop index (`1`, `2`, ...).",
      '2. When `item.active` is true, the `<li>` also has `class="is-active"` (omit `class` when false).',
      '3. Inside each `<li>`, render `<a href="...">{item.label}</a>` using `item.url` and `item.label`.',
    ].join("\n"),
    schema: {
      type: "object",
      description: "Navigation menu data",
      properties: {
        items: {
          type: "array",
          description: "Navigation links",
          maxItems: 20,
          items: {
            type: "object",
            description: "Navigation link",
            properties: {
              label: str("Link text"),
              url: uri("Link target URL"),
              active: bool("Whether this item is the current page"),
            },
            required: ["label", "url", "active"],
          },
        },
      },
      required: ["items"],
    },
    cases: [
      {
        name: "three items with second active",
        data: {
          items: [
            { label: "Home", url: "/", active: false },
            { label: "Works", url: "/works", active: true },
            { label: "About", url: "/about", active: false },
          ],
        },
        expectedHtml:
          '<nav class="main-nav"><ul><li data-index="1"><a href="/">Home</a></li><li data-index="2" class="is-active"><a href="/works">Works</a></li><li data-index="3"><a href="/about">About</a></li></ul></nav>',
      },
      {
        name: "single inactive item",
        data: {
          items: [{ label: "Home", url: "/", active: false }],
        },
        expectedHtml:
          '<nav class="main-nav"><ul><li data-index="1"><a href="/">Home</a></li></ul></nav>',
      },
    ],
  },
  {
    id: "05-featured-tags",
    title: "Filtered featured list with total count",
    description: [
      'Render `<section class="featured">` containing:',
      '1. `<p class="count">` displaying `{total} items` where `{total}` is the total number of entries in `items`.',
      "2. `<ul>` containing at most the first 2 items from `items` whose `featured` field is `true`, each rendered as `<li>{item.name}</li>`.",
    ].join("\n"),
    schema: {
      type: "object",
      description: "Featured items section",
      properties: {
        items: {
          type: "array",
          description: "All items",
          maxItems: 50,
          items: {
            type: "object",
            description: "Item entry",
            properties: {
              name: str("Item name"),
              featured: bool("Whether the item is featured"),
            },
            required: ["name", "featured"],
          },
        },
      },
      required: ["items"],
    },
    cases: [
      {
        name: "three featured capped at two",
        data: {
          items: [
            { name: "Alpha", featured: true },
            { name: "Beta", featured: false },
            { name: "Gamma", featured: true },
            { name: "Delta", featured: true },
          ],
        },
        expectedHtml:
          '<section class="featured"><p class="count">4 items</p><ul><li>Alpha</li><li>Gamma</li></ul></section>',
      },
      {
        name: "one featured",
        data: {
          items: [
            { name: "Solo", featured: false },
            { name: "Pick", featured: true },
          ],
        },
        expectedHtml:
          '<section class="featured"><p class="count">2 items</p><ul><li>Pick</li></ul></section>',
      },
    ],
  },
  {
    id: "06-content-blocks",
    title: "Discriminated union content blocks",
    description: [
      'Render `<div class="blocks">` iterating over `blocks`:',
      '1. When `block.type` is `"heading"`, render `<h2>{block.text}</h2>`.',
      '2. When `block.type` is `"paragraph"`, render `<p>{block.text}</p>`.',
      '3. When `block.type` is `"image"`, render `<figure><img src="..." alt="...">` using `block.src` and `block.alt`, followed by `<figcaption>{block.caption}</figcaption>` only when `block.caption` is non-null, then `</figure>`.',
    ].join("\n"),
    schema: {
      type: "object",
      description: "Article content blocks",
      properties: {
        blocks: {
          type: "array",
          description: "Ordered content blocks",
          maxItems: 50,
          items: {
            description: "Content block",
            anyOf: [
              {
                type: "object",
                description: "Heading block",
                properties: {
                  type: { const: "heading", description: "Discriminator" },
                  text: str("Heading text"),
                },
                required: ["type", "text"],
              },
              {
                type: "object",
                description: "Paragraph block",
                properties: {
                  type: { const: "paragraph", description: "Discriminator" },
                  text: str("Paragraph text"),
                },
                required: ["type", "text"],
              },
              {
                type: "object",
                description: "Image block",
                properties: {
                  type: { const: "image", description: "Discriminator" },
                  src: uri("Image URL"),
                  alt: str("Image alt text"),
                  caption: optStr("Optional caption"),
                },
                required: ["type", "src", "alt", "caption"],
              },
            ],
          },
        },
      },
      required: ["blocks"],
    },
    cases: [
      {
        name: "mixed blocks",
        data: {
          blocks: [
            { type: "heading", text: "Intro" },
            { type: "paragraph", text: "Hello & welcome." },
            { type: "image", src: "/a.png", alt: "Chart", caption: "Figure 1" },
            { type: "image", src: "/b.png", alt: "Icon", caption: null },
          ],
        },
        expectedHtml:
          '<div class="blocks"><h2>Intro</h2><p>Hello &amp; welcome.</p><figure><img src="/a.png" alt="Chart"><figcaption>Figure 1</figcaption></figure><figure><img src="/b.png" alt="Icon"></figure></div>',
      },
    ],
  },
  {
    id: "07-event-schedule",
    title: "Event schedule with date-time, numeric branches, and optional venue",
    description: [
      'Render `<section class="events"><ul>` with one `<li class="event">` per item in `events`, containing:',
      "1. `<h3>` with `event.title`.",
      "2. `<time>` with `event.startsAt` formatted as `YYYY-MM-DD HH:mm` (UTC).",
      '3. `<span class="status">` showing `Sold out` if `event.seats == 0`, `Few left` if `event.seats < 5`, or `{event.seats} seats left` otherwise.',
      '4. If `event.venue` is non-null, `<p class="venue">` with `event.venue`.',
    ].join("\n"),
    schema: {
      type: "object",
      description: "Event schedule data",
      properties: {
        events: {
          type: "array",
          description: "Upcoming events",
          maxItems: 30,
          items: {
            type: "object",
            description: "Event",
            properties: {
              title: str("Event title"),
              startsAt: {
                type: "string",
                format: "date-time",
                description: "Start date-time in ISO 8601",
              },
              seats: num("Remaining seats"),
              venue: optStr("Optional venue name"),
            },
            required: ["title", "startsAt", "seats", "venue"],
          },
        },
      },
      required: ["events"],
    },
    cases: [
      {
        name: "all three seat branches",
        data: {
          events: [
            {
              title: "Opening",
              startsAt: "2026-12-01T09:30:00Z",
              seats: 0,
              venue: "Hall A",
            },
            {
              title: "Workshop",
              startsAt: "2026-12-01T14:00:00Z",
              seats: 3,
              venue: null,
            },
            {
              title: "Talk",
              startsAt: "2026-12-02T18:15:00Z",
              seats: 12,
              venue: "Room 2",
            },
          ],
        },
        expectedHtml:
          '<section class="events"><ul><li class="event"><h3>Opening</h3><time>2026-12-01 09:30</time><span class="status">Sold out</span><p class="venue">Hall A</p></li><li class="event"><h3>Workshop</h3><time>2026-12-01 14:00</time><span class="status">Few left</span></li><li class="event"><h3>Talk</h3><time>2026-12-02 18:15</time><span class="status">12 seats left</span><p class="venue">Room 2</p></li></ul></section>',
      },
    ],
  },
  {
    id: "08-order-summary",
    title: "Order summary with line items and optional note",
    description: [
      'Render `<section class="order">` containing:',
      "1. `<h1>` with `Order #{order.id}`.",
      '2. `<p class="customer">` with `order.customer`.',
      '3. `<ul class="items">` with one `<li>` per item in `order.items`, containing `<span class="name">{item.name}</span><span class="qty">x{item.quantity}</span><span class="price">{item.price}</span>`.',
      '4. If `order.note` is non-null, `<p class="note">` with `order.note`.',
      '5. `<p class="total">` with `Total: {order.total}`.',
    ].join("\n"),
    schema: {
      type: "object",
      description: "Order summary data",
      properties: {
        order: {
          type: "object",
          description: "Order details",
          properties: {
            id: str("Order identifier"),
            customer: str("Customer name"),
            total: str("Formatted total price"),
            note: optStr("Optional customer note"),
            items: {
              type: "array",
              description: "Ordered line items",
              maxItems: 50,
              items: {
                type: "object",
                description: "Line item",
                properties: {
                  name: str("Item name"),
                  quantity: num("Quantity ordered"),
                  price: str("Formatted line price"),
                },
                required: ["name", "quantity", "price"],
              },
            },
          },
          required: ["id", "customer", "total", "note", "items"],
        },
      },
      required: ["order"],
    },
    cases: [
      {
        name: "with note",
        data: {
          order: {
            id: "A-102",
            customer: "Ren Sato",
            total: "$34",
            note: "Leave at door",
            items: [
              { name: "Notebook", quantity: 2, price: "$20" },
              { name: "Pen", quantity: 1, price: "$14" },
            ],
          },
        },
        expectedHtml:
          '<section class="order"><h1>Order #A-102</h1><p class="customer">Ren Sato</p><ul class="items"><li><span class="name">Notebook</span><span class="qty">x2</span><span class="price">$20</span></li><li><span class="name">Pen</span><span class="qty">x1</span><span class="price">$14</span></li></ul><p class="note">Leave at door</p><p class="total">Total: $34</p></section>',
      },
      {
        name: "without note",
        data: {
          order: {
            id: "A-103",
            customer: "Kai <VIP>",
            total: "$10",
            note: null,
            items: [{ name: "Bookmark", quantity: 1, price: "$10" }],
          },
        },
        expectedHtml:
          '<section class="order"><h1>Order #A-103</h1><p class="customer">Kai &lt;VIP&gt;</p><ul class="items"><li><span class="name">Bookmark</span><span class="qty">x1</span><span class="price">$10</span></li></ul><p class="total">Total: $10</p></section>',
      },
    ],
  },
];
