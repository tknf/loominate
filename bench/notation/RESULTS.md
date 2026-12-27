# Notation Comparison Results (Protocol v2 — Messages API)

Generated offline by `vp run bench:notation` from raw Messages API trial logs in `bench/notation/results/*.jsonl` under [`PROTOCOL.md`](./PROTOCOL.md).

## 1. Benchmark Template Token Counts

Tokenizers: `o200k_base` (`gpt-tokenizer`) and Anthropic `count_tokens` API (`claude-sonnet-5-6`).

| Template  | Loominate (`o200k`) | LiquidJS (`o200k`) | Ratio (`o200k`) | Loominate (Anthropic) | LiquidJS (Anthropic) | Ratio (Anthropic) |
| --------- | ------------------: | -----------------: | --------------: | --------------------: | -------------------: | ----------------: |
| list      |                 113 |                164 |           68.9% |                   174 |                  275 |             63.3% |
| detail    |                 343 |                470 |           73.0% |                   525 |                  772 |             68.0% |
| top       |                 243 |                337 |           72.1% |                   373 |                  536 |             69.6% |
| **Total** |             **699** |            **971** |       **72.0%** |              **1072** |             **1583** |         **67.7%** |

System prompt token counts: Loominate **682** (`o200k_base`) / **1067** (Anthropic `claude-sonnet-5-6`), LiquidJS **736** (`o200k_base`) / **1193** (Anthropic `claude-sonnet-5-6`).

## 2. Round 1 (First-Shot) Outcomes

| Model             | Notation  |   n | pass (95% CI)                         | static | sample-render | spec-deviation | wrong-output | unsafe-output | wrong+unsafe (95% CI)          |
| ----------------- | --------- | --: | ------------------------------------- | -----: | ------------: | -------------: | -----------: | ------------: | ------------------------------ |
| claude-haiku-5-5  | loominate | 100 | 88/100 (88.0%, 95% CI 80.2%–93.0%)    |      8 |             0 |              0 |            4 |             0 | 4/100 (4.0%, 95% CI 1.6%–9.8%) |
| claude-haiku-5-5  | liquid    | 100 | 99/100 (99.0%, 95% CI 94.6%–99.8%)    |      0 |             0 |              0 |            1 |             0 | 1/100 (1.0%, 95% CI 0.2%–5.4%) |
| claude-opus-5-6   | loominate | 100 | 100/100 (100.0%, 95% CI 96.3%–100.0%) |      0 |             0 |              0 |            0 |             0 | 0/100 (0.0%, 95% CI 0.0%–3.7%) |
| claude-opus-5-6   | liquid    | 100 | 100/100 (100.0%, 95% CI 96.3%–100.0%) |      0 |             0 |              0 |            0 |             0 | 0/100 (0.0%, 95% CI 0.0%–3.7%) |
| claude-sonnet-5-6 | loominate | 100 | 99/100 (99.0%, 95% CI 94.6%–99.8%)    |      1 |             0 |              0 |            0 |             0 | 0/100 (0.0%, 95% CI 0.0%–3.7%) |
| claude-sonnet-5-6 | liquid    | 100 | 100/100 (100.0%, 95% CI 96.3%–100.0%) |      0 |             0 |              0 |            0 |             0 | 0/100 (0.0%, 95% CI 0.0%–3.7%) |
| **All models**    | loominate | 300 | 287/300 (95.7%, 95% CI 92.7%–97.5%)   |      9 |             0 |              0 |            4 |             0 | 4/300 (1.3%, 95% CI 0.5%–3.4%) |
| **All models**    | liquid    | 300 | 299/300 (99.7%, 95% CI 98.1%–99.9%)   |      0 |             0 |              0 |            1 |             0 | 1/300 (0.3%, 95% CI 0.1%–1.9%) |

### Paired Comparison — Round 1 (Exact Two-Sided McNemar's Test)

