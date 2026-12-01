// The reset journal lives in Firestore so partial resets are fail-closed even
// if the operator's computer loses access between Auth and Firestore writes.
export async function rotatePassword({ auth, db, uid, resetId, password }) {
  const ref = db.doc(`passwordResetSessions/${uid}`);
  const completed = ref.collection('completed').doc(resetId);
  const pending = await db.runTransaction(async tx => {
    const [current, previous] = await tx.getAll(ref, completed);
    if (previous.exists) return false;
    const state = current.data();
    if (state?.resetId === resetId) return state.authAfter === null;
    if (state?.authAfter === null) throw new Error('Another reset is pending for this user.');
    tx.set(ref, { resetId, authAfter: null });
    return true;
  });
  if (!pending) return false;

  await auth.updateUser(uid, { password });
  await auth.revokeRefreshTokens(uid);
  const user = await auth.getUser(uid);
  const authAfter = Date.parse(user.tokensValidAfterTime) / 1000;
  if (!Number.isSafeInteger(authAfter) || authAfter <= 0) throw new Error('Missing Auth revocation timestamp.');

  await db.runTransaction(async tx => {
    const state = (await tx.get(ref)).data();
    if (state?.resetId !== resetId || state.authAfter !== null) throw new Error('Reset state changed.');
    tx.update(ref, { authAfter });
    tx.create(completed, { authAfter });
  });
  return true;
}
