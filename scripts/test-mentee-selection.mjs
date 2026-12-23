import '@angular/compiler';
import { createEnvironmentInjector, runInInjectionContext } from '@angular/core';
import { Auth } from '@angular/fire/auth';
import { Firestore } from '@angular/fire/firestore';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, writeBatch } from 'firebase/firestore';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import ts from 'typescript';
import { firstValueFrom, timeout } from 'rxjs';

let environment, temporaryDirectory, selection;
const injectors = [];
const uidA = 'mentee-a';
const uidB = 'mentee-b';
const firstMatch = { id: 'a-first', mentorKey: 'mentor-1', rank: 1, menteeUid: uidA, decision: 'pending' };
const secondMatch = { id: 'a-second', mentorKey: 'mentor-2', rank: 2, menteeUid: uidA, decision: 'pending' };
const sharedMentorMatch = { ...firstMatch, id: 'b-first', menteeUid: uidB };

before(async () => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST ?? '', /^(localhost|127\.0\.0\.1|\[::1\]):\d+$/);
  await mkdir(new URL('../tmp/', import.meta.url), { recursive: true });
  temporaryDirectory = await mkdtemp(new URL('../tmp/mentee-selection-test-', import.meta.url));
  const source = await readFile(new URL('../src/app/services/matches.service.ts', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, experimentalDecorators: true
  } });
  const compiledPath = `${temporaryDirectory}/matches.service.mjs`;
  const model = await readFile(new URL('../src/app/models/match.model.ts', import.meta.url), 'utf8');
  await writeFile(`${temporaryDirectory}/match.model.mjs`, ts.transpileModule(model, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 }
  }).outputText);
  await writeFile(compiledPath, outputText.replace('../models/match.model', './match.model.mjs'));
  selection = await import(compiledPath);
  environment = await initializeTestEnvironment({
    projectId: 'demo-mentee-selection',
    firestore: { rules: await readFile(new URL('../firestore.rules', import.meta.url), 'utf8') }
  });
});

after(async () => {
  await environment?.cleanup();
  if (temporaryDirectory) await rm(temporaryDirectory, { recursive: true });
});

afterEach(() => {
  for (const injector of injectors.splice(0)) injector.destroy();
});

beforeEach(async () => {
  await environment.clearFirestore();
  await environment.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    const seed = writeBatch(db);
    seed.set(doc(db, 'users', uidA), { role: 'mentee' });
    seed.set(doc(db, 'users', uidB), { role: 'mentee' });
    for (const { id, ...match } of [firstMatch, secondMatch, sharedMentorMatch]) {
      seed.set(doc(db, 'matches', id), match);
    }
    await seed.commit();
  });
});

function openClient(uid) {
  const firestore = environment.authenticatedContext(uid).firestore();
  const db = firestore._delegate ?? firestore;
  const injector = createEnvironmentInjector([
    { provide: Auth, useValue: {
      currentUser: { uid },
      onAuthStateChanged(next) {
        next(this.currentUser);
        return () => {};
      }
    } },
    { provide: Firestore, useValue: db }
  ], null);
  injectors.push(injector);
  const service = runInInjectionContext(injector, () => new selection.MatchesService());
  return { db, service };
}

test('mentee reads only the mentee view and keeps selected matches with missing details', async () => {
  await environment.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    const batch = writeBatch(db);
    const legacy = { reasons: { en: ['legacy'] }, matchedAreas: { he: ['ישן'] } };
    batch.set(doc(db, 'matches/a-first'), { ...legacy, decision: 'selected' }, { merge: true });
    batch.set(doc(db, 'users', uidA), { selection: { matchId: firstMatch.id, mentorKey: firstMatch.mentorKey } }, { merge: true });
    batch.set(doc(db, 'mentorAssignments/mentor-1'), { menteeUid: uidA, matchId: firstMatch.id, assignedAt: new Date(1000) });
    batch.set(doc(db, 'matches/a-first/mentorView/details'), { reasonsEn: ['mentor only'] });
    batch.set(doc(db, 'matches/a-second'), legacy, { merge: true });
    batch.set(doc(db, 'matches/a-second/menteeView/details'), {
      reasonsEn: ['Experience'], reasonsHe: ['ניסיון'], matchedAreasEn: ['Career']
    });
    await batch.commit();
  });
  const { service } = openClient(uidA);
  const matches = await firstValueFrom(service.getMyMatches().pipe(timeout(10000)));
  assert.deepEqual(matches.map(match => [match.id, match.decision]), [['a-first', 'selected'], ['a-second', 'pending']]);
  assert.deepEqual(matches[0].reasons, { en: [], he: [] });
  assert.deepEqual(matches[0].matchedAreas, { en: [], he: [] });
  assert.deepEqual(matches[1].reasons, { en: ['Experience'], he: ['ניסיון'] });
  assert.deepEqual(matches[1].matchedAreas, { en: ['Career'], he: [] });
});

test('concurrent tabs choosing different mentors get one save and an already-selected error', async () => {
  const firstTab = openClient(uidA);
  const secondTab = openClient(uidA);
  const [first, second] = await Promise.allSettled([
    firstTab.service.selectMentor(firstMatch), secondTab.service.selectMentor(secondMatch)
  ]);
  const [winner, loser, chosen, unchosen] = first.status === 'fulfilled'
    ? [first, second, firstMatch, secondMatch]
    : [second, first, secondMatch, firstMatch];

  assert.equal(winner.status, 'fulfilled');
  assert.equal(loser.status, 'rejected');
  assert.ok(loser.reason instanceof selection.MenteeAlreadySelectedError);
  const reloaded = openClient(uidA);
  const profile = doc(reloaded.db, 'users', uidA);
  const before = await getDoc(profile);
  assert.equal(before.get('selection.matchId'), chosen.id);
  assert.equal((await getDoc(doc(reloaded.db, 'matches', unchosen.id))).get('decision'), 'pending');
  assert.equal((await getDoc(doc(reloaded.db, 'mentorAssignments', unchosen.mentorKey))).exists(), false);
  await reloaded.service.selectMentor(chosen);
  assert.ok((await getDoc(profile)).get('firstSelectionAt').isEqual(before.get('firstSelectionAt')));
});

test('competing mentees get one exclusive assignment and the loser sees an unavailable error', async () => {
  const firstTab = openClient(uidA);
  const secondTab = openClient(uidB);
  const [first, second] = await Promise.allSettled([
    firstTab.service.selectMentor(firstMatch), secondTab.service.selectMentor(sharedMentorMatch)
  ]);
  const firstWon = first.status === 'fulfilled';
  const [winner, loser, winningUid, losingUid, winningClient, losingClient, rejectedMatch] = firstWon
    ? [first, second, uidA, uidB, firstTab, secondTab, sharedMentorMatch]
    : [second, first, uidB, uidA, secondTab, firstTab, firstMatch];

  assert.equal(winner.status, 'fulfilled');
  assert.equal(loser.status, 'rejected');
  assert.ok(loser.reason instanceof selection.MentorUnavailableError);
  assert.equal((await getDoc(doc(winningClient.db, 'mentorAssignments', firstMatch.mentorKey))).get('menteeUid'), winningUid);
  assert.equal((await getDoc(doc(losingClient.db, 'users', losingUid))).get('selection.matchId'), undefined);
  await assert.rejects(losingClient.service.selectMentor(rejectedMatch), selection.MentorUnavailableError);
});

test('a denied match write without a competing assignment retains its original error', async () => {
  const { service } = openClient(uidB);
  await assert.rejects(service.selectMentor(firstMatch), { code: 'permission-denied' });
});
