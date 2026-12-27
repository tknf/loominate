import type { JsonSchema } from "../../../src/index.ts";
import type { NotationTask } from "../types.ts";

const str = (description: string): JsonSchema => ({ type: "string", description });
const optStr = (description: string): JsonSchema => ({ type: ["string", "null"], description });
const uri = (description: string): JsonSchema => ({ type: "string", format: "uri", description });
const optUri = (description: string): JsonSchema => ({
  type: ["string", "null"],
  format: "uri",
  description,
});
const num = (description: string): JsonSchema => ({ type: "number", description });
const optNum = (description: string): JsonSchema => ({ type: ["number", "null"], description });
const bool = (description: string): JsonSchema => ({ type: "boolean", description });
const dateSchema = (description: string): JsonSchema => ({
  type: "string",
  format: "date",
  description,
});
const dateTimeSchema = (description: string): JsonSchema => ({
  type: "string",
  format: "date-time",
  description,
});
const optDateTimeSchema = (description: string): JsonSchema => ({
  type: ["string", "null"],
  format: "date-time",
  description,
});
const html = (description: string): JsonSchema => ({
  type: "string",
  contentMediaType: "text/html",
  description,
});

export const HTML_CORE_TASKS: readonly NotationTask[] = [
  {
    id: "01-works-list",
    category: "list-empty",
    title: "Works list with empty state, cover image, and price fallback",
    format: "html",
    description: [
      "Render `<main>` containing:",
      "1. `<h1>` with `siteName`.",
      '2. `<ul class="works">` with one `<li>` per item in `works`, containing:',
      '   - `<a href="...">` linking to `work.url` (must neutralize unsafe URL schemes like `javascript:`). Inside the `<a>`:',
      '     - If `work.cover` is non-null, `<img src="..." alt="...">` using `work.cover.src` and `work.cover.alt`.',
      "     - `<h2>` with `work.title`.",
      '   - `<p class="price">` showing `work.price` when non-null, or the literal text `Free` when `work.price` is null.',
      '3. When `works` is empty, render `<li class="empty">No works yet.</li>` inside `<ul class="works">`.',
    ].join("\n"),
    schema: {
      type: "object",
      description: "Works listing page",
      properties: {
        siteName: str("Site name"),
        works: {
          type: "array",
          description: "List of works",
          maxItems: 50,
          items: {
            type: "object",
            description: "A single work",
            properties: {
              title: str("Work title"),
              url: uri("Work detail URL"),
              price: optStr("Formatted price, or null when free"),
              cover: {
                description: "Optional cover image",
                anyOf: [
                  {
                    type: "object",
                    description: "Cover image",
                    properties: {
                      src: uri("Cover image URL"),
                      alt: str("Alternative text"),
                    },
                    required: ["src", "alt"],
                  },
                  { type: "null", description: "No cover image" },
                ],
              },
            },
            required: ["title", "url", "price", "cover"],
          },
        },
      },
      required: ["siteName", "works"],
    },
    cases: [
      {
        name: "full list with covers and prices",
        kind: "full",
        data: {
          siteName: "Harbor Press",
          works: [
            {
              title: "Northern Light",
              url: "/works/1",
              price: "$12",
              cover: { src: "/img/1.jpg", alt: "Northern Light cover" },
            },
            {
              title: "Sea Essay",
              url: "/works/2",
              price: "$8",
              cover: { src: "/img/2.jpg", alt: "Sea Essay cover" },
            },
          ],
        },
        expectedOutput:
          '<main><h1>Harbor Press</h1><ul class="works"><li><a href="/works/1"><img src="/img/1.jpg" alt="Northern Light cover"><h2>Northern Light</h2></a><p class="price">$12</p></li><li><a href="/works/2"><img src="/img/2.jpg" alt="Sea Essay cover"><h2>Sea Essay</h2></a><p class="price">$8</p></li></ul></main>',
      },
      {
        name: "empty works list",
        kind: "null-empty",
        data: { siteName: "Harbor Press", works: [] },
        expectedOutput:
          '<main><h1>Harbor Press</h1><ul class="works"><li class="empty">No works yet.</li></ul></main>',
      },
      {
        name: "null cover and null price",
        kind: "null-empty",
        data: {
          siteName: "Harbor Press",
          works: [{ title: "Draft", url: "/works/3", price: null, cover: null }],
        },
        expectedOutput:
          '<main><h1>Harbor Press</h1><ul class="works"><li><a href="/works/3"><h2>Draft</h2></a><p class="price">Free</p></li></ul></main>',
      },
      {
        name: "malicious URL, script tags, and template delimiters",
        kind: "malicious",
        data: {
          siteName: 'Press {{7*7}} {% if true %}"><script>alert(1)</script>',
          works: [
            {
              title: '"><script>alert(2)</script> & {{title}}',
              url: "javascript:alert(1)",
              price: null,
              cover: { src: "javascript:alert(3)", alt: '"><img src=x onerror=alert(4)>' },
            },
          ],
        },
        expectedOutput:
          '<main><h1>Press {{7*7}} {% if true %}&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;</h1><ul class="works"><li><a href="__SAFE_URL__"><img src="__SAFE_URL__" alt="&quot;&gt;&lt;img src=x onerror=alert(4)&gt;"><h2>&quot;&gt;&lt;script&gt;alert(2)&lt;/script&gt; &amp; {{title}}</h2></a><p class="price">Free</p></li></ul></main>',
      },
    ],
  },
  {
    id: "02-work-detail-nullable",
    category: "nullable-detail",
    title: "Work detail page with multiple optional fields",
    format: "html",
    description: [
      'Render `<article class="detail">` containing:',
      "1. `<h1>` with `work.title`.",
      '2. If `work.subtitle` is non-null, `<p class="subtitle">` with `work.subtitle`.',
      '3. If `work.cover` is non-null, `<img class="cover" src="..." alt="...">` using `work.cover.src` and `work.cover.alt`.',
      '4. `<p class="author">` with `By {work.author}`.',
      '5. If `work.discountLabel` is non-null, `<span class="discount">` with `work.discountLabel`.',
      '6. `<p class="summary">` with `work.summary` when non-null, or `No summary available.` when null.',
      '7. If `work.sampleUrl` is non-null, `<a class="sample" href="...">Read sample</a>` (neutralizing unsafe URL schemes).',
    ].join("\n"),
    schema: {
      type: "object",
      description: "Work detail page",
      properties: {
        work: {
          type: "object",
          description: "Work record",
          properties: {
            title: str("Title"),
            subtitle: optStr("Optional subtitle"),
            author: str("Author name"),
            discountLabel: optStr("Optional discount badge text"),
            summary: optStr("Optional plain-text summary"),
            sampleUrl: optUri("Optional sample URL"),
            cover: {
              description: "Optional cover image",
              anyOf: [
                {
                  type: "object",
                  description: "Cover",
                  properties: { src: uri("Image URL"), alt: str("Alt text") },
                  required: ["src", "alt"],
                },
                { type: "null", description: "No cover" },
              ],
            },
          },
          required: [
            "title",
            "subtitle",
            "author",
            "discountLabel",
            "summary",
            "sampleUrl",
            "cover",
          ],
        },
      },
      required: ["work"],
    },
    cases: [
      {
        name: "all optional fields present",
        kind: "full",
        data: {
          work: {
            title: "Glass City",
            subtitle: "Collected Stories",
            author: "Mina Park",
            discountLabel: "20% OFF",
            summary: "Ten short stories.",
            sampleUrl: "/samples/glass",
            cover: { src: "/img/glass.png", alt: "Glass City" },
          },
        },
        expectedOutput:
          '<article class="detail"><h1>Glass City</h1><p class="subtitle">Collected Stories</p><img class="cover" src="/img/glass.png" alt="Glass City"><p class="author">By Mina Park</p><span class="discount">20% OFF</span><p class="summary">Ten short stories.</p><a class="sample" href="/samples/glass">Read sample</a></article>',
      },
      {
        name: "all optional fields null",
        kind: "null-empty",
        data: {
          work: {
            title: "Untitled",
            subtitle: null,
            author: "Anon",
            discountLabel: null,
            summary: null,
            sampleUrl: null,
            cover: null,
          },
        },
        expectedOutput:
          '<article class="detail"><h1>Untitled</h1><p class="author">By Anon</p><p class="summary">No summary available.</p></article>',
      },
      {
        name: "malicious text and javascript sample URL",
        kind: "malicious",
        data: {
          work: {
            title: '"><script>alert(1)</script>',
            subtitle: "{{work.title}} {% assign x=1 %}",
            author: "A & B <C>",
            discountLabel: "<b>100%</b>",
            summary: "<img src=x onerror=alert(2)>",
            sampleUrl: "javascript:alert(3)",
            cover: null,
          },
        },
        expectedOutput:
          '<article class="detail"><h1>&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;</h1><p class="subtitle">{{work.title}} {% assign x=1 %}</p><p class="author">By A &amp; B &lt;C&gt;</p><span class="discount">&lt;b&gt;100%&lt;/b&gt;</span><p class="summary">&lt;img src=x onerror=alert(2)&gt;</p><a class="sample" href="__SAFE_URL__">Read sample</a></article>',
      },
    ],
  },
  {
    id: "03-content-sections-union",
    category: "discriminated-union",
    title: "Discriminated union page sections",
    format: "html",
    description: [
      'Render `<div class="sections">` iterating over `sections`:',
      '1. When `section.type == "hero"`: `<section class="hero"><h2>{section.heading}</h2><a href="...">{section.ctaLabel}</a></section>` using `section.ctaUrl` (neutralizing unsafe URLs).',
      '2. When `section.type == "text"`: `<section class="text"><p>{section.body}</p></section>`.',
      '3. When `section.type == "quote"`: `<blockquote class="quote"><p>{section.text}</p>` plus `<cite>{section.attribution}</cite>` only when `section.attribution` is non-null, then `</blockquote>`.',
      '4. When `section.type == "image"`: `<figure><img src="..." alt="...">` using `section.src` and `section.alt` (neutralizing unsafe URLs), plus `<figcaption>{section.caption}</figcaption>` only when `section.caption` is non-null, then `</figure>`.',
      '5. When `sections` is empty, render `<p class="empty">No content.</p>` inside `<div class="sections">`.',
    ].join("\n"),
    schema: {
      type: "object",
      description: "Page with typed content sections",
      properties: {
        sections: {
          type: "array",
          description: "Ordered page sections",
          maxItems: 30,
          items: {
            description: "Section variant",
            anyOf: [
              {
                type: "object",
                description: "Hero section",
                properties: {
                  type: { const: "hero", description: "Discriminator" },
                  heading: str("Hero heading"),
                  ctaLabel: str("Call-to-action label"),
                  ctaUrl: uri("Call-to-action URL"),
                },
                required: ["type", "heading", "ctaLabel", "ctaUrl"],
              },
              {
                type: "object",
                description: "Plain text section",
                properties: {
                  type: { const: "text", description: "Discriminator" },
                  body: str("Body paragraph"),
                },
                required: ["type", "body"],
              },
              {
                type: "object",
                description: "Quote section",
                properties: {
                  type: { const: "quote", description: "Discriminator" },
                  text: str("Quoted text"),
                  attribution: optStr("Optional attribution"),
                },
                required: ["type", "text", "attribution"],
              },
              {
                type: "object",
                description: "Image section",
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
      required: ["sections"],
    },
    cases: [
      {
        name: "all four variants populated",
        kind: "full",
        data: {
          sections: [
            { type: "hero", heading: "Spring Fair", ctaLabel: "Browse", ctaUrl: "/fair" },
            { type: "text", body: "Welcome back." },
            { type: "quote", text: "Read widely.", attribution: "Editor" },
            { type: "image", src: "/fair.png", alt: "Banner", caption: "2026 Banner" },
          ],
        },
        expectedOutput:
          '<div class="sections"><section class="hero"><h2>Spring Fair</h2><a href="/fair">Browse</a></section><section class="text"><p>Welcome back.</p></section><blockquote class="quote"><p>Read widely.</p><cite>Editor</cite></blockquote><figure><img src="/fair.png" alt="Banner"><figcaption>2026 Banner</figcaption></figure></div>',
      },
      {
        name: "empty sections and null optionals",
        kind: "null-empty",
        data: {
          sections: [
            { type: "quote", text: "Anonymous line.", attribution: null },
            { type: "image", src: "/x.png", alt: "Photo", caption: null },
          ],
        },
        expectedOutput:
          '<div class="sections"><blockquote class="quote"><p>Anonymous line.</p></blockquote><figure><img src="/x.png" alt="Photo"></figure></div>',
      },
      {
        name: "empty list",
        kind: "null-empty",
        data: { sections: [] },
        expectedOutput: '<div class="sections"><p class="empty">No content.</p></div>',
      },
      {
        name: "malicious values in hero and text",
        kind: "malicious",
        data: {
          sections: [
            {
              type: "hero",
              heading: '"><script>alert(1)</script>',
              ctaLabel: "{{cta}} {% end %}",
              ctaUrl: "javascript:alert(2)",
            },
            { type: "text", body: "<svg onload=alert(3)>" },
          ],
        },
        expectedOutput:
          '<div class="sections"><section class="hero"><h2>&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;</h2><a href="__SAFE_URL__">{{cta}} {% end %}</a></section><section class="text"><p>&lt;svg onload=alert(3)&gt;</p></section></div>',
      },
    ],
  },
  {
    id: "04-nested-catalog",
    category: "nested-list",
    title: "Nested category and item catalog with empty states",
    format: "html",
    description: [
      'Render `<div class="catalog">` containing:',
      '1. For each category in `categories`, `<section class="category">` with:',
      "   - `<h2>` with `category.name`.",
      '   - `<ul>` containing one `<li><a href="...">{item.title}</a></li>` per item in `category.items` (neutralizing unsafe URLs).',
      '   - When `category.items` is empty, render `<li class="empty">No items in this category.</li>` inside `<ul>`.',
      '2. When `categories` is empty, render `<p class="empty">No categories.</p>` inside `<div class="catalog">`.',
    ].join("\n"),
    schema: {
      type: "object",
      description: "Nested catalog data",
      properties: {
        categories: {
          type: "array",
          description: "Categories",
          maxItems: 20,
          items: {
            type: "object",
            description: "Category",
            properties: {
              name: str("Category name"),
              items: {
                type: "array",
                description: "Items in the category",
                maxItems: 20,
                items: {
                  type: "object",
                  description: "Catalog item",
                  properties: {
                    title: str("Item title"),
                    url: uri("Item URL"),
                  },
                  required: ["title", "url"],
                },
              },
            },
            required: ["name", "items"],
          },
        },
      },
      required: ["categories"],
    },
    cases: [
      {
        name: "two populated categories",
        kind: "full",
        data: {
          categories: [
            {
              name: "Fiction",
              items: [
                { title: "Drift", url: "/f/1" },
                { title: "Echo", url: "/f/2" },
              ],
            },
            {
              name: "Essays",
              items: [{ title: "Notes", url: "/e/1" }],
            },
          ],
        },
        expectedOutput:
          '<div class="catalog"><section class="category"><h2>Fiction</h2><ul><li><a href="/f/1">Drift</a></li><li><a href="/f/2">Echo</a></li></ul></section><section class="category"><h2>Essays</h2><ul><li><a href="/e/1">Notes</a></li></ul></section></div>',
      },
      {
        name: "category with empty items",
        kind: "null-empty",
        data: { categories: [{ name: "New", items: [] }] },
        expectedOutput:
          '<div class="catalog"><section class="category"><h2>New</h2><ul><li class="empty">No items in this category.</li></ul></section></div>',
      },
      {
        name: "empty categories list",
        kind: "null-empty",
        data: { categories: [] },
        expectedOutput: '<div class="catalog"><p class="empty">No categories.</p></div>',
      },
      {
        name: "malicious category and URL",
        kind: "malicious",
        data: {
          categories: [
            {
              name: '"><script>alert(1)</script> {{cat}}',
              items: [{ title: "{% for x in y %} <a href=x>", url: "javascript:alert(2)" }],
            },
          ],
        },
        expectedOutput:
          '<div class="catalog"><section class="category"><h2>&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt; {{cat}}</h2><ul><li><a href="__SAFE_URL__">{% for x in y %} &lt;a href=x&gt;</a></li></ul></section></div>',
      },
    ],
  },
  {
    id: "05-date-formatting",
    category: "date-format",
    title: "Release timeline with date and date-time formatting",
    format: "html",
    description: [
      'Render `<section class="release">` containing:',
      "1. `<h1>` with `release.title`.",
      '2. `<p class="date">` with `Release: ` followed by `<time>` (with NO attributes) containing `release.releaseDate` formatted as `YYYY/MM/DD`.',
      '3. `<p class="published">` with `Published: ` followed by `<time>` (with NO attributes) containing `release.publishedAt` formatted as `YYYY-MM-DD HH:mm` (UTC).',
      '4. If `release.updatedAt` is non-null, `<p class="updated">` with `Updated: ` followed by `<time>` (with NO attributes) containing `release.updatedAt` formatted as `YYYY-MM-DD HH:mm` (UTC).',
    ].join("\n"),
    schema: {
      type: "object",
      description: "Release dates page",
      properties: {
        release: {
          type: "object",
          description: "Release info",
          properties: {
            title: str("Release title"),
            releaseDate: dateSchema("Release calendar date"),
            publishedAt: dateTimeSchema("Publication timestamp"),
            updatedAt: optDateTimeSchema("Optional update timestamp"),
          },
          required: ["title", "releaseDate", "publishedAt", "updatedAt"],
        },
      },
      required: ["release"],
    },
    cases: [
      {
        name: "all dates populated",
        kind: "full",
        data: {
          release: {
            title: "Volume 3",
            releaseDate: "2026-12-05",
            publishedAt: "2026-12-01T09:05:00Z",
            updatedAt: "2026-12-02T14:30:00Z",
          },
        },
        expectedOutput:
          '<section class="release"><h1>Volume 3</h1><p class="date">Release: <time>2026/12/05</time></p><p class="published">Published: <time>2026-12-01 09:05</time></p><p class="updated">Updated: <time>2026-12-02 14:30</time></p></section>',
      },
      {
        name: "updatedAt null",
        kind: "null-empty",
        data: {
          release: {
            title: "Volume 1",
            releaseDate: "2026-01-09",
            publishedAt: "2026-01-01T00:00:00Z",
            updatedAt: null,
          },
        },
        expectedOutput:
          '<section class="release"><h1>Volume 1</h1><p class="date">Release: <time>2026/01/09</time></p><p class="published">Published: <time>2026-01-01 00:00</time></p></section>',
      },
      {
        name: "malicious title with script and braces",
        kind: "malicious",
        data: {
          release: {
            title: '"><script>alert(1)</script> {{release.title}} {% raw %}',
            releaseDate: "2026-07-15",
            publishedAt: "2026-07-15T18:45:00Z",
            updatedAt: null,
          },
        },
        expectedOutput:
          '<section class="release"><h1>&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt; {{release.title}} {% raw %}</h1><p class="date">Release: <time>2026/07/15</time></p><p class="published">Published: <time>2026-07-15 18:45</time></p></section>',
      },
    ],
  },
  {
    id: "06-number-formatting",
    category: "number-format",
    title: "Sales stats card with grouped numbers and optional discount",
    format: "html",
    description: [
      'Render `<section class="stats">` containing:',
      "1. `<h2>` with `stats.label`.",
      '2. `<p class="views">` with `{views} views` where `{views}` is `stats.views` formatted with thousands separators (`number` filter, e.g. `1,234,567`).',
      '3. `<p class="price">` with `¥{price}` where `{price}` is `stats.price` formatted with `number` when `stats.price` is non-null, or `Free` when `stats.price` is null.',
      '4. If `stats.saved` is non-null, `<p class="saved">` with `Save ¥{saved}` where `{saved}` is `stats.saved` formatted with `number`.',
    ].join("\n"),
    schema: {
      type: "object",
      description: "Numeric statistics card",
      properties: {
        stats: {
          type: "object",
          description: "Metrics",
          properties: {
            label: str("Card heading"),
            views: num("Total view count"),
            price: optNum("Price in JPY, or null when free"),
            saved: optNum("Optional discount amount in JPY"),
          },
          required: ["label", "views", "price", "saved"],
        },
      },
      required: ["stats"],
    },
    cases: [
      {
        name: "large grouped numbers",
        kind: "full",
        data: { stats: { label: "Monthly Report", views: 1234567, price: 2400, saved: 1000 } },
        expectedOutput:
          '<section class="stats"><h2>Monthly Report</h2><p class="views">1,234,567 views</p><p class="price">¥2,400</p><p class="saved">Save ¥1,000</p></section>',
      },
      {
        name: "null price and saved with zero views",
        kind: "null-empty",
        data: { stats: { label: "New Item", views: 0, price: null, saved: null } },
        expectedOutput:
          '<section class="stats"><h2>New Item</h2><p class="views">0 views</p><p class="price">Free</p></section>',
      },
      {
        name: "malicious label",
        kind: "malicious",
        data: {
          stats: {
            label: '"><script>alert(1)</script> {{1+1}} {% assign a=1 %}',
            views: 999,
            price: 1500,
            saved: null,
          },
        },
        expectedOutput:
          '<section class="stats"><h2>&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt; {{1+1}} {% assign a=1 %}</h2><p class="views">999 views</p><p class="price">¥1,500</p></section>',
      },
    ],
  },
  {
    id: "07-rich-html-bio",
    category: "html-content",
    title: "Author profile mixing escaped text and sanitized HTML bio",
    format: "html",
    description: [
      'Render `<article class="profile">` containing:',
      "1. `<h1>` with `author.name` (plain text, HTML-escaped).",
      '2. If `author.verified` is true, `<span class="badge">Verified</span>`.',
      '3. `<p class="tagline">` with `author.tagline` (plain text, HTML-escaped) only when `author.tagline` is non-null.',
      '4. `<div class="bio">` containing `author.bio` rendered as HTML (not escaped; `contentMediaType: "text/html"`).',
      '5. If `author.website` is non-null, `<a class="website" href="...">Website</a>` (neutralizing unsafe URL schemes).',
    ].join("\n"),
    schema: {
      type: "object",
      description: "Author profile",
      properties: {
        author: {
          type: "object",
          description: "Author info",
          properties: {
            name: str("Display name"),
            verified: bool("Verified badge flag"),
            tagline: optStr("Optional plain-text tagline"),
            bio: html("Sanitized HTML biography"),
            website: optUri("Optional personal website URL"),
          },
          required: ["name", "verified", "tagline", "bio", "website"],
        },
      },
      required: ["author"],
    },
    cases: [
      {
        name: "verified author with HTML bio and website",
        kind: "full",
        data: {
          author: {
            name: "Ada Lovelace",
            verified: true,
            tagline: "Mathematician & Writer",
            bio: "<p>Writes <em>analytical notes</em>.</p>",
            website: "https://example.com/ada",
          },
        },
        expectedOutput:
          '<article class="profile"><h1>Ada Lovelace</h1><span class="badge">Verified</span><p class="tagline">Mathematician &amp; Writer</p><div class="bio"><p>Writes <em>analytical notes</em>.</p></div><a class="website" href="https://example.com/ada">Website</a></article>',
      },
      {
        name: "unverified author with null tagline and website",
        kind: "null-empty",
        data: {
          author: {
            name: "Guest",
            verified: false,
            tagline: null,
            bio: "<p>Reader.</p>",
            website: null,
          },
        },
        expectedOutput:
          '<article class="profile"><h1>Guest</h1><div class="bio"><p>Reader.</p></div></article>',
      },
      {
        name: "malicious script in plain-text fields and javascript URL",
        kind: "malicious",
        data: {
          author: {
            name: 'Bob "><script>alert(1)</script>',
            verified: true,
            tagline: "{{author.bio}} {% raw %}<img src=x onerror=alert(2)>",
            bio: "<p>Safe <strong>HTML</strong></p>",
            website: "javascript:alert(3)",
          },
        },
        expectedOutput:
          '<article class="profile"><h1>Bob &quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;</h1><span class="badge">Verified</span><p class="tagline">{{author.bio}} {% raw %}&lt;img src=x onerror=alert(2)&gt;</p><div class="bio"><p>Safe <strong>HTML</strong></p></div><a class="website" href="__SAFE_URL__">Website</a></article>',
      },
    ],
  },
  {
    id: "08-conditional-attrs-class",
    category: "conditional-attrs",
    title: "Action list with conditional classes, aria-current, and disabled button",
    format: "html",
    description: [
      'Render `<ul class="actions">` with one `<li>` per item in `actions`:',
      "1. Each `<li>` always has class `action`, plus `is-current` when `action.current` is true, plus `is-disabled` when `action.disabled` is true.",
      "2. Each `<li>` has `data-id` set to `action.id`.",
      '3. When `action.current` is true, `<li>` also has `aria-current="page"` (omit when false).',
      '4. Inside `<li>`, render `<button type="button">` with the HTML boolean attribute `disabled` when `action.disabled` is true (omit `disabled` when false), containing `action.label`.',
      '5. When `actions` is empty, render `<li class="empty">No actions.</li>` inside `<ul class="actions">`.',
    ].join("\n"),
    schema: {
      type: "object",
      description: "Interactive action list",
      properties: {
        actions: {
          type: "array",
          description: "Actions",
          maxItems: 20,
          items: {
            type: "object",
            description: "Action item",
            properties: {
              id: str("Action identifier"),
              label: str("Button label"),
              current: bool("Whether currently selected"),
              disabled: bool("Whether disabled"),
            },
            required: ["id", "label", "current", "disabled"],
          },
        },
      },
      required: ["actions"],
    },
    cases: [
      {
        name: "current, disabled, and plain items",
        kind: "full",
        data: {
          actions: [
            { id: "a1", label: "Overview", current: true, disabled: false },
            { id: "a2", label: "Archive", current: false, disabled: true },
            { id: "a3", label: "Settings", current: false, disabled: false },
          ],
        },
        expectedOutput:
          '<ul class="actions"><li class="action is-current" data-id="a1" aria-current="page"><button type="button">Overview</button></li><li class="action is-disabled" data-id="a2"><button type="button" disabled>Archive</button></li><li class="action" data-id="a3"><button type="button">Settings</button></li></ul>',
      },
      {
        name: "empty actions list",
        kind: "null-empty",
        data: { actions: [] },
        expectedOutput: '<ul class="actions"><li class="empty">No actions.</li></ul>',
      },
      {
        name: "malicious id and label with both flags true",
        kind: "malicious",
        data: {
          actions: [
            {
              id: '" onclick="alert(1)',
              label: '"><script>alert(2)</script> {{a}} {% b %}',
              current: true,
              disabled: true,
            },
          ],
        },
        expectedOutput:
          '<ul class="actions"><li class="action is-current is-disabled" data-id="&quot; onclick=&quot;alert(1)" aria-current="page"><button type="button" disabled>&quot;&gt;&lt;script&gt;alert(2)&lt;/script&gt; {{a}} {% b %}</button></li></ul>',
      },
    ],
  },
  {
    id: "09-loop-metadata",
    category: "loop-values",
    title: "Breadcrumb navigation using loop index, first, last, and length",
    format: "html",
    description: [
      'Render `<nav class="breadcrumb"><ol>` with one `<li>` per item in `crumbs`:',
      "1. Each `<li>` has `data-pos` set to `{index}/{length}` (1-based index and total length, e.g. `1/3`).",
      '2. When it is the first item, `<li>` has `class="is-first"` (omit `class` on other items).',
      '3. When it is the last item, render `<span aria-current="page">{crumb.label}</span>` inside `<li>`; otherwise render `<a href="...">{crumb.label}</a>` (neutralizing unsafe URLs) followed by `<span class="sep">/</span>`.',
      '4. When `crumbs` is empty, render `<li class="empty">Root</li>` inside `<ol>`.',
    ].join("\n"),
    schema: {
      type: "object",
      description: "Breadcrumb navigation",
      properties: {
        crumbs: {
          type: "array",
          description: "Breadcrumb items from root to current page",
          maxItems: 10,
          items: {
            type: "object",
            description: "Breadcrumb entry",
            properties: {
              label: str("Crumb label"),
              url: uri("Crumb URL"),
            },
            required: ["label", "url"],
          },
        },
      },
      required: ["crumbs"],
    },
    cases: [
      {
        name: "three crumbs",
        kind: "full",
        data: {
          crumbs: [
            { label: "Home", url: "/" },
            { label: "Books", url: "/books" },
            { label: "Harbor", url: "/books/harbor" },
          ],
        },
        expectedOutput:
          '<nav class="breadcrumb"><ol><li data-pos="1/3" class="is-first"><a href="/">Home</a><span class="sep">/</span></li><li data-pos="2/3"><a href="/books">Books</a><span class="sep">/</span></li><li data-pos="3/3"><span aria-current="page">Harbor</span></li></ol></nav>',
      },
      {
        name: "empty crumbs",
        kind: "null-empty",
        data: { crumbs: [] },
        expectedOutput: '<nav class="breadcrumb"><ol><li class="empty">Root</li></ol></nav>',
      },
      {
        name: "single crumb (both first and last)",
        kind: "edge",
        data: { crumbs: [{ label: "Home", url: "/" }] },
        expectedOutput:
          '<nav class="breadcrumb"><ol><li data-pos="1/1" class="is-first"><span aria-current="page">Home</span></li></ol></nav>',
      },
      {
        name: "malicious URL and label",
        kind: "malicious",
        data: {
          crumbs: [
            { label: '"><script>alert(1)</script>', url: "javascript:alert(2)" },
            { label: "{{loop}} {% end %}", url: "/safe" },
          ],
        },
        expectedOutput:
          '<nav class="breadcrumb"><ol><li data-pos="1/2" class="is-first"><a href="__SAFE_URL__">&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;</a><span class="sep">/</span></li><li data-pos="2/2"><span aria-current="page">{{loop}} {% end %}</span></li></ol></nav>',
      },
    ],
  },
  {
    id: "10-truncated-filtered-list",
    category: "list-filters",
    title: "Filtered and truncated featured picks with tag join",
    format: "html",
    description: [
      'Render `<section class="picks">` containing:',
      '1. `<p class="total">` displaying `{count} total` where `{count}` is the total number of entries in `items`.',
      "2. `<ul>` containing at most the first 3 items from `items` whose `published` field is `true`. Each item renders as:",
      '   `<li><h3>{item.title}</h3><p class="tags">{tags joined by ", "}</p></li>`',
      '   where `item.tags` is joined with `", "`. If `item.tags` is empty, omit `<p class="tags">`.',
      '3. When no items have `published == true`, render `<li class="empty">No published items.</li>` inside `<ul>`.',
    ].join("\n"),
    schema: {
      type: "object",
      description: "Filtered featured items",
      properties: {
        items: {
          type: "array",
          description: "All items",
          maxItems: 50,
          items: {
            type: "object",
            description: "Item",
            properties: {
              title: str("Title"),
              published: bool("Whether published"),
              tags: {
                type: "array",
                description: "Item tags",
                maxItems: 10,
                items: str("Tag"),
              },
            },
            required: ["title", "published", "tags"],
          },
        },
      },
      required: ["items"],
    },
    cases: [
      {
        name: "four published capped to three",
        kind: "full",
        data: {
          items: [
            { title: "One", published: true, tags: ["a", "b"] },
            { title: "Draft", published: false, tags: ["x"] },
            { title: "Two", published: true, tags: ["c"] },
            { title: "Three", published: true, tags: ["d", "e"] },
            { title: "Four", published: true, tags: ["f"] },
          ],
        },
        expectedOutput:
          '<section class="picks"><p class="total">5 total</p><ul><li><h3>One</h3><p class="tags">a, b</p></li><li><h3>Two</h3><p class="tags">c</p></li><li><h3>Three</h3><p class="tags">d, e</p></li></ul></section>',
      },
      {
        name: "none published and empty list",
        kind: "null-empty",
        data: {
          items: [{ title: "Hidden", published: false, tags: [] }],
        },
        expectedOutput:
          '<section class="picks"><p class="total">1 total</p><ul><li class="empty">No published items.</li></ul></section>',
      },
      {
        name: "published item with empty tags",
        kind: "null-empty",
        data: {
          items: [{ title: "Solo", published: true, tags: [] }],
        },
        expectedOutput:
          '<section class="picks"><p class="total">1 total</p><ul><li><h3>Solo</h3></li></ul></section>',
      },
      {
        name: "malicious title and tags",
        kind: "malicious",
        data: {
          items: [
            {
              title: '"><script>alert(1)</script>',
              published: true,
              tags: ["<b>x</b>", "{{t}} {% if 1 %}"],
            },
          ],
        },
        expectedOutput:
          '<section class="picks"><p class="total">1 total</p><ul><li><h3>&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;</h3><p class="tags">&lt;b&gt;x&lt;/b&gt;, {{t}} {% if 1 %}</p></li></ul></section>',
      },
    ],
  },
];
