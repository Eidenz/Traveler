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
          current.raw = buffer.slice(0, end);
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

/** Decoded text of a recorded message (headers + quoted-printable body). */
const textOf = (message) => message.raw
  .replace(/=\r\n/g, '')
  .replace(/=([0-9A-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));

const waitFor = async (predicate, ms = 5000) => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return predicate();
};

module.exports = { startSmtpSink, textOf, waitFor };
