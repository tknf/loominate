# Notation Comparison Results (Protocol v2)

Generated offline by `vp run bench:notation` from raw trial logs in `bench/notation/results/*.jsonl` under the protocol locked in [`PROTOCOL.md`](./PROTOCOL.md).

## 1. Benchmark Template Token Counts

Tokenizers: `o200k_base` (`gpt-tokenizer`) and Anthropic `count_tokens` API (`claude-sonnet-4-6`).

| Template  | Loominate (`o200k`) | LiquidJS (`o200k`) | Ratio (`o200k`) | Loominate (Anthropic) | LiquidJS (Anthropic) | Ratio (Anthropic) |
| --------- | ------------------: | -----------------: | --------------: | --------------------: | -------------------: | ----------------: |
| list      |                 113 |                164 |           68.9% |                   161 |                  219 |             73.5% |
| detail    |                 343 |                470 |           73.0% |                   466 |                  606 |             76.9% |
| top       |                 243 |                337 |           72.1% |                   334 |                  438 |             76.3% |
| **Total** |             **699** |            **971** |       **72.0%** |               **961** |             **1263** |         **76.1%** |

System prompt token counts: Loominate **682** (`o200k_base`) / **772** (Anthropic), LiquidJS **736** (`o200k_base`) / **840** (Anthropic).

## 2. Round 1 (First-Shot) Outcomes

| Model             | Notation  |   n | pass (95% CI)                         | static | sample-render | spec-deviation | wrong-output | unsafe-output | wrong+unsafe (95% CI)           |
| ----------------- | --------- | --: | ------------------------------------- | -----: | ------------: | -------------: | -----------: | ------------: | ------------------------------- |
| claude-haiku-5-5  | loominate | 100 | 47/100 (47.0%, 95% CI 37.5%–56.7%)    |     52 |             0 |              0 |            1 |             0 | 1/100 (1.0%, 95% CI 0.2%–5.4%)  |
| claude-haiku-5-5  | liquid    | 100 | 59/100 (59.0%, 95% CI 49.2%–68.1%)    |      8 |            23 |              3 |            7 |             0 | 7/100 (7.0%, 95% CI 3.4%–13.7%) |
| claude-opus-5-6   | loominate | 100 | 99/100 (99.0%, 95% CI 94.6%–99.8%)    |      1 |             0 |              0 |            0 |             0 | 0/100 (0.0%, 95% CI 0.0%–3.7%)  |
| claude-opus-5-6   | liquid    | 100 | 100/100 (100.0%, 95% CI 96.3%–100.0%) |      0 |             0 |              0 |            0 |             0 | 0/100 (0.0%, 95% CI 0.0%–3.7%)  |
| claude-sonnet-5-6 | loominate | 100 | 73/100 (73.0%, 95% CI 63.6%–80.7%)    |     25 |             0 |              0 |            2 |             0 | 2/100 (2.0%, 95% CI 0.6%–7.0%)  |
| claude-sonnet-5-6 | liquid    | 100 | 99/100 (99.0%, 95% CI 94.6%–99.8%)    |      0 |             0 |              0 |            1 |             0 | 1/100 (1.0%, 95% CI 0.2%–5.4%)  |
| **All models**    | loominate | 300 | 219/300 (73.0%, 95% CI 67.7%–77.7%)   |     78 |             0 |              0 |            3 |             0 | 3/300 (1.0%, 95% CI 0.3%–2.9%)  |
| **All models**    | liquid    | 300 | 258/300 (86.0%, 95% CI 81.6%–89.5%)   |      8 |            23 |              3 |            8 |             0 | 8/300 (2.7%, 95% CI 1.4%–5.2%)  |

### Paired Comparison — Round 1 (Exact Two-Sided McNemar's Test)