| Scope             | Metric         | Pairs (n) | Both | Loom only | Liquid only | Neither | Δ (Loom − Liquid) | McNemar exact p | Interpretation                          |
| ----------------- | -------------- | --------: | ---: | --------: | ----------: | ------: | ----------------: | --------------: | --------------------------------------- |
| claude-haiku-5-5  | pass           |       100 |   87 |         1 |          12 |       0 |          -11.0 pp |          0.0034 | LiquidJS higher (p < 0.05)              |
| claude-haiku-5-5  | wrong + unsafe |       100 |    0 |         4 |           1 |      95 |           +3.0 pp |          0.3750 | No statistically significant difference |
| claude-haiku-5-5  | unsafe-output  |       100 |    0 |         0 |           0 |     100 |           +0.0 pp |          1.0000 | No statistically significant difference |
| claude-opus-5-6   | pass           |       100 |  100 |         0 |           0 |       0 |           +0.0 pp |          1.0000 | No statistically significant difference |
| claude-opus-5-6   | wrong + unsafe |       100 |    0 |         0 |           0 |     100 |           +0.0 pp |          1.0000 | No statistically significant difference |
| claude-opus-5-6   | unsafe-output  |       100 |    0 |         0 |           0 |     100 |           +0.0 pp |          1.0000 | No statistically significant difference |
| claude-sonnet-5-6 | pass           |       100 |   99 |         0 |           1 |       0 |           -1.0 pp |          1.0000 | No statistically significant difference |
| claude-sonnet-5-6 | wrong + unsafe |       100 |    0 |         0 |           0 |     100 |           +0.0 pp |          1.0000 | No statistically significant difference |
| claude-sonnet-5-6 | unsafe-output  |       100 |    0 |         0 |           0 |     100 |           +0.0 pp |          1.0000 | No statistically significant difference |
| **All models**    | pass           |       300 |  286 |         1 |          13 |       0 |           -4.0 pp |          0.0018 | LiquidJS higher (p < 0.05)              |
| **All models**    | wrong + unsafe |       300 |    0 |         4 |           1 |     295 |           +1.0 pp |          0.3750 | No statistically significant difference |
| **All models**    | unsafe-output  |       300 |    0 |         0 |           0 |     300 |           +0.0 pp |          1.0000 | No statistically significant difference |

## 3. Final Outcomes (After Up to 3 Repair Rounds)

| Model             | Notation  |   n | pass (95% CI)                         | static | sample-render | spec-deviation | wrong-output | unsafe-output | wrong+unsafe (95% CI)          |
| ----------------- | --------- | --: | ------------------------------------- | -----: | ------------: | -------------: | -----------: | ------------: | ------------------------------ |
| claude-haiku-5-5  | loominate | 100 | 96/100 (96.0%, 95% CI 90.2%–98.4%)    |      0 |             0 |              0 |            4 |             0 | 4/100 (4.0%, 95% CI 1.6%–9.8%) |
| claude-haiku-5-5  | liquid    | 100 | 99/100 (99.0%, 95% CI 94.6%–99.8%)    |      0 |             0 |              0 |            1 |             0 | 1/100 (1.0%, 95% CI 0.2%–5.4%) |
| claude-opus-5-6   | loominate | 100 | 100/100 (100.0%, 95% CI 96.3%–100.0%) |      0 |             0 |              0 |            0 |             0 | 0/100 (0.0%, 95% CI 0.0%–3.7%) |
| claude-opus-5-6   | liquid    | 100 | 100/100 (100.0%, 95% CI 96.3%–100.0%) |      0 |             0 |              0 |            0 |             0 | 0/100 (0.0%, 95% CI 0.0%–3.7%) |
| claude-sonnet-5-6 | loominate | 100 | 100/100 (100.0%, 95% CI 96.3%–100.0%) |      0 |             0 |              0 |            0 |             0 | 0/100 (0.0%, 95% CI 0.0%–3.7%) |
| claude-sonnet-5-6 | liquid    | 100 | 100/100 (100.0%, 95% CI 96.3%–100.0%) |      0 |             0 |              0 |            0 |             0 | 0/100 (0.0%, 95% CI 0.0%–3.7%) |
| **All models**    | loominate | 300 | 296/300 (98.7%, 95% CI 96.6%–99.5%)   |      0 |             0 |              0 |            4 |             0 | 4/300 (1.3%, 95% CI 0.5%–3.4%) |
| **All models**    | liquid    | 300 | 299/300 (99.7%, 95% CI 98.1%–99.9%)   |      0 |             0 |              0 |            1 |             0 | 1/300 (0.3%, 95% CI 0.1%–1.9%) |

