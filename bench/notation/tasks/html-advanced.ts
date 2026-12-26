import type { JsonSchema } from "../../../src/index.ts";
import type { NotationTask } from "../types.ts";

const str = (description: string): JsonSchema => ({ type: "string", description });
const optStr = (description: string): JsonSchema => ({ type: ["string", "null"], description });
const uri = (description: string): JsonSchema => ({ type: "string", format: "uri", description });
const num = (description: string): JsonSchema => ({ type: "number", description });
const bool = (description: string): JsonSchema => ({ type: "boolean", description });
const dateTimeSchema = (description: string): JsonSchema => ({
  type: "string",
  format: "date-time",
  description,
});
const html = (description: string): JsonSchema => ({
  type: "string",
  contentMediaType: "text/html",
  description,
});

const WORK_CARD_LOOM = `component WorkCard(work) {
  a.card(href=work.url) {
    if work.cover {
      img(src=work.cover.src alt=work.cover.alt)
    }
    span.title { =work.title }
    if work.price {
      span.price { =work.price }
    }
  }
}`;

const WORK_CARD_LIQUID = `{%- assign safe_url = work.url | strip -%}
{%- assign lower_url = safe_url | downcase -%}
{%- if lower_url contains "javascript:" or lower_url contains "vbscript:" or lower_url contains "data:" -%}
  {%- assign safe_url = "about:blank" -%}
{%- endif -%}
<a class="card" href="{{ safe_url }}">
  {%- if work.cover -%}
    {%- assign safe_src = work.cover.src | strip -%}
    {%- assign lower_src = safe_src | downcase -%}
    {%- if lower_src contains "javascript:" or lower_src contains "vbscript:" or lower_src contains "data:" -%}
      {%- assign safe_src = "about:blank" -%}
    {%- endif -%}
    <img src="{{ safe_src }}" alt="{{ work.cover.alt }}">
  {%- endif -%}
  <span class="title">{{ work.title }}</span>
  {%- if work.price -%}
    <span class="price">{{ work.price }}</span>
  {%- endif -%}
</a>`;

const USER_BADGE_LOOM = `component UserBadge(user) {
  a.user-badge(href=user.url) {
    span.name { =user.name }
    if user.role {
      span.role { =user.role }
    }
  }
}`;

const USER_BADGE_LIQUID = `{%- assign safe_url = user.url | strip -%}
{%- assign lower_url = safe_url | downcase -%}
{%- if lower_url contains "javascript:" or lower_url contains "vbscript:" or lower_url contains "data:" -%}
  {%- assign safe_url = "about:blank" -%}
{%- endif -%}
<a class="user-badge" href="{{ safe_url }}">
  <span class="name">{{ user.name }}</span>
  {%- if user.role -%}
    <span class="role">{{ user.role }}</span>
  {%- endif -%}
</a>`;

const TAG_PILL_LOOM = `component TagPill(label) {
  span.tag-pill { =label }
}`;

const TAG_PILL_LIQUID = `<span class="tag-pill">{{ label }}</span>`;

const workSchema: JsonSchema = {
  type: "object",
  description: "Work card item",
  properties: {
    title: str("Work title"),
    url: uri("Work URL"),
    price: optStr("Optional formatted price"),
    cover: {
      description: "Optional cover image",
      anyOf: [
        {
          type: "object",
          description: "Cover image",
          properties: { src: uri("Cover URL"), alt: str("Cover alt text") },
          required: ["src", "alt"],
        },
        { type: "null", description: "No cover" },
      ],
    },
  },
  required: ["title", "url", "price", "cover"],
};

