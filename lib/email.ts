import nodemailer from 'nodemailer';
import { site } from './site';
import { money2, prettyDate } from './format';

// Booking emails. Preferred: Resend, sending from the resort's own domain.
//   RESEND_API_KEY (from resend.com), EMAIL_FROM (default bookings@booklaluzbeachresort.com).
// Fallback: Gmail SMTP with GMAIL_USER and GMAIL_APP_PASSWORD.
// Guest replies go to REPLY_TO (default GMAIL_USER). Staff alerts go to NOTIFY_EMAIL (comma-separated).
// Without either set up, no email is sent.
const resendKey = process.env.RESEND_API_KEY;
const user = process.env.GMAIL_USER;
const pass = process.env.GMAIL_APP_PASSWORD?.replace(/\s/g, '');
const fromAddress = process.env.EMAIL_FROM || (resendKey ? 'bookings@booklaluzbeachresort.com' : user);
const replyAddress = process.env.REPLY_TO || user || fromAddress;
const notifyTo = process.env.NOTIFY_EMAIL || replyAddress;

export const emailEnabled = Boolean(resendKey || (user && pass));

let transport: nodemailer.Transporter | null = null;
function mailer() {
  if (!user || !pass) return null;
  transport ??= nodemailer.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, auth: { user, pass } });
  return transport;
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function layout(title: string, body: string) {
  return `<!doctype html><html><body style="margin:0;background:#f4f2ec;font-family:Arial,Helvetica,sans-serif;color:#1f2a24">
<div style="max-width:560px;margin:0 auto;padding:28px 18px">
<div style="background:#fff;border:1px solid #e3e0d6;padding:28px">
<p style="margin:0 0 4px;font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:#3e7b4f">${esc(site.fullName)}</p>
<h1 style="margin:0 0 18px;font-size:22px;font-weight:600">${esc(title)}</h1>
${body}
</div>
<p style="font-size:12px;color:#7a7f78;margin:16px 4px">${esc(site.fullName)} · ${esc(site.address)}</p>
</div></body></html>`;
}

const row = (k: string, v: string) => `<tr><td style="padding:6px 0;color:#6b716a;font-size:14px">${esc(k)}</td><td style="padding:6px 0;text-align:right;font-size:14px"><b>${esc(v)}</b></td></tr>`;
const button = (href: string, label: string) => `<p style="margin:22px 0"><a href="${esc(href)}" style="background:#3e7b4f;color:#fff;text-decoration:none;padding:12px 20px;display:inline-block;font-size:14px">${esc(label)}</a></p>`;

/** Plain-text copy of the email, sent alongside the HTML (spam filters like having both). */
function toText(html: string) {
  return html
    .replace(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, '$2: $1')
    .replace(/<\/(p|h1|tr|pre|table|div)>/gi, '\n')
    .replace(/<\/td>\s*<td[^>]*>/gi, ': ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .split('\n').map((l) => l.trim()).filter((l, i, a) => l || (a[i - 1] ?? '') !== '').join('\n').trim();
}

async function send(to: string | undefined | null, subject: string, html: string, replyTo?: string | null) {
  if (!emailEnabled || !to) return;
  const from = `${site.fullName} <${fromAddress}>`;
  const reply = replyTo || replyAddress;
  const text = toText(html);
  try {
    if (resendKey) {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${resendKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, to: to.split(',').map((x) => x.trim()).filter(Boolean), subject, html, text, reply_to: reply }),
      });
      if (!res.ok) console.error('email failed', subject, res.status, await res.text());
      return;
    }
    const t = mailer();
    if (t) await t.sendMail({ from, to, subject, html, text, replyTo: reply });
  } catch (e) {
    // A failed email must never break a booking.
    console.error('email failed', subject, e instanceof Error ? e.message : e);
  }
}

export type BookingMail = {
  ref: string; access_token: string; guest_name: string; guest_email: string | null; phone?: string | null;
  room_name: string; rooms: number; check_in: string; check_out: string; adults: number; children: number;
  total: number | string; payment_method?: string | null; notes?: string | null;
};

