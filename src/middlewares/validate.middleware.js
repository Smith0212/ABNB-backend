const ApiError = require("../utils/apiError");
const { HTTP_STATUS } = require("../config/constants");

/**
 * Runs the Joi schemas defined in src/validations against the request.
 *
 * A "schema" here is an object with any of: { params, query, body },
 * each being a Joi schema. Validated (and stripped) values replace the
 * originals so controllers only ever see clean input.
 */
const validate = (schema) => (req, _res, next) => {
  const details = [];

  for (const key of ["params", "query", "body"]) {
    if (!schema[key]) continue;
    const { value, error } = schema[key].validate(req[key], {
      abortEarly: false,
      stripUnknown: true,
    });
    if (error) {
      details.push(
        ...error.details.map((d) => ({ field: d.path.join("."), message: d.message }))
      );
    } else {
      req[key] = value;
    }
  }

  if (details.length > 0) {
    return next(new ApiError(HTTP_STATUS.BAD_REQUEST, "Validation failed", details));
  }
  return next();
};

module.exports = validate;
