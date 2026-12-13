-- 010_vector_indexes.sql
-- Adds HNSW cosine-distance indexes for policy passages and product descriptions.
-- On small tables (< a few thousand rows), Postgres rightly prefers an exact
-- sequential scan; HNSW begins to matter as the passage table grows.

CREATE INDEX IF NOT EXISTS idx_policy_passages_embedding_hnsw
  ON policy_passages USING hnsw (embedding vector_cosine_ops);

CREATE INDEX IF NOT EXISTS idx_products_description_embedding_hnsw
  ON products USING hnsw (description_embedding vector_cosine_ops);
