const ApiError = require("../utils/apiError");
const { HTTP_STATUS } = require("../config/constants");
const ERROR_CODES = require("../config/errorCodes");

/**
 * Runs the Joi schemas defined in src/validations against the request.
 *
 * A "schema" here is an object with any of: { params, query, body }, each being
 * a Joi schema. Validated (and stripped) values replace the originals so
 * handlers only ever see coerced, known-shaped input.
 *
 * Failures are reported field by field — the frontend binds each message to
 * the input it came from, which a single combined string cannot support.
 */
const validate = (schema) => (req, _res, next) => {
  const errors = [];

  for (const key of ["params", "query", "body"]) {
    if (!schema[key]) continue;
    const { value, error } = schema[key].validate(req[key], {
      abortEarly: false,
      stripUnknown: true,
    });
    if (error) {
      errors.push(
        ...error.details.map((d) => ({
          field: d.path.join("."),
          message: d.message.replace(/"/g, ""),
        }))
      );
    } else {
      req[key] = value;
    }
  }

  if (errors.length > 0) {
    return next(
      new ApiError(
        HTTP_STATUS.BAD_REQUEST,
        "Please check the highlighted fields",
        errors,
        ERROR_CODES.VALIDATION_FAILED
      )
    );
  }
  return next();
};

module.exports = validate;