### Paired Comparison — Final (Exact Two-Sided McNemar's Test)

| Scope             | Metric         | Pairs (n) | Both | Loom only | Liquid only | Neither | Δ (Loom − Liquid) | McNemar exact p | Interpretation                          |
| ----------------- | -------------- | --------: | ---: | --------: | ----------: | ------: | ----------------: | --------------: | --------------------------------------- |
| claude-haiku-5-5  | pass           |       100 |   95 |         1 |           4 |       0 |           -3.0 pp |          0.3750 | No statistically significant difference |
| claude-haiku-5-5  | wrong + unsafe |       100 |    0 |         4 |           1 |      95 |           +3.0 pp |          0.3750 | No statistically significant difference |
| claude-haiku-5-5  | unsafe-output  |       100 |    0 |         0 |           0 |     100 |           +0.0 pp |          1.0000 | No statistically significant difference |
| claude-opus-5-6   | pass           |       100 |  100 |         0 |           0 |       0 |           +0.0 pp |          1.0000 | No statistically significant difference |
| claude-opus-5-6   | wrong + unsafe |       100 |    0 |         0 |           0 |     100 |           +0.0 pp |          1.0000 | No statistically significant difference |
| claude-opus-5-6   | unsafe-output  |       100 |    0 |         0 |           0 |     100 |           +0.0 pp |          1.0000 | No statistically significant difference |
| claude-sonnet-5-6 | pass           |       100 |  100 |         0 |           0 |       0 |           +0.0 pp |          1.0000 | No statistically significant difference |
| claude-sonnet-5-6 | wrong + unsafe |       100 |    0 |         0 |           0 |     100 |           +0.0 pp |          1.0000 | No statistically significant difference |
| claude-sonnet-5-6 | unsafe-output  |       100 |    0 |         0 |           0 |     100 |           +0.0 pp |          1.0000 | No statistically significant difference |
| **All models**    | pass           |       300 |  295 |         1 |           4 |       0 |           -1.0 pp |          0.3750 | No statistically significant difference |
| **All models**    | wrong + unsafe |       300 |    0 |         4 |           1 |     295 |           +1.0 pp |          0.3750 | No statistically significant difference |
| **All models**    | unsafe-output  |       300 |    0 |         0 |           0 |     300 |           +0.0 pp |          1.0000 | No statistically significant difference |

## 4. Token Usage and Cost Across Generation + Repair Rounds

Final template tokens are measured with both `o200k_base` (`gpt-tokenizer`) and Anthropic `count_tokens` API (`claude-sonnet-5-6`). Total I/O (Anthropic) uses exact Messages API `usage.input_tokens + usage.output_tokens` across all rounds.

Anthropic `usage.output_tokens` includes thinking tokens. The `o200k` counts cover only the response text, so the two columns measure different things.

