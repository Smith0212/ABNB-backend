const { Router } = require("express");
const saveController = require("../controllers/save.controller");
const saveValidation = require("../validations/save.validation");
const validate = require("../middlewares/validate.middleware");
const { requireUser } = require("../middlewares/auth.middleware");

/** The wishlist. A verified account on both routes. */
const router = Router();

router.use(requireUser);

router.post("/", validate(saveValidation.setSaved), saveController.setSaved);
router.get("/", validate(saveValidation.listSaved), saveController.listSaved);

module.exports = router;
