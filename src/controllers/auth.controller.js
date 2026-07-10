const authService = require("../services/auth.service");
const asyncHandler = require("../utils/asyncHandler");
const { sendSuccess } = require("../utils/response");
const { HTTP_STATUS } = require("../config/constants");

const register = asyncHandler(async (req, res) => {
  const data = await authService.register(req.body);
  sendSuccess(res, {
    statusCode: HTTP_STATUS.CREATED,
    message: "Account created",
    data,
  });
});

const login = asyncHandler(async (req, res) => {
  const data = await authService.login(req.body);
  sendSuccess(res, { message: "Signed in", data });
});

const me = asyncHandler(async (req, res) => {
  const data = await authService.getCurrentUser(req.user.sub);
  sendSuccess(res, { message: "Current user", data });
});

module.exports = { register, login, me };