const summary = (b: BookingMail) => `<table style="width:100%;border-collapse:collapse;margin:8px 0 4px">
${row('Booking reference', b.ref)}
${row('Room', `${b.rooms > 1 ? `${b.rooms} × ` : ''}${b.room_name}`)}
${row('Check-in', `${prettyDate(b.check_in)}, from ${site.checkIn}`)}
${row('Check-out', `${prettyDate(b.check_out)}, by ${site.checkOut}`)}
${row('Guests', `${b.adults} adult${b.adults === 1 ? '' : 's'}${b.children ? `, ${b.children} child${b.children === 1 ? '' : 'ren'}` : ''}`)}
${row('Total', money2(b.total))}
</table>`;

export async function mailBookingCreated(b: BookingMail, base: string, paymentDetails?: string | null) {
  const link = `${base}/booking/${b.ref}?t=${b.access_token}`;
  const first = b.guest_name.split(' ')[0];
  await send(b.guest_email, `Booking ${b.ref} received · ${site.fullName}`, layout(`Thank you, ${first}`,
    `<p style="font-size:15px;line-height:1.5">We have your booking. Please complete your payment${b.payment_method ? ` by <b>${esc(b.payment_method)}</b>` : ''} and upload the receipt on your booking page so our team can confirm it.</p>
${summary(b)}
${paymentDetails ? `<pre style="white-space:pre-wrap;font-family:inherit;background:#f7f5ee;border:1px dashed #d9b46a;padding:12px 14px;font-size:14px">${esc(paymentDetails)}</pre>` : ''}
<p style="font-size:14px;color:#6b716a">Use <b>${esc(b.ref)}</b> as the payment note. ${esc(site.rateNote)}</p>
${button(link, 'View booking and pay')}
<p style="font-size:13px;color:#6b716a">Keep this email. The button above is your private link to pay, view or cancel your booking.</p>`));
  await send(notifyTo, `New booking ${b.ref}: ${b.guest_name}, ${prettyDate(b.check_in)}`, layout('New booking',
    `${summary(b)}<table style="width:100%">${row('Guest', b.guest_name)}${row('Email', b.guest_email ?? '')}${row('Phone', b.phone ?? '')}${row('Payment', b.payment_method ?? 'Not chosen')}</table>
${b.notes ? `<p style="font-size:14px"><b>Requests:</b> ${esc(b.notes)}</p>` : ''}${button(`${base}/admin`, 'Open front desk')}`), b.guest_email);
}

export async function mailReceiptUploaded(ref: string, guest: string, base: string) {
  await send(notifyTo, `Receipt uploaded for ${ref}`, layout('Payment receipt uploaded',
    `<p style="font-size:15px">${esc(guest)} uploaded a payment receipt for booking <b>${esc(ref)}</b>. Check it and mark the booking paid.</p>${button(`${base}/admin`, 'Open front desk')}`));
}

export async function mailStatusChanged(b: BookingMail, status: 'confirmed' | 'paid' | 'cancelled', base: string) {
  const link = `${base}/booking/${b.ref}?t=${b.access_token}`;
  const text = {
    confirmed: ['Your booking is confirmed', 'Great news, your stay is confirmed. We look forward to welcoming you.'],
    paid: ['Payment received', 'We have received your payment. Thank you.'],
    cancelled: ['Your booking is cancelled', 'Your booking has been cancelled. If this is a mistake, reply to this email and we will help.'],
  }[status];
  await send(b.guest_email, `${text[0]} · ${b.ref}`, layout(text[0], `<p style="font-size:15px;line-height:1.5">${esc(text[1])}</p>${summary(b)}${button(link, 'View booking')}`));
}

export async function mailGuestCancelled(b: BookingMail, base: string) {
  await send(notifyTo, `Booking ${b.ref} cancelled by guest`, layout('Booking cancelled by guest', `${summary(b)}${button(`${base}/admin`, 'Open front desk')}`));
  await mailStatusChanged(b, 'cancelled', base);
}

export async function mailEnquiry(e: { name: string; email: string; phone?: string | null; message?: string | null }) {
  await send(notifyTo, `Website enquiry from ${e.name}`, layout('New enquiry',
    `<table style="width:100%">${row('Name', e.name)}${row('Email', e.email)}${row('Phone', e.phone ?? '')}</table><p style="font-size:14px;white-space:pre-wrap">${esc(e.message ?? '')}</p>`), e.email);
}
