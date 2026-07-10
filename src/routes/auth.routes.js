const { Router } = require("express");
const authController = require("../controllers/auth.controller");
const authValidation = require("../validations/auth.validation");
const validate = require("../middlewares/validate.middleware");
const authenticate = require("../middlewares/auth.middleware");

const router = Router();

router.post("/register", validate(authValidation.register), authController.register);
router.post("/login", validate(authValidation.login), authController.login);
router.get("/me", authenticate, authController.me);

module.exports = router;
