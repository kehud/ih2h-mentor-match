import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import path from 'node:path';
import { mailbox } from './message.mjs';
import { readPrivateJson, writePrivateJson } from './private-files.mjs';

export const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
const tokenEndpoint = 'https://oauth2.googleapis.com/token';

async function authorize(clientId, sender, showConsentUrl) {
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const server = createServer();
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const redirectUri = `http://127.0.0.1:${server.address().port}/oauth/callback`;
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({
      client_id: clientId, redirect_uri: redirectUri, response_type: 'code',
      scope: GMAIL_SEND_SCOPE, access_type: 'offline', prompt: 'consent select_account',
      login_hint: sender, state, code_challenge: challenge, code_challenge_method: 'S256'
    }).toString();

    const code = await new Promise((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error('Google authorization timed out.')), 180_000);
      server.on('request', (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        const [route, query] = (req.url ?? '').split(/\?(.*)/s);
        const callback = new URLSearchParams(query);
        if (req.method !== 'GET' || route !== '/oauth/callback' || callback.get('state') !== state) {
          res.writeHead(400).end('Invalid Google authorization callback.');
          return;
        }
        clearTimeout(deadline);
        const code = callback.get('code');
        if (!code || callback.has('error')) {
          res.writeHead(400).end('Google authorization was declined.');
          reject(new Error('Google authorization was declined.'));
          return;
        }
        res.end('Authorization received. Return to the terminal.');
        resolve(code);
      });
      try {
        showConsentUrl(url.href);
      } catch (error) {
        clearTimeout(deadline);
        reject(error);
      }
    });
    return { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri };
  } finally {
    server.close();
  }
}

export function createGmailTransport({ directory, from, showConsentUrl, fetcher = fetch }) {
  const sender = mailbox(from);
  const tokenKey = createHash('sha256').update(sender).digest('hex');
  const tokenPath = path.join(directory, `token-${tokenKey}.json`);
  let accessToken;
  let expiresAt = 0;

  async function getAccessToken() {
    if (Date.now() < expiresAt) return accessToken;
    const client = readPrivateJson(path.join(directory, 'credentials.json'))?.installed;
    if (!client || typeof client.client_id !== 'string' || !client.client_id.trim() ||
        typeof client.client_secret !== 'string') {
      throw new Error('Save a Google Desktop OAuth client as private/gmail/credentials.json.');
    }
    const saved = readPrivateJson(tokenPath);

    async function exchange(params) {
      const response = await fetcher(tokenEndpoint, {
        method: 'POST',
        body: new URLSearchParams({ ...params, client_id: client.client_id, client_secret: client.client_secret }),
        redirect: 'error',
        signal: AbortSignal.timeout(30_000)
      });
      const data = await response.json();
      if (!response.ok) {
        if (response.status === 400 && data?.error === 'invalid_grant' && params.grant_type === 'refresh_token') {
          return undefined;
        }
        throw new Error('Google rejected the OAuth token exchange.');
      }
      if (typeof data?.access_token !== 'string' || !data.access_token ||
          !Number.isFinite(data.expires_in) || data.expires_in <= 0 ||
          (data.scope ?? (params.grant_type === 'refresh_token' ? saved.scope : null)) !== GMAIL_SEND_SCOPE) {
        throw new Error('Google did not issue a usable send-only token.');
      }
      return data;
    }

    const refreshToken = saved?.clientId === client.client_id && saved?.scope === GMAIL_SEND_SCOPE &&
      typeof saved.refreshToken === 'string' && saved.refreshToken;
    const refreshed = refreshToken && await exchange({ grant_type: 'refresh_token', refresh_token: refreshToken });
    const token = refreshed || await exchange(await authorize(client.client_id, sender, showConsentUrl));
    const nextRefreshToken = token.refresh_token || (refreshed && refreshToken);
    if (typeof nextRefreshToken !== 'string' || !nextRefreshToken) {
      throw new Error('Google did not issue a refresh token.');
    }
    if (nextRefreshToken !== refreshToken) {
      writePrivateJson(tokenPath, { clientId: client.client_id, scope: GMAIL_SEND_SCOPE, refreshToken: nextRefreshToken });
    }
    accessToken = token.access_token;
    expiresAt = Date.now() + Math.max(0, token.expires_in - 60) * 1000;
    return accessToken;
  }

  return {
    async prepare() {
      const token = await getAccessToken();
      return async function send(raw) {
        try {
          // The explicit mailbox makes Gmail enforce that the selected sender is accessible to this token.
          const url = `https://gmail.googleapis.com/gmail/v1/users/${encodeURIComponent(sender)}/messages/send`;
          const response = await fetcher(url, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ raw }),
            redirect: 'error',
            signal: AbortSignal.timeout(30_000)
          });
          if (response.ok) {
            const result = await response.json();
            if (typeof result?.id === 'string' && result.id) return { status: 'successful' };
            return { status: 'uncertain' };
          }
          await response.body?.cancel().catch(() => {});
          if ([400, 401, 403, 404, 413, 422, 429].includes(response.status)) {
            return { status: 'failed', httpStatus: response.status };
          }
          return { status: 'uncertain', httpStatus: response.status };
        } catch {
          // The server may have accepted the message before the connection failed.
          return { status: 'uncertain' };
        }
      };
    }
  };
}
