/*
 * Vector storage for semantic search, RAG and summary clustering.
 *
 * Vectors live in the tables they describe rather than in a separate store,
 * for one decisive reason: browse filters on price, guest count, amenities and
 * date availability at the same time as it searches. A vector index in a
 * different system would mean fetching a top-k and then discovering most of it
 * fails the filters — this way one query does both, and a review and its
 * embedding commit in the same transaction.
 *
 * Dimension is 384, fixed by the model (Xenova/all-MiniLM-L6-v2). It is not a
 * config value: vector(N) is a fixed-width type, so changing models to one
 * with a different width is an ALTER plus a full re-embed. The number is
 * mirrored in config/constants.js as EMBEDDING.DIMENSIONS and the service
 * asserts against it at startup.
 */

CREATE EXTENSION IF NOT EXISTS vector;

/*
 * The provenance columns, and why each earns its place.
 *
 * Vectors from two different models are not comparable — not "less accurate",
 * meaningless. Different geometry, different training. Nothing errors when
 * they are mixed; searches just quietly return nonsense. These columns make
 * that condition visible and fixable instead of silent.
 *
 *   embedding_model  which model produced this vector. After a model change,
 *                    this is how the backfill finds the rows still to redo.
 *   embedded_at      when. Useful for spotting a half-finished backfill.
 *   content_hash     sha256 of the exact text that was embedded — not of the
 *                    row. An edited review must be re-embedded; an unchanged
 *                    one must not be. Without this the backfill either
 *                    re-embeds everything on every run or misses edits.
 */
ALTER TABLE reviews
  ADD COLUMN IF NOT EXISTS embedding       vector(384),
  ADD COLUMN IF NOT EXISTS embedding_model TEXT,
  ADD COLUMN IF NOT EXISTS embedded_at     TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS content_hash    TEXT;

ALTER TABLE listings
  ADD COLUMN IF NOT EXISTS embedding       vector(384),
  ADD COLUMN IF NOT EXISTS embedding_model TEXT,
  ADD COLUMN IF NOT EXISTS embedded_at     TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS content_hash    TEXT;

/*
 * The backfill's whole query plan: "which rows still need a vector".
 *
 * Partial, so it indexes only the rows that are missing one — which is every
 * row on the first run and none of them on the steady state. A full index on a
 * column that is almost never NULL would be pure overhead.
 */
CREATE INDEX IF NOT EXISTS reviews_needs_embedding_idx
  ON reviews (id) WHERE embedding IS NULL;

CREATE INDEX IF NOT EXISTS listings_needs_embedding_idx
  ON listings (id) WHERE embedding IS NULL;

/*
 * The lexical half of hybrid search.
 *
 * Embeddings are excellent at meaning and bad at exactness: a guest searching
 * for a listing by name, or for a street, gets semantically "nearby" results
 * and misses the exact match sitting right there. Keeping a full-text index
 * alongside the vector one and fusing the two rankings fixes that, and is the
 * single biggest quality win available here.
 *
 * GENERATED ... STORED rather than a trigger: PostgreSQL maintains it, there
 * is no write path to remember to update, and it cannot drift from the columns
 * it is built from.
 */
ALTER TABLE listings
  ADD COLUMN IF NOT EXISTS search_tsv tsvector
  GENERATED ALWAYS AS (
    to_tsvector('english',
      coalesce(title, '')       || ' ' ||
      coalesce(city, '')        || ' ' ||
      coalesce(region, '')      || ' ' ||
      coalesce(country, '')     || ' ' ||
      coalesce(property_type,'')|| ' ' ||
      coalesce(description, ''))
  ) STORED;

CREATE INDEX IF NOT EXISTS listings_search_tsv_idx
  ON listings USING gin (search_tsv);

/*
 * Deliberately no HNSW or IVFFlat index yet.
 *
 * An exact scan over a few thousand 384-dimension vectors is single-digit
 * milliseconds, and an approximate index at this size buys nothing measurable
 * while introducing a recall problem that does not announce itself. Worse,
 * ANN indexes interact badly with the WHERE clauses this schema exists to
 * support: a graph walk that collects global nearest neighbours and then
 * discards everything failing `listing_id = $1` can return four rows where
 * eight were asked for, with no error.
 *
 * Add one when EXPLAIN ANALYZE on a real query says the scan is the problem:
 *
 *   CREATE INDEX reviews_embedding_idx ON reviews
 *     USING hnsw (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64);
 *
 * The operator class must match the operator used in ORDER BY (<=> is cosine,
 * so vector_cosine_ops). A mismatch is not an error — the index is simply
 * ignored and the scan runs anyway.
 */