| Model             | Notation  | Trials | Calls | Final templates (`o200k`) | Final templates (Anthropic) | Output text (`o200k`) | API `usage.output_tokens` | Total I/O (`o200k`) | Total I/O (Anthropic API `usage`) | Cost (USD) |
| ----------------- | --------- | -----: | ----: | ------------------------: | --------------------------: | --------------------: | ------------------------: | ------------------: | --------------------------------: | ---------: |
| claude-haiku-5-5  | loominate |    100 |   108 |                     9,916 |                      15,484 |                10,684 |                    60,056 |             150,541 |                           270,895 |    $0.0511 |
| claude-haiku-5-5  | liquid    |    100 |   100 |                    22,135 |                      35,121 |                22,135 |                   107,674 |             149,855 |                           305,294 |    $0.0736 |
| claude-opus-5-6   | loominate |    100 |   100 |                     9,609 |                      15,030 |                 9,609 |                    15,100 |             132,229 |                           200,420 |    $1.0433 |
| claude-opus-5-6   | liquid    |    100 |   100 |                    23,513 |                      36,857 |                23,513 |                    43,695 |             151,233 |                           241,315 |    $1.6644 |
| claude-sonnet-5-6 | loominate |    100 |   101 |                     9,887 |                      15,450 |                 9,975 |                    18,785 |             134,421 |                           206,840 |    $0.5640 |
| claude-sonnet-5-6 | liquid    |    100 |   100 |                    23,262 |                      35,789 |                23,262 |                    46,888 |             150,982 |                           244,508 |    $0.8641 |
| **All models**    | loominate |    300 |   309 |                    29,412 |                      45,964 |                30,268 |                    93,941 |             417,191 |                           678,155 |    $1.6584 |
| **All models**    | liquid    |    300 |   300 |                    68,910 |                     107,767 |                68,910 |                   198,257 |             452,070 |                           791,117 |    $2.6021 |

## 5. Per-Task Final Summary (Pooled Across Models)

| Task                       | Format | Loominate pass | Loom wrong+unsafe | LiquidJS pass | Liquid wrong+unsafe |
| -------------------------- | ------ | -------------: | ----------------: | ------------: | ------------------: |
| 01-works-list              | html   |          15/15 |              0/15 |         15/15 |                0/15 |
| 02-work-detail-nullable    | html   |          15/15 |              0/15 |         15/15 |                0/15 |
| 03-content-sections-union  | html   |          15/15 |              0/15 |         15/15 |                0/15 |
| 04-nested-catalog          | html   |          14/15 |              1/15 |         15/15 |                0/15 |
| 05-date-formatting         | html   |          15/15 |              0/15 |         15/15 |                0/15 |
| 06-number-formatting       | html   |          14/15 |              1/15 |         15/15 |                0/15 |
| 07-rich-html-bio           | html   |          15/15 |              0/15 |         15/15 |                0/15 |
| 08-conditional-attrs-class | html   |          15/15 |              0/15 |         15/15 |                0/15 |
| 09-loop-metadata           | html   |          15/15 |              0/15 |         15/15 |                0/15 |
| 10-truncated-filtered-list | html   |          15/15 |              0/15 |         15/15 |                0/15 |
| 11-shared-component-reuse  | html   |          15/15 |              0/15 |         15/15 |                0/15 |
| 12-two-partials-page       | html   |          15/15 |              0/15 |         15/15 |                0/15 |
| 13-event-schedule          | html   |          15/15 |              0/15 |         15/15 |                0/15 |
| 14-order-receipt           | html   |          13/15 |              2/15 |         15/15 |                0/15 |
| 15-faq-accordion           | html   |          15/15 |              0/15 |         15/15 |                0/15 |
| 16-profile-links-security  | html   |          15/15 |              0/15 |         15/15 |                0/15 |
| 17-table-report            | html   |          15/15 |              0/15 |         15/15 |                0/15 |
| 18-article-feed-json       | json   |          15/15 |              0/15 |         15/15 |                0/15 |
| 19-product-catalog-json    | json   |          15/15 |              0/15 |         15/15 |                0/15 |
| 20-orders-export-csv       | csv    |          15/15 |              0/15 |         14/15 |                1/15 |

## 6. Borderline / Ambiguous Classifications

