/**
 * Single place that shapes every API response, so all endpoints return a
 * consistent envelope:
 *   { success: true,  message, data, meta? }
 *   { success: false, message, code, errors }
 */

const sendSuccess = (res, { statusCode = 200, message = "OK", data = null, meta }) => {
  const body = { success: true, message, data };
  // Omitted rather than null on non-list endpoints: a client checking for
  // `meta` to decide whether to render pagination should not have to also
  // check whether it is populated.
  if (meta) body.meta = meta;
  return res.status(statusCode).json(body);
};

const sendError = (
  res,
  { statusCode = 500, message = "Internal server error", code = "INTERNAL", errors = [] }
) => res.status(statusCode).json({ success: false, message, code, errors });

/**
 * Pagination block for list endpoints. Derived in one place so `totalPages`
 * and the two boolean hints can never disagree with each other across
 * endpoints that each worked them out themselves.
 */
const buildMeta = ({ page, limit, total }) => {
  const totalPages = Math.max(1, Math.ceil(total / limit));
  return {
    page,
    limit,
    total,
    totalPages,
    hasNextPage: page < totalPages,
    hasPreviousPage: page > 1,
  };
};

module.exports = { sendSuccess, sendError, buildMeta };
