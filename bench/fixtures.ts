import type { PlatformComponent } from "../src/index.ts";
import type { PlatformRenderer } from "../src/index.ts";
import type { JsonSchema } from "../src/index.ts";

/** Page types for the fictional bookstore platform used in the PoC. */
export type PageFixture = {
  readonly schema: JsonSchema;
  readonly data: unknown;
  readonly requiredComponents: readonly string[];
};

type Site = {
  readonly name: string;
  readonly url: string;
  readonly legalUrl: string;
  readonly menu: readonly { readonly label: string; readonly url: string }[];
};
type Settings = { readonly layout: string; readonly showPrices: boolean };
type Cover = { readonly src: string; readonly alt: string } | null;

/** Data for the works list page. Matches the data schema (`listPage.schema`). */
export type ListData = {
  readonly site: Site;
  readonly settings: Settings;
  readonly works: readonly {
    readonly id: string;
    readonly title: string;
    readonly url: string;
    readonly cover: Cover;
    readonly price: string | null;
    readonly summary: string;
  }[];
};

/** Data for the work detail page. */
export type DetailData = {
  readonly site: Site;
  readonly settings: Settings;
  readonly work: {
    readonly id: string;
    readonly title: string;
    readonly subtitle: string | null;
    readonly cover: Cover;
    readonly authors: readonly { readonly name: string; readonly url: string }[];
    readonly releaseDate: string;
    readonly price: string | null;
    readonly description: string;
    readonly related: readonly {
      readonly url: string;
      readonly title: string;
      readonly cover: Cover;
    }[];
  };
};

type CardWork = {
  readonly url: string;
  readonly title: string;
  readonly cover: Cover;
  readonly price: string | null;
};

/** Data for the top page. */
export type TopData = {
  readonly site: Site;
  readonly settings: Settings;
  readonly pickup: { readonly title: string; readonly works: readonly CardWork[] } | null;
  readonly sections: readonly {
    readonly title: string;
    readonly url: string;
    readonly works: readonly CardWork[];
  }[];
  readonly news: readonly { readonly date: string; readonly title: string; readonly url: string }[];
};

const str = (description: string): JsonSchema => ({ type: "string", description });
const uri = (description: string): JsonSchema => ({ type: "string", format: "uri", description });
const html = (description: string): JsonSchema => ({
  type: "string",
  contentMediaType: "text/html",
  description,
});
const nullableStr = (description: string): JsonSchema => ({
  type: ["string", "null"],
  description,
});
const coverSchema: JsonSchema = {
  type: ["object", "null"],
  description: "Cover image; null if not set",
  properties: { src: uri("Image URL"), alt: str("Alternative text for the image") },
  required: ["src", "alt"],
};

const siteSchema: JsonSchema = {
  type: "object",
  description: "Site information, shared across all pages",
  properties: {
    name: str("Site name"),
    url: uri("Top page URL"),
    legalUrl: uri("URL of the legal notice page"),
    menu: {
      type: "array",
      maxItems: 10,
      description: "Header menu items",
      items: {
        type: "object",
        description: "Menu item",
        properties: { label: str("Display label of the item"), url: uri("Link URL of the item") },
        required: ["label", "url"],
      },
    },
  },
  required: ["name", "url", "legalUrl", "menu"],
};

const settingsSchema: JsonSchema = {
  type: "object",
  description: "Site settings selected by the platform user, shared across all pages",
  properties: {
    layout: str("Class name for the works layout: grid or list"),
    showPrices: { type: "boolean", description: "Whether to show prices in the works list" },
  },
  required: ["layout", "showPrices"],
};

export const platformComponents: Readonly<Record<string, PlatformComponent>> = {
  PurchaseForm: { props: ["work"] },
};

export const platformRenderers: Readonly<Record<string, PlatformRenderer>> = {
  PurchaseForm: (props) =>
    `<form method="post" action="/purchase"><input type="hidden" name="work" value="${String(props["work"])}"><button>Purchase</button></form>`,
};

export const COMMON = ["site", "settings"] as const;

const settings = { layout: "grid", showPrices: true };

const site = {
  name: "Example Books",
  url: "https://example.com/",
  legalUrl: "https://example.com/legal",
  menu: [
    { label: "Works", url: "https://example.com/works" },
    { label: "News", url: "https://example.com/news" },
  ],
};

export const listData: ListData = {
  site,
  settings,
  works: [
    {
      id: "w1",
      title: "The Night Library <Part 1>",
      url: "https://example.com/works/w1",
      cover: { src: "https://cdn.example.com/w1.jpg", alt: "Cover of The Night Library" },
      price: "¥1,100",
      summary: "<p>A story about spending the <em>night</em> in a library.</p>",
    },
    {
      id: "w2",
      title: "Morning Station",
      url: "https://example.com/works/w2",
      cover: null,
      price: null,
      summary: "<p>A story about a station.</p>",
    },
  ],
};

