# Step 08 — Search by Meaning with pgvector: Citations and Abstention

Live server: **https://learn-mcp-step-08.ubaidkamal62.workers.dev/mcp**

## Purpose

Add search by meaning to Stockroom's multi-tenant sales server: policy passages and product descriptions are embedded with bge-m3 and stored in pgvector inside the same Neon databases and the same row-level security as the rest of the business data, so every company can ask a question in its own words, get an answer that cites the document and line, and get a plain abstention when the documents do not cover it.

## What we built and how

- **`db/migrations/009_pgvector_search.sql`**: enables the `vector` extension and creates `policy_documents` and `policy_passages` (`org_id`, `document_id`, `line`, `content`, `embedding vector(1024)`) with `ENABLE` + `FORCE ROW LEVEL SECURITY` and `USING`/`WITH CHECK` on `current_setting('app.tenant_id', true)`. It also adds `description` and `description_embedding vector(1024)` to `products`, grants only SELECT/INSERT/UPDATE/DELETE to the connector role, and writes one plain-sentence description per sample product.
- **`db/migrations/010_vector_indexes.sql`**: HNSW indexes with `vector_cosine_ops` on both embedding columns, so near-neighbour search stays fast as the corpus grows.
- **`src/embeddings.ts`**: `@cf/baai/bge-m3` through the Worker's `AI` binding, a hard check that every vector has 1,024 numbers, a deterministic test embedder selected by `EMBEDDER_MODE=test`, and a Workers AI REST client for the scripts.
- **`src/policy-search.ts`**: `searchSalesPolicy` (top three passages above 0.45, otherwise abstain), `findProductsByMeaning` (top results above 0.55, otherwise abstain), and `upsertPolicyDocument` (one passage per non-empty, non-heading line, replaced in one transaction).
- **`src/policies-data.ts`**: three numbered policy documents for a standard company (15% new-customer discount, 30-day returns, Net 30) and a stricter set for Beta Wholesale (5%, 14 days, Net 15), plus the sample product descriptions.
- **`scripts/embed.ts`**: `npm run embed` / `embed:prod` embed both demo companies, and `--org <id>` seeds and embeds a real company. `--policy beta` gives an extra company the stricter set, so one account can prove that two companies get two different rules.
- **`scripts/eval-retrieval.ts`** and **`evals/retrieval.json`**: twelve fixed questions, six per company (five answered, one off-topic), reporting found-in-the-top-three and abstain accuracy, exiting non-zero on a drop. The same set runs in CI through `test/policy-search.spec.ts` with the test embedder.
- **`src/index.ts`**: `search_sales_policy`, `find_products` and `add_policy_document` (admin only) registered inside the step 7 tenant transaction, with citations in the text and structured results, and recoverable errors for non-admins and oversized documents.

## How it works

1. During import, a document is split into one passage per rule and each passage is embedded with bge-m3, so a citation points at a rule, not a whole file.
2. On every search, `/mcp` resolves the tenant from the verified token, `routeTenantDb` opens the company's transaction and sets `app.tenant_id`, and only then does the embedding of the question run.
3. The question and the passages use the same model, so cosine distance (`<=>`) measures meaning; forced RLS filters every row to the signed-in company even if a query forgot the `org_id` predicate.
4. Above the threshold the tool returns up to three passages with document, line and similarity; below it the tool returns `abstained: true`, and the tool description tells the model to say the policies do not cover the question.

## Test results

