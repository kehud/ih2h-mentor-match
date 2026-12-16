import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { createGmailTransport, GMAIL_SEND_SCOPE } from './email/gmail.mjs';
import { resolveWelcomeRecipients } from './email/recipients.mjs';
import { createSetupLinkGenerator, createLiveTestSetup } from './email/password-setup-link.mjs';
import { parseCredentialsCsv } from './email/credentials-csv.mjs';
import { parseWelcomeArgs, runWelcomeEmails } from './send-welcome-emails.mjs';

const header = 'name,email,password,cohort\r\n';
const valid = header + '"אור, ""אח""","hello@example.test","Sample-8&pass","2026"\r\n';
const from = 'owner@gmail.com';
const setupLink = 'https://mentor-mentee-mvp.web.app/password-setup#mode=resetPassword&oobCode=mock-action-code';

function generateSetupLink(row) {
  assert.equal(Object.hasOwn(row, 'password'), false);
  return setupLink;
}

function workspace(t, contents = valid) {
  const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'welcome-emails-'));
  t.after(() => fs.rmSync(tmp, { force: true, recursive: true }));
  const root = path.join(tmp, 'private');
  fs.mkdirSync(root, { mode: 0o700 });
  const input = path.join(root, 'credentials.csv');
  fs.writeFileSync(input, contents, { mode: 0o600 });
  return { root, input, from, generateSetupLink };
}

function stub(callback) {
  return () => ({ prepare: async () => callback });
}

function decodeMime(raw) {
  const message = Buffer.from(raw, 'base64url').toString('utf8');
  const boundary = message.match(/boundary="([^"]+)"/)[1];
  const [headers, ...parts] = message.split(`--${boundary}`);
  const [text, html] = parts.slice(0, 2).map(part =>
    Buffer.from(part.split('\r\n\r\n')[1], 'base64').toString('utf8')
  );
  return { headers, text, html };
}

test('accepts importer quoting, escaped cells, and reset exports with a blank name', () => {
  assert.deepEqual(parseCredentialsCsv(valid), {
    errors: [],
    rows: [{ record: 2, name: 'אור, "אח"', email: 'hello@example.test', cohort: '2026' }]
  });
  assert.deepEqual(parseCredentialsCsv(header + '"","\'+tag@example.test","Sample-8&pass",""').rows[0], {
    record: 2, name: '', email: '+tag@example.test', cohort: ''
  });
  assert.match(parseCredentialsCsv(header + '"bad"suffix').errors[0].issue, /quoting/);
});

test('rejects unsafe mode combinations and defaults to dry-run', () => {
  assert.equal(parseWelcomeArgs(['private/credentials.csv']).mode, 'dry-run');
  assert.deepEqual(parseWelcomeArgs(['--test', from]), { mode: 'test', from });
  for (const args of [
    ['--test', from, 'private/credentials.csv'],
    ['--test', from, '--from', 'someone-else@example.test'],
    ['--test', 'owner@gmail.com\r\nBcc: other@example.test'],
    ['--live', 'private/credentials.csv'],
    ['--live', '--dry-run', '--from', from, 'private/credentials.csv']
  ]) assert.throws(() => parseWelcomeArgs(args));
});

test('validates every CSV record before touching OAuth, transport, or state', async t => {
  const config = workspace(t, valid + 'Second,HELLO@example.test,LongSample,Group\r\nThird,bad,Short,Group');
  const createTransport = () => assert.fail('must not open Gmail');
  const summary = await runWelcomeEmails({ ...config, mode: 'live', createTransport });
  assert.deepEqual(summary.errors.map(item => item.record), [3, 4]);
  assert.equal(summary.deliveries.length, 0);
  assert.equal(fs.existsSync(path.join(config.root, 'gmail')), false);
  assert.doesNotMatch(JSON.stringify(summary), /LongSample|HELLO|Short/);

  fs.writeFileSync(config.input, valid);
  const dryRun = await runWelcomeEmails({ ...config, mode: 'dry-run', createTransport });
  assert.equal(dryRun.validated, 1);
  assert.equal(fs.existsSync(path.join(config.root, 'gmail')), false);
});

