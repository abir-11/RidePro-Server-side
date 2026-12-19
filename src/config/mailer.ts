import nodemailer, { type Transporter } from "nodemailer";
import type SMTPPool from "nodemailer/lib/smtp-pool";
import { env } from "./env";

let current: { key: string; transporter: Transporter } | undefined;

/**
 * The Nodemailer connection to Gmail. Gmail needs an App Password in EMAIL_PASS, not the account's password.
 * Made on first use and kept, so several emails share one connection.
 */
export function mailer(): Transporter {
  const { user, pass, host, port } = env.email;
  const key = [user, pass, host, port].join("\n");
  if (current?.key !== key) {
    current?.transporter.close();
    const secure = port === 465;
    current = {
      key,
      transporter: nodemailer.createTransport({
        host,
        port,
        secure,
        // Never send the password over an unencrypted connection, except to a mail server on this machine.
        requireTLS: !secure && !["localhost", "127.0.0.1"].includes(host),
        auth: { user, pass },
        // Serverless hosts freeze between requests, which breaks connections that stay open.
        pool: !env.serverless,
        maxConnections: 2,
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 20_000,
      } as SMTPPool.Options),
    };
  }
  return current.transporter;
}

export function closeMailer() {
  current?.transporter.close();
  current = undefined;
}
