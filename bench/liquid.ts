/**
 * LiquidJS templates used for speed comparisons. They output the same HTML as the A1 samples (`poc/notations/A1/`).
 * Only HTML fields and platform components are output with `| raw`.
 */
export const liquidTemplates = {
  list: `<main>
  <h1>{{ site.name }}</h1>
  <ul class="works">
    {%- for work in works %}
      <li>
        <a href="{{ work.url }}">
          {%- if work.cover %}
            <img src="{{ work.cover.src }}" alt="{{ work.cover.alt }}">
          {%- endif %}
          <h2>{{ work.title }}</h2>
        </a>
        {%- if work.price %}
          <p class="price">{{ work.price }}</p>
        {%- else %}
          <p class="price">Free</p>
        {%- endif %}
        <div class="summary">{{ work.summary | raw }}</div>
        {{ work.id | purchase_form | raw }}
      </li>
    {%- endfor %}
  </ul>
</main>`,
  detail: `<header class="site-header">
  <a class="logo" href="{{ site.url }}">{{ site.name }}</a>
  <nav>
    <ul>
      {%- for item in site.menu %}
        <li><a href="{{ item.url }}">{{ item.label }}</a></li>
      {%- endfor %}
    </ul>
  </nav>
</header>
<main class="work">
  <article>
    <h1>{{ work.title }}</h1>
    {%- if work.subtitle %}
      <p class="subtitle">{{ work.subtitle }}</p>
    {%- endif %}
    <div class="layout">
      {%- if work.cover %}
        <img class="cover" src="{{ work.cover.src }}" alt="{{ work.cover.alt }}" width="400" height="600">
      {%- endif %}
      <dl class="meta">
        <dt>Author</dt>
        <dd>
          {%- for author in work.authors %}
            <a href="{{ author.url }}">{{ author.name }}</a>
          {%- endfor %}
        </dd>
        <dt>Release date</dt>
        <dd>{{ work.releaseDate }}</dd>
        {%- if work.price %}
          <dt>Price</dt>
          <dd class="price">{{ work.price }}</dd>
        {%- endif %}
      </dl>
    </div>
    {{ work.id | purchase_form | raw }}
    <section class="description">
      <h2>Description</h2>
      {{ work.description | raw }}
    </section>
    <section class="related">
      <h2>Related works</h2>
      <ul>
        {%- for item in work.related %}
          <li>{% render "related_card", work: item %}</li>
        {%- endfor %}
      </ul>
    </section>
  </article>
</main>
<footer class="site-footer">
  <p><a href="{{ site.legalUrl }}">Legal notice</a></p>
  <p>© {{ site.name }}</p>
</footer>`,
  top: `<main class="top">
  {%- if pickup %}
    <section class="pickup">
      <h2>{{ pickup.title }}</h2>
      <ul>
        {%- for work in pickup.works %}
          <li>{% render "work_card", work: work, show_price: settings.showPrices %}</li>
        {%- endfor %}
      </ul>
    </section>
  {%- endif %}
  <div class="{{ settings.layout }}">
    {%- for section in sections %}
      <section>
        <h2><a href="{{ section.url }}">{{ section.title }}</a></h2>
        <ul>
          {%- for work in section.works %}
            <li>{% render "work_card", work: work, show_price: settings.showPrices %}</li>
          {%- endfor %}
        </ul>
      </section>
    {%- endfor %}
  </div>
  <section class="news">
    <h2>News</h2>
    <ul>
      {%- for item in news %}
        <li><time>{{ item.date }}</time><a href="{{ item.url }}">{{ item.title }}</a></li>
      {%- endfor %}
    </ul>
  </section>
</main>`,
} as const;

/** Components loaded with `{% render %}`. */
export const liquidPartials = {
  related_card: `<a class="card" href="{{ work.url }}">
  {%- if work.cover %}
    <img src="{{ work.cover.src }}" alt="{{ work.cover.alt }}">
  {%- endif %}
  <span>{{ work.title }}</span>
</a>`,
  work_card: `<a class="card" href="{{ work.url }}">
  {%- if work.cover %}
    <img src="{{ work.cover.src }}" alt="{{ work.cover.alt }}">
  {%- endif %}
  <span class="title">{{ work.title }}</span>
  {%- if show_price and work.price %}
    <span class="price">{{ work.price }}</span>
  {%- endif %}
</a>`,
} as const;