test('rejects readable-by-others files, CSV symlinks, and CSVs outside private/', async t => {
  const config = workspace(t);
  fs.chmodSync(config.input, 0o644);
  const check = input => runWelcomeEmails({ ...config, input, mode: 'dry-run' });
  assert.equal((await check(config.input)).errors.length, 1);
  fs.chmodSync(config.input, 0o600);
  const link = path.join(config.root, 'linked.csv');
  fs.symlinkSync(config.input, link);
  assert.equal((await check(link)).errors.length, 1);
  const outside = path.join(path.dirname(config.root), 'outside.csv');
  fs.copyFileSync(config.input, outside);
  assert.equal((await check(outside)).errors.length, 1);
});

test('creates multipart Hebrew email with a safe RTL HTML alternative', async t => {
  const config = workspace(t, valid.replace('אור,', '<אור>'));
  const summary = await runWelcomeEmails({
    ...config, mode: 'live',
    createTransport: stub(async raw => {
      const { headers, text, html } = decodeMime(raw);
      assert.match(headers, /To: hello@example\.test\r\n/);
      assert.match(headers, /multipart\/alternative/);
      const subject = [...headers.matchAll(/=\?UTF-8\?B\?([^?]+)\?=/g)]
        .map(([, data]) => Buffer.from(data, 'base64').toString('utf8')).join('');
      assert.equal(subject, 'תוכנית המנטורים של Israel Heart 2 Heart – בחירת המנטור שלך');
      assert.match(text, /היי <אור>,/);
      assert.match(text, /hello@example\.test/);
      assert.ok(text.includes(setupLink));
      assert.doesNotMatch(text, /Sample-8&pass/);
      assert.match(text, /https:\/\/mentor-mentee-mvp\.web\.app\//);
      assert.match(html, /lang="he" dir="rtl"/);
      assert.match(html, /הגדרת סיסמה אישית/);
      assert.match(html, /max-width:600px/);
      assert.match(html, /&lt;אור&gt;,/);
      assert.match(html, /href="https:\/\/mentor-mentee-mvp\.web\.app\/password-setup#mode=resetPassword&amp;oobCode=mock-action-code"/);
      assert.doesNotMatch(html, /Sample-8/);
      return { status: 'successful' };
    })
  });
  assert.equal(summary.successful, 1);
  assert.doesNotMatch(JSON.stringify(summary), /Sample-8|mock-action-code/);
});

test('test mode can only address its sender and embeds only synthetic credentials', async t => {
  const config = workspace(t);
  await assert.rejects(runWelcomeEmails({ ...config, mode: 'test' }), /synthetic/);
  const options = { root: config.root, from, mode: 'test' };
  const summary = await runWelcomeEmails({
    ...options, generateSetupLink: () => assert.fail('test mode must skip Firebase'), createTransport: stub(async raw => {
      const { headers, text } = decodeMime(raw);
      assert.match(headers, /From: owner@gmail\.com\r\nTo: owner@gmail\.com/);
      assert.match(text, /demo-mentee@example\.invalid/);
      assert.match(text, /https:\/\/example\.invalid\/password-setup/);
      assert.doesNotMatch(text, /Sample-8&pass|hello@example/);
      return { status: 'successful' };
    })
  });
  assert.equal(summary.successful, 1);
  assert.equal((await runWelcomeEmails({
    ...config, mode: 'live', createTransport: stub(async () => ({ status: 'successful' }))
  })).successful, 1);
});

test('repeated test runs send to the same mailbox with distinct delivery and message IDs', async t => {
  const { root } = workspace(t);
  const sentIds = [];
  const options = { root, from, mode: 'test', createTransport: stub(async raw => {
    const { headers } = decodeMime(raw);
    assert.match(headers, /To: owner@gmail\.com/);
    sentIds.push(headers.match(/Message-ID: <([^>]+)>/)[1]);
    return { status: 'successful' };
  }) };
  const first = await runWelcomeEmails(options);
  const repeat = await runWelcomeEmails(options);
  assert.equal(first.successful, 1);
  assert.equal(repeat.successful, 1);
  assert.equal(repeat.skipped, 0);
  assert.deepEqual(sentIds, [first.deliveries[0].messageId, repeat.deliveries[0].messageId]);
  assert.equal(new Set(sentIds).size, 2);
  assert.equal(fs.readdirSync(path.join(root, 'gmail', 'deliveries')).length, 2);
});

test('claims before sending and skips all prior outcomes even across different CSVs', async t => {
  const config = workspace(t, valid + 'Other,other@example.test,SampleTwo,Group\r\nThird,third@example.test,SampleThree,Group');
  const outcomes = [{ status: 'successful' }, { status: 'failed', httpStatus: 403 }, { status: 'uncertain' }];
  const summary = await runWelcomeEmails({
    ...config, mode: 'live', createTransport: stub(async () => outcomes.shift())
  });
  assert.deepEqual([summary.successful, summary.failed, summary.uncertain], [1, 1, 1]);
  const directory = path.join(config.root, 'gmail', 'deliveries');
  assert.equal(fs.statSync(directory).mode & 0o777, 0o700);
  for (const file of fs.readdirSync(directory)) {
    assert.equal(fs.statSync(path.join(directory, file)).mode & 0o777, 0o600);
    assert.doesNotMatch(fs.readFileSync(path.join(directory, file), 'utf8'), /Sample|example\.test/);
  }
  const next = path.join(config.root, 'another.csv');
  fs.writeFileSync(next, fs.readFileSync(config.input, 'utf8').replace('Sample-8&pass', 'ChangedPassword'), { mode: 0o600 });
  const repeat = await runWelcomeEmails({
    ...config, input: next, from: 'other@gmail.com', mode: 'live', createTransport: () => assert.fail('prior records must be skipped')
  });
  assert.deepEqual([repeat.successful, repeat.failed, repeat.uncertain, repeat.skipped], [1, 1, 1, 3]);
});

test('concurrent runs cannot resend a pending claim or a successful delivery', async t => {
  const config = workspace(t);
  let finish;
  let started;
  const inFlight = new Promise(resolve => { finish = resolve; });
  const sending = new Promise(resolve => { started = resolve; });
  const first = runWelcomeEmails({
    ...config, mode: 'live',
    createTransport: stub(async () => {
      started();
      return inFlight;
    })
  });
  await sending;
  const second = await runWelcomeEmails({
    ...config, mode: 'live', createTransport: () => assert.fail('pending delivery must not be retried')
  });
  assert.equal(second.uncertain, 1);
  assert.equal(second.skipped, 1);
  finish({ status: 'successful' });
  assert.equal((await first).successful, 1);
});

test('exactly one run sends when both finish preparing an unclaimed recipient', async t => {
  const config = workspace(t);
  let release;
  const ready = new Promise(resolve => { release = resolve; });
  let preparations = 0;
  let sends = 0;
  const createTransport = () => ({
    async prepare() {
      if (++preparations === 2) release();
      await ready;
      return async () => {
        sends++;
        return { status: 'successful' };
      };
    }
  });
  const options = { ...config, mode: 'live', createTransport };
  const summaries = await Promise.all([runWelcomeEmails(options), runWelcomeEmails(options)]);
  assert.equal(sends, 1);
  assert.equal(summaries.reduce((count, summary) => count + summary.skipped, 0), 1);
});

test('uses send-only Desktop OAuth with PKCE and refreshes securely without exposing secrets', async t => {
  const { root } = workspace(t);
  const config = {
    directory: root,
    from,
    showConsentUrl(urlString) {
      consent = new URL(urlString);
      assert.equal(consent.searchParams.get('scope'), GMAIL_SEND_SCOPE);
      const redirect = new URL(consent.searchParams.get('redirect_uri'));
      assert.equal(redirect.hostname, '127.0.0.1');
      redirect.searchParams.set('code', 'mock-code');
      redirect.searchParams.set('state', 'incorrect-state');
      void (async () => {
        const invalid = await fetch(redirect);
        assert.equal(invalid.status, 400);
        redirect.searchParams.set('state', consent.searchParams.get('state'));
        const valid = await fetch(redirect);
        assert.equal(valid.status, 200);
      })();
    },
    async fetcher(url, options) {
      if (url === 'https://oauth2.googleapis.com/token') {
        grants.push(options.body.get('grant_type'));
        if (grants.length === 1) {
          assert.equal(options.body.get('code'), 'mock-code');
          const challenge = createHash('sha256').update(options.body.get('code_verifier')).digest('base64url');
          assert.equal(consent.searchParams.get('code_challenge'), challenge);
          return Response.json({ access_token: 'mock-access', refresh_token: 'mock-refresh', expires_in: 3600, scope: GMAIL_SEND_SCOPE });
        }
        assert.equal(options.body.get('refresh_token'), 'mock-refresh');
        return Response.json({ access_token: 'mock-access', expires_in: 3600 });
      }
      assert.equal(url, 'https://gmail.googleapis.com/gmail/v1/users/owner%40gmail.com/messages/send');
      assert.equal(options.headers.Authorization, 'Bearer mock-access');
      assert.equal(options.redirect, 'error');
      assert.deepEqual(JSON.parse(options.body), { raw: 'synthetic-MIME' });
      const reply = replies.shift();
      if (!reply) throw new Error('mock network error');
      return reply;
    }
  };
  let consent;
  const grants = [];
  const replies = [
    Response.json({ id: 'mock-message' }),
    Response.json({ error: 'private error details' }, { status: 403 }),
    Response.json({ error: 'private error details' }, { status: 503 }),
    Response.json({})
  ];
  fs.writeFileSync(path.join(root, 'credentials.json'), JSON.stringify({
    installed: { client_id: 'mock-id', client_secret: 'mock-secret' }
  }), { mode: 0o600 });

  const first = await createGmailTransport(config).prepare();
  assert.deepEqual(await first('synthetic-MIME'), { status: 'successful' });
  const token = fs.readdirSync(root).find(name => name.startsWith('token-'));
  assert.equal(fs.statSync(path.join(root, token)).mode & 0o777, 0o600);
  assert.doesNotMatch(fs.readFileSync(path.join(root, token), 'utf8'), /mock-access|mock-secret/);
  const next = await createGmailTransport({ ...config, showConsentUrl: () => assert.fail('must use refresh token') }).prepare();
  assert.deepEqual(await next('synthetic-MIME'), { status: 'failed', httpStatus: 403 });
  assert.deepEqual(await next('synthetic-MIME'), { status: 'uncertain', httpStatus: 503 });
  assert.deepEqual(await next('synthetic-MIME'), { status: 'uncertain' });
  assert.deepEqual(await next('synthetic-MIME'), { status: 'uncertain' });
  assert.deepEqual(grants, ['authorization_code', 'refresh_token']);
});

test('CLI rejects values without printing user-supplied arguments', () => {
  const script = new URL('./send-welcome-emails.mjs', import.meta.url);
  const result = spawnSync(process.execPath, [decodeURIComponent(script.pathname), '--sample-private-value'], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Usage/);
  assert.doesNotMatch(result.stderr, /sample-private-value/);
});

test('CLI dry-run works through a symlink to the script and creates no Gmail state', t => {
  const { root, input } = workspace(t);
  const scripts = path.join(path.dirname(root), 'scripts');
  fs.mkdirSync(scripts, { mode: 0o700 });
  fs.cpSync(new URL('./email', import.meta.url), path.join(scripts, 'email'), { recursive: true });
  fs.copyFileSync(new URL('./send-welcome-emails.mjs', import.meta.url), path.join(scripts, 'send-welcome-emails.mjs'));
  const link = path.join(path.dirname(root), 'welcome.mjs');
  fs.symlinkSync(path.join(scripts, 'send-welcome-emails.mjs'), link);
  const result = spawnSync(process.execPath, [link, input, '--dry-run'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(JSON.parse(result.stdout).validated, 1);
  assert.doesNotMatch(result.stdout, /Sample-8/);
  assert.equal(fs.existsSync(path.join(root, 'gmail')), false);
});

test('reset IDs distinguish administrative reset notifications from welcomes and other resets', async t => {
  const config = workspace(t);
  let sends = 0;
  const options = { ...config, mode: 'live', createTransport: stub(async () => {
    sends++;
    return { status: 'successful' };
  }) };
  assert.equal((await runWelcomeEmails(options)).successful, 1);
  const resetCsv = id => `name,email,cohort,reset_id\nExample,hello@example.test,Group,${id}\n`;
  fs.writeFileSync(config.input, resetCsv('invalid'));
  assert.equal((await runWelcomeEmails(options)).errors.length, 1);
  fs.writeFileSync(config.input, resetCsv('aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa'));
  assert.equal((await runWelcomeEmails(options)).successful, 1);
  assert.equal((await runWelcomeEmails(options)).skipped, 1);
  fs.writeFileSync(config.input, resetCsv('bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb'));
  assert.equal((await runWelcomeEmails(options)).successful, 1);
  assert.equal(sends, 3);
});

test('a Firebase failure releases the claim without calling Gmail or logging the provider error', async t => {
  const config = workspace(t);
  const first = await runWelcomeEmails({ ...config, mode: 'live',
    generateSetupLink() { throw new Error('provider included a sensitive link'); },
    createTransport: stub(async () => assert.fail('must not send without a link'))
  });
  assert.equal(first.failed, 1);
  assert.doesNotMatch(JSON.stringify(first), /sensitive link/);
  assert.equal((await runWelcomeEmails({ ...config, mode: 'live',
    createTransport: stub(async () => ({ status: 'successful' }))
  })).successful, 1);
});

test('Admin SDK link generator fixes the handler and verifies reset generation', async () => {
  let generated = 0;
  const state = { resetId: 'expected', authAfter: 10 };
  const generate = createSetupLinkGenerator({
    auth: {
      async generatePasswordResetLink(email) {
        assert.equal(email, 'hello@example.test');
        generated++;
        return 'https://firebase.example.invalid/auth?mode=resetPassword&oobCode=mock-action-code&apiKey=mock-key&lang=en&continueUrl=https://outside.example.invalid';
      },
      async getUserByEmail() { return { uid: 'user' }; }
    },
    db: {
      doc(path) {
        assert.equal(path, 'passwordResetSessions/user');
        return { async get() { return { data: () => state }; } };
      }
    }
  });
  await assert.rejects(generate({ email: 'hello@example.test', resetId: 'superseded' }));
  assert.equal(generated, 0);
  const link = new URL(await generate({ email: 'hello@example.test', resetId: state.resetId }));
  assert.equal(link.origin, 'https://mentor-mentee-mvp.web.app');
  assert.equal(link.pathname, '/password-setup');
  assert.equal(link.search, '');
  assert.equal(new URLSearchParams(link.hash.slice(1)).get('oobCode'), 'mock-action-code');
  assert.equal(new URLSearchParams(link.hash.slice(1)).get('apiKey'), 'mock-key');
  assert.equal(new URLSearchParams(link.hash.slice(1)).get('lang'), 'en');
  assert.doesNotMatch(link.href, /continueUrl|outside/);
});

test('Admin generator rejects missing, repeated, malformed, and unsupported parameters', async () => {
  for (const query of [
    'mode=resetPassword&oobCode=mock-code',
    'mode=resetPassword&oobCode=mock-code&apiKey=one&apiKey=two',
    'mode=resetPassword&oobCode=%3Cbad%3E&apiKey=mock-key',
    'mode=verifyEmail&oobCode=mock-code&apiKey=mock-key',
    'mode=resetPassword&oobCode=mock-code&apiKey=mock-key&tenantId=other'
  ]) {
    const generate = createSetupLinkGenerator({ auth: {
      generatePasswordResetLink: async () => `https://firebase.example.invalid/auth?${query}`
    } });
    await assert.rejects(generate({ email: 'hello@example.test' }), /supported password reset action/);
  }
});

test('live tests use the dedicated account link but address only the Gmail operator', async t => {
  const { root } = workspace(t);
  assert.deepEqual(parseWelcomeArgs(['--test-live', from]), { mode: 'test-live', from });
  assert.throws(() => parseWelcomeArgs(['--test-live', from, '--test', from]));
  assert.throws(() => parseWelcomeArgs(['--test-live', from, 'private/credentials.csv']));
  const result = await runWelcomeEmails({
    mode: 'test-live', from, root,
    generateSetupLink: () => assert.fail('production link input used'),
    generateLiveTestSetup: async () => ({ email: 'dedicated@example.test', setupLink }),
    createTransport: ({ from: sender }) => {
      assert.equal(sender, from);
      return { prepare: async () => async raw => {
        const { headers, text } = decodeMime(raw);
        assert.match(headers, /To: owner@gmail\.com/);
        assert.doesNotMatch(headers, /dedicated@example\.test/);
        assert.match(text, /dedicated@example\.test/);
        assert.ok(text.includes(setupLink));
        return { status: 'successful' };
      } };
    }
  });
  assert.equal(result.successful, 1);
  assert.doesNotMatch(JSON.stringify(result), /mock-action-code/);
});

test('live setup refuses privileged accounts and application data before generating an action code', async () => {
  const uid = 'welcome-email-e2e';
  const user = { uid, email: 'dedicated@example.test', providerData: [{ providerId: 'password' }] };
  let hasData = false;
  let calls = 0;
  const auth = {
    async getUser(id) { assert.equal(id, uid); return user; },
    async generatePasswordResetLink(email) {
      calls++;
      assert.equal(email, user.email);
      return 'https://firebase.example.invalid/auth?mode=resetPassword&oobCode=valid-test-code&apiKey=test-key';
    }
  };
  const db = {
    doc: () => ({ get: async () => ({ exists: hasData, get: () => undefined }) }),
    collection: () => ({ where: () => ({ limit: () => ({ get: async () => ({ empty: true }) }) }) })
  };
  user.customClaims = { admin: true };
  await assert.rejects(createLiveTestSetup({ auth, db }), /privileges/);
  delete user.customClaims;
  hasData = true;
  await assert.rejects(createLiveTestSetup({ auth, db }), /application data/);
  assert.equal(calls, 0);
  hasData = false;
  const result = await createLiveTestSetup({ auth, db });
  assert.equal(result.email, user.email);
  assert.match(result.setupLink, /oobCode=valid-test-code/);
});

test('Firestore selectors deduplicate email lists and exclude contradictory CLI options', () => {
  assert.deepEqual(parseWelcomeArgs(['--emails', 'One@example.test, one@example.test,two@example.test']), {
    mode: 'dry-run', selection: { emails: ['one@example.test', 'two@example.test'] }
  });
  assert.deepEqual(parseWelcomeArgs(['--cohort', 'Pilot A']), { mode: 'dry-run', selection: { cohort: 'Pilot A' } });
  for (const args of [
    ['--email', 'one@example.test', '--cohort', 'Pilot A'],
    ['--email', 'one@example.test', '--resend'],
    ['--emails', 'one@example.test,'],
    ['--test', from, '--cohort', 'Pilot A']
  ]) assert.throws(() => parseWelcomeArgs(args));
});

test('Firestore preview uses exact cohort and verifies role, mentor exclusion, and profile identity', async t => {
  const config = workspace(t);
  const email = 'one@example.test';
  const fields = { uid: 'uid', firstName: 'אור', lastName: 'כהן', cohort: 'Pilot A' };
  const snapshot = (data, id = 'uid') => ({ id, exists: true, get: key => data[key] });
  let role = 'mentee';
  let mentor = false;
  const auth = { getUserByEmail: async address => {
    assert.equal(address, email);
    return { uid: 'uid', providerData: [{ providerId: 'password' }] };
  } };
  const db = {
    doc: () => ({ get: async () => snapshot({ role, email }) }),
    collection: name => ({
      doc: () => ({ get: async () => snapshot(fields) }),
      where: (field, op, value) => {
        if (name === 'users') {
          assert.deepEqual([field, op, value], ['email', '==', email]);
          return { get: async () => ({ docs: mentor ? [snapshot({ role: 'mentor' })] : [] }) };
        }
        assert.deepEqual([field, op, value], ['cohort', '==', 'Pilot A']);
        return { get: async () => ({ docs: [snapshot(fields)] }) };
      }
    })
  };
  const options = { ...config, mode: 'dry-run', selection: { cohort: 'Pilot A' },
    resolveRecipients: options => resolveWelcomeRecipients({ auth, db }, options),
    createTransport: () => assert.fail('must not open Gmail')
  };
  const preview = await runWelcomeEmails(options);
  assert.equal(preview.total, 1);
  assert.deepEqual(preview.recipients, [{ name: 'אור כהן', email, cohort: 'Pilot A' }]);
  role = 'admin';
  assert.equal((await runWelcomeEmails(options)).errors.length, 1);
  role = 'mentee';
  mentor = true;
  assert.equal((await runWelcomeEmails(options)).errors.length, 1);
});

test('confirmation gates Gmail and resend bypasses only a confirmed production delivery', async t => {
  const config = workspace(t);
  let generated = 0;
  const options = {
    ...config, mode: 'live', selection: { emails: ['one@example.test'] },
    resolveRecipients: async () => ({ rows: [{ record: 1, name: 'אור', email: 'one@example.test', cohort: 'Pilot A' }], errors: [] }),
    generateSetupLink: async () => { generated++; return setupLink + generated; },
    createTransport: stub(async () => ({ status: 'successful' }))
  };
  const cancelled = await runWelcomeEmails({ ...options, confirmLive: async preview => {
    assert.equal(preview.total, 1);
    return false;
  }, createTransport: () => assert.fail('must confirm first') });
  assert.equal(cancelled.cancelled, true);
  assert.equal(generated, 0);
  const confirmed = { ...options, confirmLive: async () => true };
  const first = await runWelcomeEmails(confirmed);
  assert.equal((await runWelcomeEmails(confirmed)).skipped, 1);
  const resend = await runWelcomeEmails({ ...confirmed, resend: true });
  assert.equal(resend.successful, 1);
  assert.notEqual(resend.deliveries[0].messageId, first.deliveries[0].messageId);
  assert.equal((await runWelcomeEmails(confirmed)).skipped, 1);
  assert.equal(generated, 2);
});
