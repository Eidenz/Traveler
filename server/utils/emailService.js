// server/utils/emailService.js
const nodemailer = require('nodemailer');
const handlebars = require('handlebars');
const fs = require('fs');
const path = require('path');
require('dotenv').config();

// Register custom Handlebars helpers
handlebars.registerHelper('eq', function (a, b) {
  return a === b;
});

const transporter = nodemailer.createTransport({
  host: process.env.EMAIL_HOST,
  port: process.env.EMAIL_PORT,
  secure: process.env.EMAIL_PORT === '465', // true for 465, false for other ports
  // Credentials only when a user is configured (a relay on the local network
  // usually takes none)
  ...(process.env.EMAIL_USER
    ? { auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS } }
    : {}),
});

// The sender, tolerant of one pair of surrounding quotes. A compose file line
// such as  - EMAIL_FROM="Traveler <no-reply@example.com>"  passes the quotes
// through literally; a fully quoted value is not a valid address and the
// mailer refuses to send from it.
const EMAIL_FROM = (process.env.EMAIL_FROM || '').trim().replace(/^(["'])(.*)\1$/, '$2').trim();

/**
 * Format a stored 'YYYY-MM-DD' date for an email: "10 Aug 2026". Unambiguous
 * for readers who write the day first, and computed in UTC so the day never
 * shifts with the server's time zone.
 */
const formatEmailDate = (value) => {
  if (!value) return '';
  const date = new Date(String(value).slice(0, 10) + 'T00:00:00Z');
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC'
  });
};

const readHTMLFile = (filePath, callback) => {
  fs.readFile(filePath, { encoding: 'utf-8' }, (err, html) => {
    if (err) {
      callback(err);
    } else {
      callback(null, html);
    }
  });
};

const sendEmail = (to, subject, templateName, replacements) => {
  const templatePath = path.join(__dirname, '..', 'email-templates', `${templateName}.html`);

  readHTMLFile(templatePath, (err, html) => {
    if (err) {
      console.error('Error reading email template:', err);
      return;
    }

    const template = handlebars.compile(html);
    // Values every template may use. The logo has to be an absolute URL:
    // a mail client has no page to resolve "/logo.png" against.
    const htmlToSend = template({
      appUrl: process.env.FRONTEND_URL,
      logoUrl: `${process.env.FRONTEND_URL}/logo.png`,
      ...replacements,
    });

    const mailOptions = {
      from: EMAIL_FROM,
      to: to,
      subject: subject,
      html: htmlToSend,
    };

    transporter.sendMail(mailOptions, (error, response) => {
      if (error) {
        console.error('Error sending email:', error);
      }
    });
  });
};

module.exports = { sendEmail, formatEmailDate };