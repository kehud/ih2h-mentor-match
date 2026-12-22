import { readFileSync } from 'node:fs';
import { deleteApp } from 'firebase-admin/app';
import { digest, initializeScriptFirebase } from './firebase-script-utils.mjs';

const source = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');
const rules = source.replace(/\ballow\s+([\w,\s]+):\s*if\s+[^;]+;/g, (statement, methods) =>
  methods.split(',').some(method => ['write', 'create', 'update', 'delete'].includes(method.trim()))
    ? 'allow ' + methods.trim() + ': if false;'
    : statement);
for (const match of rules.matchAll(/\ballow\s+([^:]+):\s*if\s+([^;]+);/g)) {
  if (match[2].trim() !== 'false' && match[1].split(',').some(method => !['read', 'get', 'list'].includes(method.trim()))) {
    throw new Error('Unexpected mutation permission in read-only rules.');
  }
}
if (process.argv.length === 2) {
  process.stdout.write(rules);
} else {
  const mode = process.argv[2];
  if (process.argv.length !== 3 || !['--verify-live', '--verify-final'].includes(mode)) throw new Error('Invalid verification option.');
  const expected = mode === '--verify-live' ? rules : source;
  const { app, target } = initializeScriptFirebase({ live: true, requireFirestore: true });
  try {
    const { access_token: token } = await app.options.credential.getAccessToken();
    async function read(resource) {
      const response = await fetch('https://firebaserules.googleapis.com/v1/' + resource, {
        headers: { Authorization: 'Bearer ' + token }
      });
      if (!response.ok) throw new Error('Rules API returned HTTP ' + response.status);
      return response.json();
    }
    const releasePath = 'projects/' + target + '/releases/cloud.firestore';
    const { rulesetName } = await read(releasePath);
    const { source: active } = await read(rulesetName);
    if (active.files.length !== 1 || active.files[0].content !== expected
      || (await read(releasePath)).rulesetName !== rulesetName) {
      throw new Error('Deployed rules do not match the expected release.');
    }
    console.log(rulesetName + ' ' + digest(expected));
  } finally {
    await deleteApp(app);
  }
}
