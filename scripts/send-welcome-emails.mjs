import path from 'node:path';
import fs from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { parseCredentialsCsv } from './email/credentials-csv.mjs';
import { createGmailTransport } from './email/gmail.mjs';
import { mailbox, encodeMessage } from './email/message.mjs';
import { privateDirectory, readPrivateFile, readPrivateJson, writePrivateJson } from './email/private-files.mjs';
import { createSetupLinkGenerator, createLiveTestSetup } from './email/password-setup-link.mjs';
import { resolveWelcomeRecipients } from './email/recipients.mjs';
import { welcomeEmail } from './email/welcome-template.mjs';

const privateRoot = fileURLToPath(new URL('../private', import.meta.url));
const usage = `Usage:
  node scripts/send-welcome-emails.mjs <private/credentials.csv> [--dry-run | --live --from <sender-address> [--resend]]
  node scripts/send-welcome-emails.mjs (--email <address> | --emails <address,address> | --cohort <name>) [--dry-run | --live --from <sender-address> [--resend]]
  node scripts/send-welcome-emails.mjs --test <your-own-gmail-address>
  node scripts/send-welcome-emails.mjs --test-live <your-own-gmail-address>`;
const syntheticCredentials = {
  name: 'משתתפת לדוגמה', email: 'demo-mentee@example.invalid',
  setupLink: 'https://example.invalid/password-setup'
};

export function parseWelcomeArgs(args) {
  const { values, positionals } = parseArgs({
    args, allowPositionals: true,
    options: { 'dry-run': { type: 'boolean' }, live: { type: 'boolean' }, from: { type: 'string' }, test: { type: 'string' }, 'test-live': { type: 'string' },
      email: { type: 'string' }, emails: { type: 'string' }, cohort: { type: 'string' }, resend: { type: 'boolean' } }
  });
  const selectors = ['email', 'emails', 'cohort'].filter(key => values[key] !== undefined);
  const testModes = ['test', 'test-live'].filter(mode => values[mode] !== undefined);
  if (testModes.length === 1 && !selectors.length && !values.resend && !positionals.length && !values['dry-run'] && !values.live && values.from === undefined) {
    const [mode] = testModes;
    return { mode, from: mailbox(values[mode]) };
  }
  if (!testModes.length && selectors.length + positionals.length === 1) {
    const [selector] = selectors;
    let source = { input: positionals[0] };
    if (selector) {
      const value = values[selector];
      if (!value.trim()) throw new Error(usage);
      const selection = selector === 'cohort' ? { cohort: value } : {
        emails: [...new Set((selector === 'emails' ? value.split(',') : [value]).map(mailbox))]
      };
      source = { selection };
    }
    if (values.live && !values['dry-run'] && values.from !== undefined) {
      return { mode: 'live', ...source, from: mailbox(values.from), ...(values.resend ? { resend: true } : {}) };
    }
    if (!values.live && !values.resend && values.from === undefined) return { mode: 'dry-run', ...source };
  }
  throw new Error(usage);
}

function deliveryStatus(file) {
  const record = readPrivateJson(file);
  if (record === undefined) return;
  if (['successful', 'failed', 'uncertain'].includes(record?.status)) return record.status;
  throw new Error('Invalid delivery record.');
}