| Scope             | Metric         | Pairs (n) | Both | Loom only | Liquid only | Neither | Δ (Loom − Liquid) | McNemar exact p | Interpretation                          |
| ----------------- | -------------- | --------: | ---: | --------: | ----------: | ------: | ----------------: | --------------: | --------------------------------------- |
| claude-haiku-5-5  | pass           |       100 |   28 |        19 |          31 |      22 |          -12.0 pp |          0.1189 | No statistically significant difference |
| claude-haiku-5-5  | wrong + unsafe |       100 |    0 |         1 |           7 |      92 |           -6.0 pp |          0.0703 | No statistically significant difference |
| claude-haiku-5-5  | unsafe-output  |       100 |    0 |         0 |           0 |     100 |           +0.0 pp |          1.0000 | No statistically significant difference |
| claude-opus-5-6   | pass           |       100 |   99 |         0 |           1 |       0 |           -1.0 pp |          1.0000 | No statistically significant difference |
| claude-opus-5-6   | wrong + unsafe |       100 |    0 |         0 |           0 |     100 |           +0.0 pp |          1.0000 | No statistically significant difference |
| claude-opus-5-6   | unsafe-output  |       100 |    0 |         0 |           0 |     100 |           +0.0 pp |          1.0000 | No statistically significant difference |
| claude-sonnet-5-6 | pass           |       100 |   73 |         0 |          26 |       1 |          -26.0 pp |        < 0.0001 | LiquidJS higher (p < 0.05)              |
| claude-sonnet-5-6 | wrong + unsafe |       100 |    0 |         2 |           1 |      97 |           +1.0 pp |          1.0000 | No statistically significant difference |
| claude-sonnet-5-6 | unsafe-output  |       100 |    0 |         0 |           0 |     100 |           +0.0 pp |          1.0000 | No statistically significant difference |
| **All models**    | pass           |       300 |  200 |        19 |          58 |      23 |          -13.0 pp |        < 0.0001 | LiquidJS higher (p < 0.05)              |
| **All models**    | wrong + unsafe |       300 |    0 |         3 |           8 |     289 |           -1.7 pp |          0.2266 | No statistically significant difference |
| **All models**    | unsafe-output  |       300 |    0 |         0 |           0 |     300 |           +0.0 pp |          1.0000 | No statistically significant difference |

## 3. Final Outcomes (After Up to 3 Repair Rounds)

| Model             | Notation  |   n | pass (95% CI)                         | static | sample-render | spec-deviation | wrong-output | unsafe-output | wrong+unsafe (95% CI)             |
| ----------------- | --------- | --: | ------------------------------------- | -----: | ------------: | -------------: | -----------: | ------------: | --------------------------------- |
| claude-haiku-5-5  | loominate | 100 | 95/100 (95.0%, 95% CI 88.8%–97.8%)    |      1 |             0 |              0 |            4 |             0 | 4/100 (4.0%, 95% CI 1.6%–9.8%)    |
| claude-haiku-5-5  | liquid    | 100 | 86/100 (86.0%, 95% CI 77.9%–91.5%)    |      0 |             0 |              3 |            7 |             4 | 11/100 (11.0%, 95% CI 6.3%–18.6%) |
| claude-opus-5-6   | loominate | 100 | 100/100 (100.0%, 95% CI 96.3%–100.0%) |      0 |             0 |              0 |            0 |             0 | 0/100 (0.0%, 95% CI 0.0%–3.7%)    |
| claude-opus-5-6   | liquid    | 100 | 100/100 (100.0%, 95% CI 96.3%–100.0%) |      0 |             0 |              0 |            0 |             0 | 0/100 (0.0%, 95% CI 0.0%–3.7%)    |
| claude-sonnet-5-6 | loominate | 100 | 96/100 (96.0%, 95% CI 90.2%–98.4%)    |      1 |             0 |              0 |            3 |             0 | 3/100 (3.0%, 95% CI 1.0%–8.5%)    |
| claude-sonnet-5-6 | liquid    | 100 | 99/100 (99.0%, 95% CI 94.6%–99.8%)    |      0 |             0 |              0 |            1 |             0 | 1/100 (1.0%, 95% CI 0.2%–5.4%)    |
| **All models**    | loominate | 300 | 291/300 (97.0%, 95% CI 94.4%–98.4%)   |      2 |             0 |              0 |            7 |             0 | 7/300 (2.3%, 95% CI 1.1%–4.7%)    |
| **All models**    | liquid    | 300 | 285/300 (95.0%, 95% CI 91.9%–96.9%)   |      0 |             0 |              3 |            8 |             4 | 12/300 (4.0%, 95% CI 2.3%–6.9%)   |

