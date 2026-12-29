// server/test/smtpSink.js
// A throwaway SMTP server on localhost for tests that check outgoing mail.

const net = require('node:net');

/** Minimal SMTP server that accepts everything and records it. */
const startSmtpSink = () => new Promise((resolve) => {
  const messages = [];
  const server = net.createServer((socket) => {
    let buffer = '';
    let inData = false;
    let current = null;
    socket.write('220 sink ESMTP\r\n');
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      for (;;) {
        if (inData) {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end === -1) break;
          // A line that starts with a dot travels with one more in front
          // (SMTP "dot-stuffing"); take it off again
          current.raw = buffer.slice(0, end).replace(/(^|\r\n)\./g, '$1');
          buffer = buffer.slice(end + 5);
          inData = false;
          messages.push(current);
          current = null;
          socket.write('250 queued\r\n');
          continue;
        }
        const nl = buffer.indexOf('\r\n');
        if (nl === -1) break;
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 2);
        const cmd = line.toUpperCase();
        if (cmd.startsWith('EHLO') || cmd.startsWith('HELO')) socket.write('250 sink\r\n');
        else if (cmd.startsWith('MAIL FROM:')) { current = { from: line.slice(10).trim(), to: [] }; socket.write('250 ok\r\n'); }
        else if (cmd.startsWith('RCPT TO:')) { current.to.push(line.slice(8).trim()); socket.write('250 ok\r\n'); }
        else if (cmd === 'DATA') { inData = true; socket.write('354 go ahead\r\n'); }
        else if (cmd === 'QUIT') { socket.write('221 bye\r\n'); socket.end(); }
        else socket.write('250 ok\r\n');
      }
    });
  });
  server.listen(0, '127.0.0.1', () => resolve({
    port: server.address().port,
    messages,
    close: () => new Promise((r) => server.close(r)),
  }));
});

// Quoted-printable to text. A character outside ASCII is several =XX bytes
// in a row, so each run is decoded as a whole.
const decodeQuotedPrintable = (text) => text
  .replace(/=\r\n/g, '')
  .replace(/(?:=[0-9A-F]{2})+/g, (run) => Buffer.from(run.replace(/=/g, ''), 'hex').toString('utf8'));

// Headers: unfolded, and with =?UTF-8?Q?...?= / =?UTF-8?B?...?= words (how a
// subject with accents travels) turned back into text
const decodeHeaders = (headers) => headers
  .replace(/\?=\r\n[ \t]+=\?/g, '?==?')
  .replace(/\r\n[ \t]+/g, ' ')
  .replace(/=\?UTF-8\?([QB])\?([^?]*)\?=/gi, (_, kind, data) => (kind.toUpperCase() === 'B'
    ? Buffer.from(data, 'base64').toString('utf8')
    : decodeQuotedPrintable(data.replace(/_/g, ' '))));

/** Decoded text of a recorded message (headers + quoted-printable body). */
const textOf = (message) => {
  const split = message.raw.indexOf('\r\n\r\n');
  if (split === -1) return decodeQuotedPrintable(message.raw);
  return decodeHeaders(message.raw.slice(0, split)) + decodeQuotedPrintable(message.raw.slice(split));
};

const waitFor = async (predicate, ms = 5000) => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return predicate();
};

module.exports = { startSmtpSink, textOf, waitFor };