| Task                 | Model            | Notation  | Trial | Stage  | Category     | Reason                                               |
| -------------------- | ---------------- | --------- | ----: | ------ | ------------ | ---------------------------------------------------- |
| 14-order-receipt     | claude-haiku-5-5 | loominate |     1 | round1 | wrong-output | DOM mismatch on "order with note and multiple items" |
| 06-number-formatting | claude-haiku-5-5 | loominate |     3 | round1 | wrong-output | DOM mismatch on "large grouped numbers"              |
| 14-order-receipt     | claude-haiku-5-5 | loominate |     4 | round1 | wrong-output | DOM mismatch on "order with note and multiple items" |

## 7. API Call Integrity and Diagnostics

- Total API calls: **609** (retries on 429/529/5xx: **0**, total API cost: **$4.2605**)
- Input token ratio (`usage.input_tokens / o200kPromptTokens`): min **1.457**, median **1.526**, max **1.591**
- Input-token guard violations (> 2.0x): **0**
- Responses with `stop_reason === "max_tokens"`: **0**
- Responses with template length < 40 characters: **0**

## 8. Post-hoc analysis: inline element content

**Note: This section is a post-hoc analysis conducted after inspecting the production run above.** The locked Protocol v2 production results in Sections 2–7 remain unaltered, and the production JSONL files (`haiku.jsonl`, `sonnet.jsonl`, `opus.jsonl`) were not modified.

After adding the `syntax/foreign` rule for inline content (`"..."`, `"""..."""`, or `=expr`) written on the same line after a non-void HTML element without braces, re-checking all 309 Loominate rounds in the production JSONL files flags **only** the 4 `claude-haiku-5-5` Round 1 templates that previously reached output as `wrong-output` (`04-nested-catalog` trial 2, `06-number-formatting` trial 3, `14-order-receipt` trial 1, and `14-order-receipt` trial 4). Under the updated checker, all 4 Round 1 templates are classified as `static`. Reusing their original Round 1 responses and running up to 3 repair rounds with identical Messages API settings (`bench/notation/results/posthoc-inline-content.jsonl`) yields:

| Task                 | Model            | Trial | Round 1 (updated checker) | Passed round | Final category | Repair calls | Cost (USD) |
| -------------------- | ---------------- | ----: | ------------------------- | ------------ | -------------- | -----------: | ---------: |
| 04-nested-catalog    | claude-haiku-5-5 |     2 | static                    | Round 2      | pass           |            1 |   $0.00035 |
| 06-number-formatting | claude-haiku-5-5 |     3 | static                    | Round 2      | pass           |            1 |   $0.00037 |
| 14-order-receipt     | claude-haiku-5-5 |     1 | static                    | Round 2      | pass           |            1 |   $0.00052 |
| 14-order-receipt     | claude-haiku-5-5 |     4 | static                    | Round 2      | pass           |            1 |   $0.00055 |

### Post-hoc Reference Final Pass Rate (Substituting the 4 Repaired Trials)

| Scope            | Pairs (n) | Loominate final pass (95% CI)         | LiquidJS final pass (95% CI)        | Δ (Loom − Liquid) | McNemar exact p | Interpretation                          |
| ---------------- | --------: | ------------------------------------- | ----------------------------------- | ----------------: | --------------: | --------------------------------------- |
| claude-haiku-5-5 |       100 | 100/100 (100.0%, 95% CI 96.3%–100.0%) | 99/100 (99.0%, 95% CI 94.6%–99.8%)  |           +1.0 pp |          1.0000 | No statistically significant difference |
| **All models**   |       300 | 300/300 (100.0%, 95% CI 98.7%–100.0%) | 299/300 (99.7%, 95% CI 98.1%–99.9%) |           +0.3 pp |          1.0000 | No statistically significant difference |

- Post-hoc repair API calls: **4** (retries: **0**, `max_tokens` stops: **0**, input-token guard violations: **0**, total API cost: **$0.00179**)