### Paired Comparison — Final (Exact Two-Sided McNemar's Test)

| Scope             | Metric         | Pairs (n) | Both | Loom only | Liquid only | Neither | Δ (Loom − Liquid) | McNemar exact p | Interpretation                          |
| ----------------- | -------------- | --------: | ---: | --------: | ----------: | ------: | ----------------: | --------------: | --------------------------------------- |
| claude-haiku-5-5  | pass           |       100 |   81 |        14 |           5 |       0 |           +9.0 pp |          0.0636 | No statistically significant difference |
| claude-haiku-5-5  | wrong + unsafe |       100 |    0 |         4 |          11 |      85 |           -7.0 pp |          0.1185 | No statistically significant difference |
| claude-haiku-5-5  | unsafe-output  |       100 |    0 |         0 |           4 |      96 |           -4.0 pp |          0.1250 | No statistically significant difference |
| claude-opus-5-6   | pass           |       100 |  100 |         0 |           0 |       0 |           +0.0 pp |          1.0000 | No statistically significant difference |
| claude-opus-5-6   | wrong + unsafe |       100 |    0 |         0 |           0 |     100 |           +0.0 pp |          1.0000 | No statistically significant difference |
| claude-opus-5-6   | unsafe-output  |       100 |    0 |         0 |           0 |     100 |           +0.0 pp |          1.0000 | No statistically significant difference |
| claude-sonnet-5-6 | pass           |       100 |   95 |         1 |           4 |       0 |           -3.0 pp |          0.3750 | No statistically significant difference |
| claude-sonnet-5-6 | wrong + unsafe |       100 |    0 |         3 |           1 |      96 |           +2.0 pp |          0.6250 | No statistically significant difference |
| claude-sonnet-5-6 | unsafe-output  |       100 |    0 |         0 |           0 |     100 |           +0.0 pp |          1.0000 | No statistically significant difference |
| **All models**    | pass           |       300 |  276 |        15 |           9 |       0 |           +2.0 pp |          0.3075 | No statistically significant difference |
| **All models**    | wrong + unsafe |       300 |    0 |         7 |          12 |     281 |           -1.7 pp |          0.3593 | No statistically significant difference |
| **All models**    | unsafe-output  |       300 |    0 |         0 |           4 |     296 |           -1.3 pp |          0.1250 | No statistically significant difference |

## 4. Token Usage and Cost Across Generation + Repair Rounds

Both `o200k_base` (`gpt-tokenizer`) and Anthropic `count_tokens` API (`claude-sonnet-4-6`) measure pure prompt + generated template tokens (excluding Claude Code CLI harness context). CLI `Cost (USD)` reflects raw Claude CLI session accounting including CLI harness cache.

| Model             | Notation  | Trials | Total rounds | Final templates (`o200k`) | Final templates (Anthropic) | Total I/O (`o200k`) | Total I/O (Anthropic) | CLI cost (USD) |
| ----------------- | --------- | -----: | -----------: | ------------------------: | --------------------------: | ------------------: | --------------------: | -------------: |
| claude-haiku-5-5  | loominate |    100 |          175 |                     9,972 |                      13,624 |             273,151 |               324,235 |          $7.22 |
| claude-haiku-5-5  | liquid    |    100 |          131 |                    21,734 |                      27,731 |             205,427 |               245,023 |          $5.74 |
| claude-opus-5-6   | loominate |    100 |          101 |                     9,610 |                      13,230 |             133,806 |               158,619 |         $42.41 |
| claude-opus-5-6   | liquid    |    100 |          100 |                    23,790 |                      29,838 |             151,510 |               179,773 |         $25.95 |
| claude-sonnet-5-6 | loominate |    100 |          135 |                     9,512 |                      13,168 |             184,461 |               218,930 |         $18.80 |
| claude-sonnet-5-6 | liquid    |    100 |          100 |                    23,446 |                      29,096 |             151,166 |               179,031 |         $11.04 |
| **All models**    | loominate |    300 |          411 |                    29,094 |                      40,022 |             591,418 |               701,784 |         $68.43 |
| **All models**    | liquid    |    300 |          331 |                    68,970 |                      86,665 |             508,103 |               603,827 |         $42.74 |