export const listPage: PageFixture = {
  schema: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    description: "Data passed to the works list page",
    properties: {
      site: siteSchema,
      settings: settingsSchema,
      works: {
        type: "array",
        maxItems: 50,
        description: "Works to display, ordered by newest release date",
        items: {
          type: "object",
          description: "Work",
          properties: {
            id: str("Work ID passed to the purchase form"),
            title: str("Work title"),
            url: uri("Work page URL"),
            cover: coverSchema,
            price: nullableStr("Formatted price; null if free"),
            summary: html("Sanitized HTML summary"),
          },
          required: ["id", "title", "url", "cover", "price", "summary"],
        },
      },
    },
    required: ["site", "settings", "works"],
  },
  data: listData,
  requiredComponents: ["PurchaseForm"],
};

const relatedItem: JsonSchema = {
  type: "object",
  description: "Related work",
  properties: { url: uri("Work page URL"), title: str("Work title"), cover: coverSchema },
  required: ["url", "title", "cover"],
};

export const detailData: DetailData = {
  site,
  settings,
  work: {
    id: "w1",
    title: "The Night Library",
    subtitle: "Part 1",
    cover: { src: "https://cdn.example.com/w1.jpg", alt: "Cover of The Night Library" },
    authors: [
      { name: "Hanako Yamada", url: "https://example.com/authors/1" },
      { name: "Ichiro Sato", url: "https://example.com/authors/2" },
    ],
    releaseDate: "December 1, 2026",
    price: "¥1,100",
    description: "<p>A story about spending the night in a library.</p>",
    related: [
      { url: "https://example.com/works/w2", title: "Morning Station", cover: null },
      {
        url: "https://example.com/works/w3",
        title: "Noon Harbor",
        cover: { src: "https://cdn.example.com/w3.jpg", alt: "Cover of Noon Harbor" },
      },
    ],
  },
};

export const detailPage: PageFixture = {
  schema: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    description: "Data passed to the work detail page",
    properties: {
      site: siteSchema,
      settings: settingsSchema,
      work: {
        type: "object",
        description: "Work to display",
        properties: {
          id: str("Work ID passed to the purchase form"),
          title: str("Work title"),
          subtitle: nullableStr("Subtitle; null if absent"),
          cover: coverSchema,
          authors: {
            type: "array",
            maxItems: 10,
            description: "Authors",
            items: {
              type: "object",
              description: "Author",
              properties: { name: str("Author name"), url: uri("Author page URL") },
              required: ["name", "url"],
            },
          },
          releaseDate: str("Formatted release date"),
          price: nullableStr("Formatted price; null if free"),
          description: html("Sanitized HTML description"),
          related: {
            type: "array",
            maxItems: 12,
            description: "Related works",
            items: relatedItem,
          },
        },
        required: [
          "id",
          "title",
          "subtitle",
          "cover",
          "authors",
          "releaseDate",
          "price",
          "description",
          "related",
        ],
      },
    },
    required: ["site", "settings", "work"],
  },
  data: detailData,
  requiredComponents: ["PurchaseForm"],
};

const cardItem = (description: string): JsonSchema => ({
  type: "object",
  description,
  properties: {
    url: uri("Work page URL"),
    title: str("Work title"),
    cover: coverSchema,
    price: nullableStr("Formatted price; null if free"),
  },
  required: ["url", "title", "cover", "price"],
});

export const topData: TopData = {
  site,
  settings,
  pickup: {
    title: "Winter Featured",
    works: [
      {
        url: "https://example.com/works/w1",
        title: "The Night Library",
        cover: { src: "https://cdn.example.com/w1.jpg", alt: "Cover of The Night Library" },
        price: "¥1,100",
      },
      { url: "https://example.com/works/w2", title: "Morning Station", cover: null, price: null },
    ],
  },
  sections: [
    {
      title: "Fiction",
      url: "https://example.com/c/novel",
      works: [
        { url: "https://example.com/works/w3", title: "Noon Harbor", cover: null, price: "¥880" },
      ],
    },
    { title: "Poetry", url: "https://example.com/c/poetry", works: [] },
  ],
  news: [
    {
      date: "December 1, 2026",
      title: "Holiday shipping schedule",
      url: "https://example.com/news/1",
    },
  ],
};

export const topPage: PageFixture = {
  schema: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    description: "Data passed to the top page",
    properties: {
      site: siteSchema,
      settings: settingsSchema,
      pickup: {
        type: ["object", "null"],
        description: "Featured section shown at the top of the page; null if not set",
        properties: {
          title: str("Featured section heading"),
          works: {
            type: "array",
            maxItems: 6,
            description: "Featured works",
            items: cardItem("Featured work"),
          },
        },
        required: ["title", "works"],
      },
      sections: {
        type: "array",
        maxItems: 5,
        description: "Sections grouped by work category",
        items: {
          type: "object",
          description: "Work category section",
          properties: {
            title: str("Category name"),
            url: uri("Category page URL"),
            works: {
              type: "array",
              maxItems: 8,
              description: "Recent works in the category",
              items: cardItem("Category work"),
            },
          },
          required: ["title", "url", "works"],
        },
      },
      news: {
        type: "array",
        maxItems: 5,
        description: "News items, ordered newest first",
        items: {
          type: "object",
          description: "News item",
          properties: {
            date: str("Formatted publication date"),
            title: str("News heading"),
            url: uri("News page URL"),
          },
          required: ["date", "title", "url"],
        },
      },
    },
    required: ["site", "settings", "pickup", "sections", "news"],
  },
  data: topData,
  requiredComponents: [],
};
