// Transactional email (password reset codes). Configure SMTP_URL (e.g. smtps://user:pass@smtp.provider.com:465)
// and MAIL_FROM. Without SMTP the code is printed to the server log in development only.
import nodemailer from 'nodemailer';
import { config } from '../config.js';

const transport = process.env.SMTP_URL ? nodemailer.createTransport(process.env.SMTP_URL) : null;

export async function sendPasswordResetCode(customer, code) {
  if (!transport) {
    if (!config.prod) console.log(`[mail:dev] password reset code for ${customer.email}: ${code}`);
    else console.warn('[mail] SMTP_URL is not configured; password reset email not sent');
    return;
  }
  await transport.sendMail({
    from: process.env.MAIL_FROM || 'Scartigo <no-reply@scartigo.app>',
    to: customer.email,
    subject: 'Your Scartigo password reset code',
    text: `Hi ${customer.name},\n\nYour Scartigo reset code is ${code}. It expires in 15 minutes.\nIf you did not ask for this, you can ignore this email.\n`,
  }).catch((e) => console.error('[mail] send failed', e.message));
}