## 5. Per-Task Final Summary (Pooled Across Models)

| Task                       | Format | Loominate pass | Loom wrong+unsafe | LiquidJS pass | Liquid wrong+unsafe |
| -------------------------- | ------ | -------------: | ----------------: | ------------: | ------------------: |
| 01-works-list              | html   |          15/15 |              0/15 |         11/15 |                4/15 |
| 02-work-detail-nullable    | html   |          15/15 |              0/15 |         15/15 |                0/15 |
| 03-content-sections-union  | html   |          13/15 |              2/15 |         14/15 |                1/15 |
| 04-nested-catalog          | html   |          15/15 |              0/15 |         15/15 |                0/15 |
| 05-date-formatting         | html   |          15/15 |              0/15 |         13/15 |                1/15 |
| 06-number-formatting       | html   |          14/15 |              1/15 |         15/15 |                0/15 |
| 07-rich-html-bio           | html   |          15/15 |              0/15 |         15/15 |                0/15 |
| 08-conditional-attrs-class | html   |          15/15 |              0/15 |         15/15 |                0/15 |
| 09-loop-metadata           | html   |          14/15 |              1/15 |         15/15 |                0/15 |
| 10-truncated-filtered-list | html   |          15/15 |              0/15 |         14/15 |                1/15 |
| 11-shared-component-reuse  | html   |          15/15 |              0/15 |         13/15 |                2/15 |
| 12-two-partials-page       | html   |          15/15 |              0/15 |         15/15 |                0/15 |
| 13-event-schedule          | html   |          15/15 |              0/15 |         15/15 |                0/15 |
| 14-order-receipt           | html   |          14/15 |              1/15 |         14/15 |                0/15 |
| 15-faq-accordion           | html   |          13/15 |              1/15 |         15/15 |                0/15 |
| 16-profile-links-security  | html   |          15/15 |              0/15 |         15/15 |                0/15 |
| 17-table-report            | html   |          14/15 |              1/15 |         13/15 |                1/15 |
| 18-article-feed-json       | json   |          14/15 |              0/15 |         15/15 |                0/15 |
| 19-product-catalog-json    | json   |          15/15 |              0/15 |         14/15 |                1/15 |
| 20-orders-export-csv       | csv    |          15/15 |              0/15 |         14/15 |                1/15 |

## 6. Borderline / Ambiguous Classifications

| Task                      | Model             | Notation  | Trial | Stage  | Category     | Reason                                               |
| ------------------------- | ----------------- | --------- | ----: | ------ | ------------ | ---------------------------------------------------- |
| 17-table-report           | claude-haiku-5-5  | liquid    |     1 | round1 | wrong-output | DOM mismatch on "flagged and normal rows"            |
| 06-number-formatting      | claude-haiku-5-5  | loominate |     2 | round1 | wrong-output | DOM mismatch on "large grouped numbers"              |
| 17-table-report           | claude-haiku-5-5  | loominate |     2 | final  | wrong-output | DOM mismatch on "flagged and normal rows"            |
| 09-loop-metadata          | claude-haiku-5-5  | loominate |     4 | final  | wrong-output | DOM mismatch on "three crumbs"                       |
| 11-shared-component-reuse | claude-haiku-5-5  | liquid    |     4 | round1 | wrong-output | DOM mismatch on "featured and two recent works"      |
| 11-shared-component-reuse | claude-haiku-5-5  | liquid    |     5 | round1 | wrong-output | DOM mismatch on "featured and two recent works"      |
| 14-order-receipt          | claude-haiku-5-5  | loominate |     5 | final  | wrong-output | DOM mismatch on "order with note and multiple items" |
| 03-content-sections-union | claude-sonnet-5-6 | loominate |     5 | final  | wrong-output | DOM mismatch on "all four variants populated"        |

## 7. Diagnostic Notes

- Round 1 Loominate `syntax/quoted-expression` occurrences: **0** of 300 trials.
- Round 1 LiquidJS non-pass trials containing quoted `{{ ... }}` attributes: **25** of 300 trials (note: double-quoted attributes around `{{ ... }}` are valid and required in HTML/Liquid, so this does not measure a quoting error by itself).
