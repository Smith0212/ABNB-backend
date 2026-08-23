/**
 * Backfills embeddings for every review and listing that needs one.
 *
 * Idempotent, and cheap to re-run: a row is only embedded when it has no
 * vector, or when the text it was embedded from has changed, or when it was
 * embedded by a different model. Running this against an already-current
 * database does one query and exits.
 *
 * Usage: npm run db:embed
 */
const { pool } = require("../src/config/db");
const logger = require("../src/utils/logger");
const embeddings = require("../src/services/embedding.service");
const { reviewDocument, listingDocument } = require("../src/utils/embeddingDocuments");
const { EMBEDDING } = require("../src/config/constants");

/**
 * Rows whose stored vector is missing, stale, or from another model.
 *
 * `content_hash IS DISTINCT FROM` rather than `!=`: a NULL hash on a row that
 * somehow has a vector must count as needing work, and `NULL != 'abc'` is NULL,
 * which WHERE reads as false. That row would be skipped forever.
 *
 * The hash is computed in JS rather than SQL so that it is byte-identical to
 * what the write path produces — one implementation, in embedding.service.
 */
async function pending(client, table, columns) {
  const { rows } = await client.query(
    `SELECT id, ${columns}
       FROM ${table}
      WHERE embedding IS NULL
         OR embedding_model IS DISTINCT FROM $1
      ORDER BY id`,
    [embeddings.MODEL]
  );
  return rows;
}

/**
 * Embed and store one batch.
 *
 * The UPDATE is driven from a VALUES list joined on id, so a batch of 64 rows
 * is one round trip rather than 64. The vector arrives as a pgvector literal
 * (see embedding.service.toSql) and is cast on the server side.
 */
async function writeBatch(client, table, rows, documents) {
  const vectors = await embeddings.embedDocuments(documents);

  const values = [];
  const params = [];
  rows.forEach((row, i) => {
    const base = i * 4;
    values.push(`($${base + 1}::bigint, $${base + 2}::vector, $${base + 3}::text, $${base + 4}::text)`);
    params.push(row.id, embeddings.toSql(vectors[i]), embeddings.MODEL, embeddings.hashContent(documents[i]));
  });

  await client.query(
    `UPDATE ${table} AS t
        SET embedding       = v.embedding,
            embedding_model = v.model,
            content_hash    = v.hash,
            embedded_at     = now()
       FROM (VALUES ${values.join(", ")}) AS v(id, embedding, model, hash)
      WHERE t.id = v.id`,
    params
  );
}

async function backfill(client, { table, columns, toDocument }) {
  const rows = await pending(client, table, columns);

  if (rows.length === 0) {
    logger.info(`${table}: already current, nothing to embed`);
    return 0;
  }

  logger.info(`${table}: ${rows.length} row(s) to embed`);
  const startedAt = Date.now();

  for (let i = 0; i < rows.length; i += EMBEDDING.BATCH_SIZE) {
    const batch = rows.slice(i, i + EMBEDDING.BATCH_SIZE);
    const documents = batch.map(toDocument);

    // A row with no usable text would embed to whatever the model makes of an
    // empty string — a vector that is close to nothing and retrieves at random.
    // Better to leave it NULL and let the search filter it out.
    const usable = batch.filter((_, j) => documents[j].length > 0);
    const usableDocs = documents.filter((doc) => doc.length > 0);

    if (usable.length > 0) await writeBatch(client, table, usable, usableDocs);

    const done = Math.min(i + EMBEDDING.BATCH_SIZE, rows.length);
    logger.info(`${table}: ${done}/${rows.length}`);
  }

  const elapsed = Date.now() - startedAt;
  logger.info(
    `${table}: embedded ${rows.length} row(s) in ${(elapsed / 1000).toFixed(1)}s ` +
      `(${(elapsed / rows.length).toFixed(0)}ms each)`
  );
  return rows.length;
}

(async () => {
  const client = await pool.connect();

  try {
    // Loaded once up front so the model load time is not attributed to the
    // first batch, and so a missing model fails before any row is touched.
    await embeddings.warm();

    const reviews = await backfill(client, {
      table: "reviews",
      columns: "comment",
      toDocument: reviewDocument,
    });

    /*
     * Listings carry their amenity labels into the document, so the query
     * aggregates them per listing rather than fetching them row by row.
     */
    const listings = await backfill(client, {
      table: "listings",
      columns: `title, property_type, room_type, city, region, country, max_guests, description,
                ARRAY(
                  SELECT a.label FROM listing_amenities la
                    JOIN amenities a ON a.id = la.amenity_id
                   WHERE la.listing_id = listings.id AND la.is_available
                   ORDER BY a.sort_order
                ) AS amenities`,
      toDocument: listingDocument,
    });

    logger.info(`Done. ${reviews} review(s), ${listings} listing(s).`);
  } catch (err) {
    logger.error(err.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
})();
