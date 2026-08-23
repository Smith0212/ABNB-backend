const nodemailer = require("nodemailer");
const env = require("../config/env");
const logger = require("../utils/logger");
const { OTP } = require("../config/constants");

/**
 * Outbound mail for one-time codes.
 *
 * Two rules shape this file:
 *
 * 1. **Delivery never fails a request.** Signup creates an account and sends a
 *    verification code; if the mail server is unreachable, the account must
 *    still exist and the caller must still get their tokens. Every send
 *    therefore resolves — a failure is logged and reported in the return
 *    value, never thrown.
 *
 * 2. **Development needs no SMTP at all.** With no SMTP_HOST configured the
 *    message is written to the console, code included, so the entire signup
 *    and password-reset journey is walkable on a laptop. That fallback is
 *    refused outside development, where silently logging codes instead of
 *    sending them would be a security hole rather than a convenience.
 */

let transporter = null;

const getTransporter = () => {
  if (!env.mail.enabled) return null;
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: env.mail.host,
      port: env.mail.port,
      secure: env.mail.secure,
      auth: env.mail.user ? { user: env.mail.user, pass: env.mail.password } : undefined,
    });
  }
  return transporter;
};

const minutes = Math.round(OTP.TTL_SECONDS / 60);

const TEMPLATES = {
  email_verify: (code, name) => ({
    subject: `${code} is your ABNB verification code`,
    text: [
      `Hi ${name},`,
      "",
      `Your ABNB verification code is ${code}.`,
      `It expires in ${minutes} minutes.`,
      "",
      "If you didn't create an ABNB account, you can ignore this email.",
    ].join("\n"),
    heading: "Confirm your email",
    body: `Enter this code to finish setting up your account. It expires in ${minutes} minutes.`,
  }),
  forgot_password: (code, name) => ({
    subject: `${code} is your ABNB password reset code`,
    text: [
      `Hi ${name},`,
      "",
      `Your ABNB password reset code is ${code}.`,
      `It expires in ${minutes} minutes.`,
      "",
      "If you didn't ask to reset your password, you can ignore this email —",
      "your password will not change.",
    ].join("\n"),
    heading: "Reset your password",
    body: `Enter this code to choose a new password. It expires in ${minutes} minutes.`,
  }),
};

/** Inline styles only — every mail client strips <style> blocks. */
const renderHtml = ({ heading, body, code, name }) => `
<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:480px;margin:0 auto;padding:32px 24px;color:#222">
  <h1 style="font-size:22px;font-weight:600;margin:0 0 16px">${heading}</h1>
  <p style="font-size:15px;line-height:1.6;margin:0 0 24px">Hi ${name}, ${body}</p>
  <div style="font-size:32px;font-weight:700;letter-spacing:8px;text-align:center;padding:20px;background:#f7f7f7;border-radius:12px;margin:0 0 24px">${code}</div>
  <p style="font-size:13px;line-height:1.6;color:#717171;margin:0">
    If you didn't request this, you can safely ignore this email.
  </p>
</div>`.trim();

/**
 * @returns {Promise<{ delivered: boolean, transport: string }>} never rejects.
 */
async function sendOtpEmail({ to, name, code, purpose }) {
  const template = (TEMPLATES[purpose] ?? TEMPLATES.forgot_password)(code, name);
  const mail = {
    from: env.mail.from,
    to,
    subject: template.subject,
    text: template.text,
    html: renderHtml({ ...template, code, name }),
  };

  const transport = getTransporter();

  if (!transport) {
    if (env.nodeEnv === "production") {
      logger.error(
        `Refusing to log an OTP for ${to}: no SMTP configured in production. ` +
          "Set SMTP_HOST or the code cannot reach the user."
      );
      return { delivered: false, transport: "none" };
    }
    logger.info(
      `\n[MAIL:console] to=${to}\n` +
        `  subject: ${template.subject}\n` +
        `  code:    ${code}\n` +
        `  (no SMTP_HOST configured — printed here instead)\n`
    );
    return { delivered: true, transport: "console" };
  }

  try {
    await transport.sendMail(mail);
    logger.info(`[MAIL] Sent ${purpose} code to ${to}`);
    return { delivered: true, transport: "smtp" };
  } catch (err) {
    // Deliberately swallowed. The caller has already committed its
    // transaction; turning a mail outage into a failed signup would lose the
    // account rather than just the email.
    logger.error(`[MAIL] Failed to send ${purpose} code to ${to}: ${err.message}`);
    return { delivered: false, transport: "smtp" };
  }
}

module.exports = { sendOtpEmail };