export async function runWelcomeEmails({
  mode, input, selection, resend = false, from, resolveRecipients, confirmLive, root = privateRoot, createTransport = createGmailTransport, generateSetupLink, generateLiveTestSetup,
  showConsentUrl = url => console.error(`Open this Google authorization URL in your browser:\n${url}`)
}) {
  if (!['dry-run', 'live', 'test', 'test-live'].includes(mode)) throw new Error('Invalid send mode.');
  const summary = { mode, validated: 0, successful: 0, failed: 0, uncertain: 0, skipped: 0, deliveries: [], errors: [] };
  let rows;
  const test = mode === 'test' || mode === 'test-live';
  if (test) {
    if (input !== undefined || selection !== undefined || resend) throw new Error('Test mode uses synthetic credentials or the dedicated test account.');
    rows = [{ ...syntheticCredentials, record: 1 }];
  } else if (!selection) {
    try {
      const file = path.resolve(input);
      privateDirectory(root, path.dirname(file));
      const parsed = parseCredentialsCsv(readPrivateFile(file));
      rows = parsed.rows;
      summary.errors = parsed.errors;
    } catch {
      summary.errors.push({ issue: 'Use a readable UTF-8 CSV under private/ with owner-only permissions and no symlinks.' });
    }
    if (summary.errors.length) return summary;
  }
  if (selection || (mode === 'live' && resolveRecipients)) {
    try {
      const resolved = await resolveRecipients({ selection, rows });
      rows = resolved.rows;
      summary.errors = resolved.errors;
    } catch {
      summary.errors.push({ issue: 'Could not resolve matching mentees from Firebase.' });
    }
    if (summary.errors.length) return summary;
  }
  if (!test) {
    summary.recipients = rows.map(({ name, email, cohort }) => ({ name, email, cohort: cohort ?? '' }));
    summary.total = rows.length;
  }
  summary.validated = rows.length;
  if (mode === 'dry-run') return summary;

  if (mode === 'live' && (confirmLive || selection || resend) &&
      (!confirmLive || !await confirmLive(summary, { resend }))) {
    summary.cancelled = true;
    return summary;
  }
  const sender = mailbox(from);
  let directory;
  try {
    directory = privateDirectory(root, path.join(root, 'gmail', 'deliveries'), { create: true });
  } catch {
    summary.errors.push({ issue: 'Could not open private/gmail/deliveries. Check owner-only permissions.' });
    return summary;
  }

  const report = (message, status, details = {}) => {
    summary[status]++;
    summary.deliveries.push({ record: message.record, messageId: message.messageId, status, ...details });
  };
  const reportExisting = (message, status) => {
    summary.skipped++;
    report(message, status, { skipped: true });
  };
  let transport;
  for (const row of rows) {
    const to = test ? sender : row.email;
    const deliveryKey = test
      ? `welcome:${mode}:${to}:${randomUUID()}`
      : row.resetId ? `password-reset:${to}:${row.resetId}` : `welcome:live:${to}`;
    let key = createHash('sha256').update(deliveryKey).digest('hex');
    let messageId = `${key}@mentor-mentee-mvp.web.app`;
    let file = path.join(directory, `${key}.json`);
    let message = { record: row.record, messageId };
    let send;
    try {
      const previous = deliveryStatus(file);
      if (resend && previous === 'successful') {
        key = createHash('sha256').update(`resend:${key}:${randomUUID()}`).digest('hex');
        file = path.join(directory, `${key}.json`);
        messageId = `${key}@mentor-mentee-mvp.web.app`;
        message = { record: row.record, messageId };
      } else if (previous) {
        reportExisting(message, previous);
        continue;
      }
    } catch {
      summary.errors.push({ record: row.record, issue: 'Could not read delivery state.' });
      break;
    }
    try {
      transport ??= createTransport({ directory: path.dirname(directory), from: sender, showConsentUrl });
      send = await transport.prepare();
    } catch {
      summary.errors.push({ record: row.record, issue: 'Gmail authorization failed. Check the Desktop credentials, file permissions, and Google consent.' });
      break;
    }

    try {
      // Persist an uncertain result before contacting Gmail. A crash leaves the claim in place.
      if (!writePrivateJson(file, { status: 'uncertain' }, { claim: true })) {
        reportExisting(message, deliveryStatus(file) ?? 'uncertain');
        continue;
      }
    } catch {
      summary.errors.push({ record: row.record, issue: 'Could not durably claim the delivery.' });
      break;
    }

    let raw;
    try {
      const setup = mode === 'test-live' ? await generateLiveTestSetup()
        : { setupLink: test ? row.setupLink : await generateSetupLink(row) };
      raw = encodeMessage({
        ...welcomeEmail({ ...row, ...setup }, { test, liveTest: mode === 'test-live' }),
        from: sender, to, messageId
      });
    } catch {
      // There was no Gmail request. Release the claim so this row can be retried.
      try {
        fs.unlinkSync(file);
      } catch {
        report(message, 'uncertain');
        summary.errors.push({ record: row.record, issue: 'Could not release the delivery claim.' });
        break;
      }
      report(message, 'failed');
      summary.errors.push({ record: row.record, issue: 'Could not create a Firebase password-setup link.' });
      continue;
    }

    let result;
    try {
      result = await send(raw);
      if (result.status !== 'uncertain') writePrivateJson(file, result);
    } catch {
      report(message, 'uncertain');
      summary.errors.push({ record: row.record, issue: 'Unable to complete delivery or record its outcome.' });
      break;
    }
    report(message, result.status, result.httpStatus ? { httpStatus: result.httpStatus } : {});
  }
  return summary;
}

function isMainScript() {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}

if (isMainScript()) {
  let options;
  try {
    options = parseWelcomeArgs(process.argv.slice(2));
  } catch {
    console.error(usage);
    process.exitCode = 1;
  }
  if (options) {
    let firebaseApp;
    let deleteFirebaseApp;
    let firebase;
    async function firebaseServices() {
      if (!firebase) {
        const { initializeScriptFirebase } = await import('./firebase-script-utils.mjs');
        const { getAuth } = await import('firebase-admin/auth');
        const { getFirestore } = await import('firebase-admin/firestore');
        ({ deleteApp: deleteFirebaseApp } = await import('firebase-admin/app'));
        ({ app: firebaseApp } = initializeScriptFirebase({ live: true }));
        firebase = { auth: getAuth(firebaseApp), db: getFirestore(firebaseApp) };
      }
      return firebase;
    }
    try {
      const summary = await runWelcomeEmails({
        ...options,
        resolveRecipients: async input => resolveWelcomeRecipients(await firebaseServices(), input),
        async confirmLive(preview, { resend }) {
          console.log(JSON.stringify({ recipients: preview.recipients, total: preview.total }, null, 2));
          if (!process.stdin.isTTY || !process.stdout.isTTY) return false;
          const terminal = createInterface({ input: process.stdin, output: process.stdout });
          try {
            const word = resend ? 'RESEND' : 'SEND';
            return await terminal.question(`Type ${word} to confirm: `) === word;
          } finally {
            terminal.close();
          }
        },
        async generateSetupLink(row) {
          return createSetupLinkGenerator(await firebaseServices())(row);
        },
        async generateLiveTestSetup() {
          return createLiveTestSetup(await firebaseServices());
        }
      });
      console.log(JSON.stringify(summary, null, 2));
      if (summary.failed || summary.uncertain || summary.errors.length || summary.cancelled) process.exitCode = 1;
    } catch {
      console.error('Welcome mail stopped because of an unexpected local error.');
      process.exitCode = 1;
    } finally {
      if (firebaseApp) await deleteFirebaseApp(firebaseApp);
    }
  }
}
