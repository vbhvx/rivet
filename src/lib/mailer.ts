import type { Config } from "../config.js";

export interface Mail { to: string; subject: string; text: string }
export interface Mailer {
  send(mail: Mail): Promise<void>;
  /** Recent messages, newest last. Only exposed through /api/dev/outbox outside production. */
  outbox: Array<Mail & { at: string }>;
}

/**
 * Default transport: logs to the console and keeps a small in-memory outbox so the
 * flows (verification, reset, OTP) work with zero setup. For production, implement
 * `send` with your provider (SES, Postmark, Resend, SMTP...).
 */
export function createMailer(cfg: Config): Mailer {
  const outbox: Mailer["outbox"] = [];
  return {
    outbox,
    async send(mail) {
      outbox.push({ ...mail, at: new Date().toISOString() });
      if (outbox.length > 50) outbox.shift();
      if (cfg.NODE_ENV !== "test") console.log(`[mail] to=${mail.to} subject="${mail.subject}"\n${mail.text}\n`);
    },
  };
}
