const multer = require("multer");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const ApiError = require("../utils/apiError");
const { HTTP_STATUS, UPLOAD } = require("../config/constants");

fs.mkdirSync(UPLOAD.DESTINATION, { recursive: true });

/**
 * Multer upload middleware (image uploads).
 * Usage on a route: upload.single("photo") or upload.array("photos", 10).
 * Files land in uploads/ with a random name; only images are accepted.
 */
const storage = multer.diskStorage({
  destination: UPLOAD.DESTINATION,
  filename: (_req, file, cb) => {
    const name = `${Date.now()}-${crypto.randomBytes(6).toString("hex")}${path.extname(file.originalname)}`;
    cb(null, name);
  },
});

const fileFilter = (_req, file, cb) => {
  if (UPLOAD.ALLOWED_MIME_TYPES.includes(file.mimetype)) return cb(null, true);
  return cb(
    new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      `Unsupported file type: ${file.mimetype}. Allowed: ${UPLOAD.ALLOWED_MIME_TYPES.join(", ")}`
    )
  );
};

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: UPLOAD.MAX_FILE_SIZE_BYTES },
});

module.exports = upload;