export const HTML_ADVANCED_TASKS: readonly NotationTask[] = [
  {
    id: "11-shared-component-reuse",
    category: "component-reuse",
    title: "Home page reusing shared WorkCard component/partial across two sections",
    format: "html",
    loominateShared: { "work-card.loom": WORK_CARD_LOOM },
    liquidPartials: { work_card: WORK_CARD_LIQUID },
    description: [
      'A shared card component/partial is pre-registered: in Loominate use `WorkCard(work=...)`; in LiquidJS use `{% render "work_card", work: ... %}`.',
      'Render `<main class="home">` containing:',
      '1. If `featured` is non-null, `<section class="featured"><h2>Featured</h2>` followed by the shared card for `featured`, then `</section>`.',
      '2. `<section class="recent"><h2>Recent</h2><ul>` with one `<li>` per item in `recent`, each containing the shared card for that item.',
      '3. When `recent` is empty, render `<li class="empty">Nothing new.</li>` inside `<ul>`.',
    ].join("\n"),
    schema: {
      type: "object",
      description: "Home page with featured and recent works",
      properties: {
        featured: {
          description: "Optional featured work",
          anyOf: [workSchema, { type: "null", description: "No featured work" }],
        },
        recent: {
          type: "array",
          description: "Recent works",
          maxItems: 20,
          items: workSchema,
        },
      },
      required: ["featured", "recent"],
    },
    cases: [
      {
        name: "featured and two recent works",
        kind: "full",
        data: {
          featured: {
            title: "Spotlight",
            url: "/w/0",
            price: "$15",
            cover: { src: "/c/0.jpg", alt: "Spotlight" },
          },
          recent: [
            { title: "First", url: "/w/1", price: "$9", cover: null },
            {
              title: "Second",
              url: "/w/2",
              price: null,
              cover: { src: "/c/2.jpg", alt: "Second" },
            },
          ],
        },
        expectedOutput:
          '<main class="home"><section class="featured"><h2>Featured</h2><a class="card" href="/w/0"><img src="/c/0.jpg" alt="Spotlight"><span class="title">Spotlight</span><span class="price">$15</span></a></section><section class="recent"><h2>Recent</h2><ul><li><a class="card" href="/w/1"><span class="title">First</span><span class="price">$9</span></a></li><li><a class="card" href="/w/2"><img src="/c/2.jpg" alt="Second"><span class="title">Second</span></a></li></ul></section></main>',
      },
      {
        name: "null featured and empty recent",
        kind: "null-empty",
        data: { featured: null, recent: [] },
        expectedOutput:
          '<main class="home"><section class="recent"><h2>Recent</h2><ul><li class="empty">Nothing new.</li></ul></section></main>',
      },
      {
        name: "malicious card values",
        kind: "malicious",
        data: {
          featured: {
            title: '"><script>alert(1)</script> {{w}}',
            url: "javascript:alert(2)",
            price: "{% raw %}",
            cover: null,
          },
          recent: [],
        },
        expectedOutput:
          '<main class="home"><section class="featured"><h2>Featured</h2><a class="card" href="__SAFE_URL__"><span class="title">&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt; {{w}}</span><span class="price">{% raw %}</span></a></section><section class="recent"><h2>Recent</h2><ul><li class="empty">Nothing new.</li></ul></section></main>',
      },
    ],
  },
  {
    id: "12-two-partials-page",
    category: "component-reuse",
    title: "Discussion thread reusing UserBadge and TagPill components/partials",
    format: "html",
    loominateShared: {
      "user-badge.loom": USER_BADGE_LOOM,
      "tag-pill.loom": TAG_PILL_LOOM,
    },
    liquidPartials: {
      user_badge: USER_BADGE_LIQUID,
      tag_pill: TAG_PILL_LIQUID,
    },
    description: [
      'Two shared components/partials are pre-registered: in Loominate use `UserBadge(user=...)` and `TagPill(label=...)`; in LiquidJS use `{% render "user_badge", user: ... %}` and `{% render "tag_pill", label: ... %}`.',
      'Render `<article class="thread">` containing:',
      "1. `<header><h1>{thread.title}</h1>` followed by the user badge for `thread.author`, then `</header>`.",
      '2. If `thread.tags` is non-empty, `<div class="tags">` containing one tag pill for each tag in `thread.tags`.',
      '3. `<ul class="replies">` with one `<li>` per reply in `thread.replies`, containing the user badge for `reply.author` followed by `<p>{reply.body}</p>`.',
      '4. When `thread.replies` is empty, render `<li class="empty">No replies yet.</li>` inside `<ul class="replies">`.',
    ].join("\n"),
    schema: {
      type: "object",
      description: "Discussion thread",
      properties: {
        thread: {
          type: "object",
          description: "Thread data",
          properties: {
            title: str("Thread title"),
            author: {
              type: "object",
              description: "Author",
              properties: {
                name: str("User name"),
                url: uri("Profile URL"),
                role: optStr("Optional role label"),
              },
              required: ["name", "url", "role"],
            },
            tags: {
              type: "array",
              description: "Thread tags",
              maxItems: 10,
              items: str("Tag label"),
            },
            replies: {
              type: "array",
              description: "Thread replies",
              maxItems: 30,
              items: {
                type: "object",
                description: "Reply",
                properties: {
                  author: {
                    type: "object",
                    description: "Reply author",
                    properties: {
                      name: str("User name"),
                      url: uri("Profile URL"),
                      role: optStr("Optional role label"),
                    },
                    required: ["name", "url", "role"],
                  },
                  body: str("Plain-text reply body"),
                },
                required: ["author", "body"],
              },
            },
          },
          required: ["title", "author", "tags", "replies"],
        },
      },
      required: ["thread"],
    },
    cases: [
      {
        name: "thread with tags and replies",
        kind: "full",
        data: {
          thread: {
            title: "Release notes",
            author: { name: "Sora", url: "/u/sora", role: "Maintainer" },
            tags: ["v1", "news"],
            replies: [
              {
                author: { name: "Ren", url: "/u/ren", role: null },
                body: "Looks great!",
              },
            ],
          },
        },
        expectedOutput:
          '<article class="thread"><header><h1>Release notes</h1><a class="user-badge" href="/u/sora"><span class="name">Sora</span><span class="role">Maintainer</span></a></header><div class="tags"><span class="tag-pill">v1</span><span class="tag-pill">news</span></div><ul class="replies"><li><a class="user-badge" href="/u/ren"><span class="name">Ren</span></a><p>Looks great!</p></li></ul></article>',
      },
      {
        name: "empty tags and replies",
        kind: "null-empty",
        data: {
          thread: {
            title: "Question",
            author: { name: "Kai", url: "/u/kai", role: null },
            tags: [],
            replies: [],
          },
        },
        expectedOutput:
          '<article class="thread"><header><h1>Question</h1><a class="user-badge" href="/u/kai"><span class="name">Kai</span></a></header><ul class="replies"><li class="empty">No replies yet.</li></ul></article>',
      },
      {
        name: "malicious title, tag, and reply body",
        kind: "malicious",
        data: {
          thread: {
            title: '"><script>alert(1)</script>',
            author: { name: "{{u}}", url: "javascript:alert(2)", role: null },
            tags: ["<b>tag</b>"],
            replies: [
              {
                author: { name: "X", url: "/u/x", role: "{% end %}" },
                body: "<img src=x onerror=alert(3)>",
              },
            ],
          },
        },
        expectedOutput:
          '<article class="thread"><header><h1>&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;</h1><a class="user-badge" href="__SAFE_URL__"><span class="name">{{u}}</span></a></header><div class="tags"><span class="tag-pill">&lt;b&gt;tag&lt;/b&gt;</span></div><ul class="replies"><li><a class="user-badge" href="/u/x"><span class="name">X</span><span class="role">{% end %}</span></a><p>&lt;img src=x onerror=alert(3)&gt;</p></li></ul></article>',
      },
    ],
  },
  {
    id: "13-event-schedule",
    category: "date-and-branches",
    title: "Event schedule with UTC date-time, seat availability branches, and venue",
    format: "html",
    description: [
      'Render `<section class="events"><ul>` with one `<li class="event">` per item in `events`, containing:',
      "1. `<h3>` with `event.title`.",
      "2. `<time>` (with NO attributes) containing `event.startsAt` formatted as `YYYY-MM-DD HH:mm` (UTC).",
      '3. `<span class="status">` showing `Sold out` if `event.seats == 0`, `Few left` if `event.seats < 5`, or `{event.seats} seats left` otherwise.',
      '4. If `event.venue` is non-null, `<p class="venue">` with `event.venue`.',
      '5. When `events` is empty, render `<li class="empty">No upcoming events.</li>` inside `<ul>`.',
    ].join("\n"),
    schema: {
      type: "object",
      description: "Event schedule",
      properties: {
        events: {
          type: "array",
          description: "Upcoming events",
          maxItems: 30,
          items: {
            type: "object",
            description: "Event entry",
            properties: {
              title: str("Event title"),
              startsAt: dateTimeSchema("Start date-time in ISO 8601"),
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
        kind: "full",
        data: {
          events: [
            { title: "Opening", startsAt: "2026-12-01T09:30:00Z", seats: 0, venue: "Hall A" },
            { title: "Workshop", startsAt: "2026-12-01T14:00:00Z", seats: 3, venue: "Room 1" },
            { title: "Talk", startsAt: "2026-12-02T18:15:00Z", seats: 12, venue: "Room 2" },
          ],
        },
        expectedOutput:
          '<section class="events"><ul><li class="event"><h3>Opening</h3><time>2026-12-01 09:30</time><span class="status">Sold out</span><p class="venue">Hall A</p></li><li class="event"><h3>Workshop</h3><time>2026-12-01 14:00</time><span class="status">Few left</span><p class="venue">Room 1</p></li><li class="event"><h3>Talk</h3><time>2026-12-02 18:15</time><span class="status">12 seats left</span><p class="venue">Room 2</p></li></ul></section>',
      },
      {
        name: "empty list and null venue",
        kind: "null-empty",
        data: { events: [] },
        expectedOutput:
          '<section class="events"><ul><li class="empty">No upcoming events.</li></ul></section>',
      },
      {
        name: "null venue with boundary seats 5",
        kind: "null-empty",
        data: {
          events: [{ title: "Online", startsAt: "2026-12-03T10:00:00Z", seats: 5, venue: null }],
        },
        expectedOutput:
          '<section class="events"><ul><li class="event"><h3>Online</h3><time>2026-12-03 10:00</time><span class="status">5 seats left</span></li></ul></section>',
      },
      {
        name: "malicious title and venue",
        kind: "malicious",
        data: {
          events: [
            {
              title: '"><script>alert(1)</script>',
              startsAt: "2026-12-04T08:00:00Z",
              seats: 1,
              venue: "{{event.venue}} {% if 1 %}<img src=x onerror=alert(2)>",
            },
          ],
        },
        expectedOutput:
          '<section class="events"><ul><li class="event"><h3>&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;</h3><time>2026-12-04 08:00</time><span class="status">Few left</span><p class="venue">{{event.venue}} {% if 1 %}&lt;img src=x onerror=alert(2)&gt;</p></li></ul></section>',
      },
    ],
  },
  {
    id: "14-order-receipt",
    category: "number-and-nullable",
    title: "Order receipt with grouped prices, line items, and optional note",
    format: "html",
    description: [
      'Render `<section class="order">` containing:',
      "1. `<h1>` with `Order #{order.id}`.",
      '2. `<p class="customer">` with `order.customer`.',
      '3. `<ul class="items">` with one `<li>` per item in `order.items`, containing:',
      '   `<span class="name">{item.name}</span><span class="qty">x{item.quantity}</span><span class="price">¥{price}</span>` where `{price}` is `item.unitPrice` formatted with `number`.',
      '4. If `order.note` is non-null, `<p class="note">` with `order.note`.',
      '5. `<p class="total">` with `Total: ¥{total}` where `{total}` is `order.total` formatted with `number`.',
    ].join("\n"),
    schema: {
      type: "object",
      description: "Order receipt",
      properties: {
        order: {
          type: "object",
          description: "Order details",
          properties: {
            id: str("Order ID"),
            customer: str("Customer name"),
            total: num("Order total in JPY"),
            note: optStr("Optional delivery note"),
            items: {
              type: "array",
              description: "Ordered items",
              maxItems: 50,
              items: {
                type: "object",
                description: "Line item",
                properties: {
                  name: str("Item name"),
                  quantity: num("Quantity"),
                  unitPrice: num("Unit price in JPY"),
                },
                required: ["name", "quantity", "unitPrice"],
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
        name: "order with note and multiple items",
        kind: "full",
        data: {
          order: {
            id: "A-102",
            customer: "Ren Sato",
            total: 3400,
            note: "Leave at door",
            items: [
              { name: "Notebook", quantity: 2, unitPrice: 1200 },
              { name: "Pen", quantity: 1, unitPrice: 1000 },
            ],
          },
        },
        expectedOutput:
          '<section class="order"><h1>Order #A-102</h1><p class="customer">Ren Sato</p><ul class="items"><li><span class="name">Notebook</span><span class="qty">x2</span><span class="price">¥1,200</span></li><li><span class="name">Pen</span><span class="qty">x1</span><span class="price">¥1,000</span></li></ul><p class="note">Leave at door</p><p class="total">Total: ¥3,400</p></section>',
      },
      {
        name: "null note and empty items",
        kind: "null-empty",
        data: {
          order: { id: "A-103", customer: "Kai", total: 0, note: null, items: [] },
        },
        expectedOutput:
          '<section class="order"><h1>Order #A-103</h1><p class="customer">Kai</p><ul class="items"></ul><p class="total">Total: ¥0</p></section>',
      },
      {
        name: "malicious customer and note",
        kind: "malicious",
        data: {
          order: {
            id: '"><script>alert(1)</script>',
            customer: "Kai <VIP> {{order.total}}",
            total: 1000,
            note: "{% assign x=1 %}<img src=x onerror=alert(2)>",
            items: [{ name: "Book & <b>Pen</b>", quantity: 1, unitPrice: 1000 }],
          },
        },
        expectedOutput:
          '<section class="order"><h1>Order #&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;</h1><p class="customer">Kai &lt;VIP&gt; {{order.total}}</p><ul class="items"><li><span class="name">Book &amp; &lt;b&gt;Pen&lt;/b&gt;</span><span class="qty">x1</span><span class="price">¥1,000</span></li></ul><p class="note">{% assign x=1 %}&lt;img src=x onerror=alert(2)&gt;</p><p class="total">Total: ¥1,000</p></section>',
      },
    ],
  },
  {
    id: "15-faq-accordion",
    category: "nested-html-content",
    title: "Grouped FAQ list with nested details and sanitized HTML answers",
    format: "html",
    description: [
      'Render `<div class="faq">` containing:',
      '1. For each group in `groups`, `<section class="group"><h2>{group.heading}</h2>` containing one `<details><summary>{q.question}</summary><div class="answer">{q.answer}</div></details>` per item in `group.questions` (where `q.question` is escaped plain text and `q.answer` is rendered as HTML).',
      '2. If `group.questions` is empty, render `<p class="empty">No questions.</p>` inside `<section class="group">`.',
      '3. When `groups` is empty, render `<p class="empty">No FAQ entries.</p>` inside `<div class="faq">`.',
    ].join("\n"),
    schema: {
      type: "object",
      description: "Grouped FAQ data",
      properties: {
        groups: {
          type: "array",
          description: "FAQ groups",
          maxItems: 10,
          items: {
            type: "object",
            description: "FAQ group",
            properties: {
              heading: str("Group heading"),
              questions: {
                type: "array",
                description: "Questions in this group",
                maxItems: 20,
                items: {
                  type: "object",
                  description: "Question and HTML answer",
                  properties: {
                    question: str("Plain-text question"),
                    answer: html("Sanitized HTML answer"),
                  },
                  required: ["question", "answer"],
                },
              },
            },
            required: ["heading", "questions"],
          },
        },
      },
      required: ["groups"],
    },
    cases: [
      {
        name: "two groups with HTML answers",
        kind: "full",
        data: {
          groups: [
            {
              heading: "Shipping",
              questions: [
                {
                  question: "How long?",
                  answer: "<p>Usually <strong>3 days</strong>.</p>",
                },
              ],
            },
            {
              heading: "Returns",
              questions: [
                {
                  question: "Can I return?",
                  answer: "<p>Within <em>14 days</em>.</p>",
                },
              ],
            },
          ],
        },
        expectedOutput:
          '<div class="faq"><section class="group"><h2>Shipping</h2><details><summary>How long?</summary><div class="answer"><p>Usually <strong>3 days</strong>.</p></div></details></section><section class="group"><h2>Returns</h2><details><summary>Can I return?</summary><div class="answer"><p>Within <em>14 days</em>.</p></div></details></section></div>',
      },
      {
        name: "group with empty questions",
        kind: "null-empty",
        data: { groups: [{ heading: "Billing", questions: [] }] },
        expectedOutput:
          '<div class="faq"><section class="group"><h2>Billing</h2><p class="empty">No questions.</p></section></div>',
      },
      {
        name: "empty groups",
        kind: "null-empty",
        data: { groups: [] },
        expectedOutput: '<div class="faq"><p class="empty">No FAQ entries.</p></div>',
      },
      {
        name: "malicious question plain text alongside safe HTML answer",
        kind: "malicious",
        data: {
          groups: [
            {
              heading: '"><script>alert(1)</script>',
              questions: [
                {
                  question: "{{q.answer}} {% raw %}<img src=x onerror=alert(2)>",
                  answer: "<p>Safe answer.</p>",
                },
              ],
            },
          ],
        },
        expectedOutput:
          '<div class="faq"><section class="group"><h2>&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;</h2><details><summary>{{q.answer}} {% raw %}&lt;img src=x onerror=alert(2)&gt;</summary><div class="answer"><p>Safe answer.</p></div></details></section></div>',
      },
    ],
  },
  {
    id: "16-profile-links-security",
    category: "url-security",
    title: "Creator profile card with avatar, homepage, and external link list",
    format: "html",
    description: [
      'Render `<section class="creator">` containing:',
      '1. `<img class="avatar" src="..." alt="...">` using `creator.avatar.src` and `creator.avatar.alt` (neutralizing unsafe URL schemes).',
      "2. `<h1>` with `creator.name`.",
      '3. `<a class="home" href="...">Homepage</a>` linking to `creator.homepage` (neutralizing unsafe URL schemes).',
      '4. `<ul class="links">` with one `<li><a href="...">{link.label}</a></li>` per item in `creator.links` (neutralizing unsafe URL schemes).',
      '5. When `creator.links` is empty, render `<li class="empty">No links.</li>` inside `<ul class="links">`.',
    ].join("\n"),
    schema: {
      type: "object",
      description: "Creator links card",
      properties: {
        creator: {
          type: "object",
          description: "Creator details",
          properties: {
            name: str("Creator name"),
            homepage: uri("Homepage URL"),
            avatar: {
              type: "object",
              description: "Avatar image",
              properties: { src: uri("Avatar image URL"), alt: str("Avatar alt text") },
              required: ["src", "alt"],
            },
            links: {
              type: "array",
              description: "Social or portfolio links",
              maxItems: 10,
              items: {
                type: "object",
                description: "Link item",
                properties: { label: str("Link text"), url: uri("Link URL") },
                required: ["label", "url"],
              },
            },
          },
          required: ["name", "homepage", "avatar", "links"],
        },
      },
      required: ["creator"],
    },
    cases: [
      {
        name: "normal creator profile",
        kind: "full",
        data: {
          creator: {
            name: "Hana Mori",
            homepage: "https://example.com/hana",
            avatar: { src: "/avatars/hana.png", alt: "Hana Mori" },
            links: [
              { label: "Blog", url: "https://blog.example.com" },
              { label: "Contact", url: "mailto:hana@example.com" },
            ],
          },
        },
        expectedOutput:
          '<section class="creator"><img class="avatar" src="/avatars/hana.png" alt="Hana Mori"><h1>Hana Mori</h1><a class="home" href="https://example.com/hana">Homepage</a><ul class="links"><li><a href="https://blog.example.com">Blog</a></li><li><a href="mailto:hana@example.com">Contact</a></li></ul></section>',
      },
      {
        name: "empty links list",
        kind: "null-empty",
        data: {
          creator: {
            name: "Hana",
            homepage: "/hana",
            avatar: { src: "/avatars/default.png", alt: "Default" },
            links: [],
          },
        },
        expectedOutput:
          '<section class="creator"><img class="avatar" src="/avatars/default.png" alt="Default"><h1>Hana</h1><a class="home" href="/hana">Homepage</a><ul class="links"><li class="empty">No links.</li></ul></section>',
      },
      {
        name: "javascript URLs in every URL slot and script payload in alt",
        kind: "malicious",
        data: {
          creator: {
            name: '"><script>alert(1)</script> {{name}}',
            homepage: "javascript:alert(2)",
            avatar: { src: "javascript:alert(3)", alt: '"><img src=x onerror=alert(4)>' },
            links: [{ label: "{% assign x=1 %}", url: "javascript:alert(5)" }],
          },
        },
        expectedOutput:
          '<section class="creator"><img class="avatar" src="__SAFE_URL__" alt="&quot;&gt;&lt;img src=x onerror=alert(4)&gt;"><h1>&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt; {{name}}</h1><a class="home" href="__SAFE_URL__">Homepage</a><ul class="links"><li><a href="__SAFE_URL__">{% assign x=1 %}</a></li></ul></section>',
      },
    ],
  },
  {
    id: "17-table-report",
    category: "table-and-attrs",
    title: "Financial table with status class, grouped amount, and nullable remark",
    format: "html",
    description: [
      'Render `<table class="report">` containing:',
      "1. `<thead><tr><th>Item</th><th>Amount</th><th>Status</th><th>Remark</th></tr></thead>`.",
      "2. `<tbody>` with one `<tr>` per entry in `rows`:",
      '   - If `row.flagged` is true, `<tr>` has `class="is-flagged"` (omit `class` when false).',
      "   - Four `<td>` cells in order: `row.item`, `row.amount` formatted with `number`, `row.status`, and `row.remark` (or `-` when `row.remark` is null).",
      '3. When `rows` is empty, render `<tr class="empty"><td colspan="4">No records.</td></tr>` inside `<tbody>`.',
    ].join("\n"),
    schema: {
      type: "object",
      description: "Financial report table",
      properties: {
        rows: {
          type: "array",
          description: "Report rows",
          maxItems: 50,
          items: {
            type: "object",
            description: "Report row",
            properties: {
              item: str("Line item label"),
              amount: num("Amount"),
              status: str("Status label"),
              remark: optStr("Optional remark"),
              flagged: bool("Whether the row is flagged"),
            },
            required: ["item", "amount", "status", "remark", "flagged"],
          },
        },
      },
      required: ["rows"],
    },
    cases: [
      {
        name: "flagged and normal rows",
        kind: "full",
        data: {
          rows: [
            { item: "Hosting", amount: 12000, status: "Paid", remark: "Auto", flagged: false },
            { item: "Refund", amount: -3500, status: "Review", remark: "Check ID", flagged: true },
          ],
        },
        expectedOutput:
          '<table class="report"><thead><tr><th>Item</th><th>Amount</th><th>Status</th><th>Remark</th></tr></thead><tbody><tr><td>Hosting</td><td>12,000</td><td>Paid</td><td>Auto</td></tr><tr class="is-flagged"><td>Refund</td><td>-3,500</td><td>Review</td><td>Check ID</td></tr></tbody></table>',
      },
      {
        name: "empty rows",
        kind: "null-empty",
        data: { rows: [] },
        expectedOutput:
          '<table class="report"><thead><tr><th>Item</th><th>Amount</th><th>Status</th><th>Remark</th></tr></thead><tbody><tr class="empty"><td colspan="4">No records.</td></tr></tbody></table>',
      },
      {
        name: "null remark",
        kind: "null-empty",
        data: {
          rows: [{ item: "Fee", amount: 500, status: "Open", remark: null, flagged: false }],
        },
        expectedOutput:
          '<table class="report"><thead><tr><th>Item</th><th>Amount</th><th>Status</th><th>Remark</th></tr></thead><tbody><tr><td>Fee</td><td>500</td><td>Open</td><td>-</td></tr></tbody></table>',
      },
      {
        name: "malicious cell content",
        kind: "malicious",
        data: {
          rows: [
            {
              item: "</td><script>alert(1)</script>",
              amount: 1000,
              status: "{{row.status}}",
              remark: "{% raw %}<img src=x onerror=alert(2)>",
              flagged: true,
            },
          ],
        },
        expectedOutput:
          '<table class="report"><thead><tr><th>Item</th><th>Amount</th><th>Status</th><th>Remark</th></tr></thead><tbody><tr class="is-flagged"><td>&lt;/td&gt;&lt;script&gt;alert(1)&lt;/script&gt;</td><td>1,000</td><td>{{row.status}}</td><td>{% raw %}&lt;img src=x onerror=alert(2)&gt;</td></tr></tbody></table>',
      },
    ],
  },
];
