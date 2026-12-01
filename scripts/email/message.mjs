import { randomUUID } from 'node:crypto';

const localPart = /^[a-z0-9!#$%&'*+\/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+\/=?^_`{|}~-]+)*$/i;
const domain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

export function mailbox(value) {
  const address = String(value).trim().toLowerCase();
  const [local, host, extra] = address.split('@');
  if (extra !== undefined || !host || address.length > 254 || local.length > 64 ||
      !localPart.test(local) || !domain.test(host)) {
    throw new Error('Invalid email address.');
  }
  return address;
}

function mimePart(type, value) {
  const encoded = Buffer.from(value.replace(/\r?\n/g, '\r\n')).toString('base64');
  return [
    `Content-Type: text/${type}; charset=UTF-8`,
    'Content-Transfer-Encoding: base64',
    '',
    ...(encoded.match(/.{1,76}/g) ?? [])
  ];
}

export function encodeMessage({ from, to, subject, text, html, messageId }) {
  if (!/^[a-z0-9.-]+@[a-z0-9.-]+$/i.test(messageId)) throw new Error('Invalid message ID.');
  // Split on code points so each RFC 2047 encoded word contains complete UTF-8 characters.
  const subjectWords = [];
  let chunk = '';
  for (const character of subject) {
    if (Buffer.byteLength(chunk + character) > 45) {
      subjectWords.push(chunk);
      chunk = '';
    }
    chunk += character;
  }
  subjectWords.push(chunk);
  const encodedSubject = subjectWords.map(word => `=?UTF-8?B?${Buffer.from(word).toString('base64')}?=`);
  const boundary = randomUUID();
  const message = [
    `From: ${mailbox(from)}`,
    `To: ${mailbox(to)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${messageId}>`,
    `Subject: ${encodedSubject.join('\r\n ')}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    ...mimePart('plain', text),
    `--${boundary}`,
    ...mimePart('html', html),
    `--${boundary}--`,
    ''
  ].join('\r\n');
  return Buffer.from(message).toString('base64url');
}
