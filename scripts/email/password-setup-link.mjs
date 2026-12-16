export const appUrl = 'https://mentor-mentee-mvp.web.app/';

export function createSetupLinkGenerator({ auth, db }) {
  return async ({ email, resetId }) => {
    if (resetId) {
      const user = await auth.getUserByEmail(email);
      const state = (await db.doc(`passwordResetSessions/${user.uid}`).get()).data();
      if (state?.resetId !== resetId || !Number.isSafeInteger(state.authAfter)) {
        throw new Error('The password reset is incomplete or has been superseded.');
      }
    }
    const source = new URL(await auth.generatePasswordResetLink(email));
    const params = source.searchParams;
    const mode = params.get('mode');
    const code = params.get('oobCode');
    const apiKey = params.get('apiKey');
    if (source.protocol !== 'https:' || source.username || source.password ||
        ['mode', 'oobCode', 'apiKey'].some(key => params.getAll(key).length !== 1) ||
        mode !== 'resetPassword' || !code || !/^[\w-]{1,1024}$/.test(code) ||
        !apiKey || !/^[\w-]{1,128}$/.test(apiKey) || params.has('tenantId')) {
      throw new Error('Firebase did not return a supported password reset action.');
    }
    const link = new URL('password-setup', appUrl);
    // Keep bearer codes out of Hosting request URLs.
    link.hash = new URLSearchParams({ mode, oobCode: code, apiKey, lang: params.get('lang') || 'he' }).toString();
    return link.href;
  };
}

export const liveTestUid = 'welcome-email-e2e';

export function assertLiveTestUser(user) {
  if (user.uid !== liveTestUid || !user.email || user.disabled ||
      !user.providerData.some(provider => provider.providerId === 'password') ||
      Object.keys(user.customClaims ?? {}).length) {
    throw new Error('The dedicated test account is unavailable or has privileges.');
  }
}

export function assertLiveTestDocuments(role, profile, email) {
  if ((role.exists && (role.get('role') !== 'mentee' || role.get('email') !== email)) ||
      (profile.exists && profile.get('uid') !== liveTestUid)) {
    throw new Error('The dedicated test account has incompatible application data.');
  }
}

export async function assertLiveTestIsolation(db, email) {
  const uid = liveTestUid;
  const [role, profile, matches, legacyMatches, assignments] = await Promise.all([
    db.doc(`users/${uid}`).get(),
    db.doc(`menteeProfiles/${uid}`).get(),
    db.collection('matches').where('menteeUid', '==', uid).limit(1).get(),
    db.collection('matches').where('menteeId', '==', uid).limit(1).get(),
    db.collection('mentorAssignments').where('menteeUid', '==', uid).limit(1).get()
  ]);
  if (!matches.empty || !legacyMatches.empty || !assignments.empty) {
    throw new Error('The dedicated test account has application data.');
  }
  assertLiveTestDocuments(role, profile, email);
}

export async function createLiveTestSetup({ auth, db }) {
  const user = await auth.getUser(liveTestUid);
  assertLiveTestUser(user);
  await assertLiveTestIsolation(db, user.email);
  const email = user.email;
  const setupLink = await createSetupLinkGenerator({ auth, db })({ email });
  return { email, setupLink };
}