- `npm run typecheck` (`cf workers types && tsc`): **passed** (0 errors).
- `npm test` (`vitest run`): **7 test files, 41/41 tests passed**, including the pgvector schema/RLS tests, a cross-company passage test under the connector role, the document-replacement test and the retrieval question set with the test embedder.
- `npm run build` (`cf build`): **passed**.
- `npm run eval:retrieval` (test embedder, threshold 0.45): **found in top 3: 10/10 (100%), abstain accuracy: 2/2 (100%)**.
- `npm run eval:retrieval:prod` (real bge-m3 against the live Neon databases, threshold 0.45): **found in top 3: 10/10 (100%), abstain accuracy: 2/2 (100%)**; matching passage similarities ran from 0.5971 to 0.8013, and both off-topic questions stayed below 0.45.
- Product threshold: 0.55, chosen from measurements with bge-m3 (real product questions scored 0.56–0.80; “something for keeping vaccines cold” topped out at 0.4497 and correctly abstains).
- `EXPLAIN ANALYZE` at this size (18 passages in total, 9 per company) uses the primary-key index scan or a sequential scan plus a top-N sort, not the HNSW index: at 9 rows sorting is cheaper. The HNSW indexes are in place and start to matter once a company reaches thousands of passages, when the sort cost grows and near-neighbour search wins.
- Word search compared with meaning search on product codes: `ILIKE` on name and description returned nothing for `prod_scanner`, `prod_labels`, `prod_tape` and `prod_scale`, because those values are not words in the text, while meaning search ranked the right product first each time. Product-code cases are not in the twelve-question policy set, so no hybrid search was added.
- Cost estimate per 1,000 passages: about 4 KB per 1,024-dimension vector, plus text and HNSW links, so roughly 6 MB of storage; bge-m3 lists at $0.012 per million input tokens, so 1,000 short passages (about 20,000 tokens) cost well under a cent.

## End-to-end status

- D1 `learn-mcp-step-08-auth` (`8d129332-0222-4e64-b09e-ce464c6c7a57`) is created with migrations `0001`–`0002` applied.
- KV `learn-mcp-step-08-settings` (`13f1b37d6c904977859873d68d579cd5`) is created.
- Neon databases `neondb_step08` and `neondb_step08_enterprise` exist on the step 7 shared and enterprise hosts (the step 7 branch could not be branched again without a Neon API key, so each step 08 database is a separate database on the same host). Migrations `001`–`010` are applied to the production and local copies.
- Hyperdrive `learn-mcp-step-08` (`2bf708e17e4e4186838ca67ab93778be`) and `learn-mcp-step-08-enterprise` (`607ce41fe1284f4690429bd0165a7dd1`) are created with query caching disabled.
- The least-privilege role `stockroom_connector_step08` (`NOBYPASSRLS`, `NOSUPERUSER`) has a password, and a connector-role check read 16 orders and saw both forced-RLS tables on the shared database.
- Policies and product descriptions are embedded with real bge-m3 for `org_demo_stockroom` and `org_beta_wholesale`, and the live retrieval eval passes.
- The Worker `learn-mcp-step-08` is deployed (version `f3901776-7b85-4cb7-8c79-6babdfcc0c1c`), and `/mcp` without a token answers `401` with the OAuth protected-resource metadata.
- Pending by hand: sign in from Claude and ChatGPT, seed your own company (see below), take the screenshots, record the defence video and tag the commit.

## Manual test prompts

First sign in from Claude so your company exists, then find its id and load its data:

```text
npx cf d1 query 8d129332-0222-4e64-b09e-ce464c6c7a57 --sql "SELECT id, name FROM organization"
npm run embed:prod -- --org <your_org_id>
```

- **Claude:** `Search our sales policy for the discount a rep can give a new customer, and cite the document and line. Then ask whether we offer drone delivery to the moon and tell me plainly if our policies don't cover it. Then find products for sealing shipping boxes and for keeping vaccines cold, and tell me which search found nothing.`
- **ChatGPT:** `Use our sales policy to answer how long a customer has to return an opened item, with the citation. Then tell me what our policy allows for a 40% discount on a first order. Then find a wireless barcode scanner for inventory and a product for keeping vaccines cold.`

For the two-company check, sign up a second account in a private window (the clients share the browser session, so use incognito for the second company), load it with the stricter set, and ask both companies the same discount question:

```text
npm run embed:prod -- --org <second_org_id> --policy beta
```

## Reflection

- **What I learned:** Keeping passages in the same tables and under the same row-level security as the rest of the data means semantic search adds no new boundary to secure; the tenant transaction already decides what can be seen.
- **What was hard and how I got past it:** Splitting documents so a citation points at exactly one rule, and picking thresholds from measurements rather than guesses. Running the retrieval set with the deterministic test embedder first, then repeating it with real bge-m3, showed which numbers were real.
- **What I will learn next on my own:** How to add hybrid search safely, so exact product codes and meaning search agree, and how to measure that change without weakening the abstention.
