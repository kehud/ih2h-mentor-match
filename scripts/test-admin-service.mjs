// Integration tests run the actual Angular service against the local emulator.
import '@angular/compiler';
import { createEnvironmentInjector, runInInjectionContext } from '@angular/core';
import { Firestore } from '@angular/fire/firestore';
import { readFile, writeFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { Timestamp, doc, getDoc, writeBatch } from 'firebase/firestore';

let environment, admin, injector, service, temporaryDirectory, AdminService;
const candidate = { id: 'match-a', mentorKey: 'mentor-a', rank: 1 };

before(async () => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'A local Firestore emulator is required.');
  // Transpile only the service under test. Type-only model imports disappear;
  // Angular and Firestore imports stay real, including the transaction code.
  await mkdir(new URL('../tmp/', import.meta.url), { recursive: true });
  temporaryDirectory = await mkdtemp(new URL('../tmp/admin-service-test-', import.meta.url));
  const source = await readFile(new URL('../src/app/services/admin.service.ts', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, experimentalDecorators: true
  } });
  const compiledPath = `${temporaryDirectory}/admin.service.mjs`;
  await writeFile(compiledPath, outputText);
  ({ AdminService } = await import(compiledPath));
  environment = await initializeTestEnvironment({
    projectId: 'demo-admin-service',
    firestore: { rules: await readFile(new URL('../firestore.rules', import.meta.url), 'utf8') }
  });
  admin = environment.authenticatedContext('admin').firestore();
});

after(async () => {
  injector?.destroy();
  await environment?.cleanup();
  if (temporaryDirectory) await rm(temporaryDirectory, { recursive: true });
});

async function seed(records) {
  await environment.withSecurityRulesDisabled(async context => {
    const batch = writeBatch(context.firestore());
    for (const [path, data] of Object.entries(records)) batch.set(doc(context.firestore(), path), data);
    await batch.commit();
  });
}

beforeEach(async () => {
  injector?.destroy();
  await environment.clearFirestore();
  await seed({
    'users/admin': { role: 'admin' },
    'users/mentee-a': { role: 'mentee' },
    'users/mentee-b': { role: 'mentee' },
    'mentees/mentee-a': { email: 'a@example.test' },
    'mentees/mentee-b': { email: 'b@example.test' },
    'matches/match-a': { menteeId: 'mentee-a', mentorKey: 'mentor-a', decision: 'pending', rank: 1 },
    'matches/match-b': { menteeId: 'mentee-b', mentorKey: 'mentor-a', decision: 'pending', rank: 1 },
    'adminMentors/mentor-a': { mentorFullName: 'Current mentor' },
    'adminMentors/old-mentor': { mentorFullName: 'Historical mentor' }
  });
  injector = createEnvironmentInjector([{ provide: Firestore, useValue: admin._delegate ?? admin }], null);
  service = runInInjectionContext(injector, () => new AdminService());
});

test('dashboard hides historical unassigned mentors without deleting records', async () => {
  const dashboard = await service.getDashboard();
  assert.deepEqual(dashboard.mentorRows.map(row => [row.id, row.activeMatchCount]), [['mentor-a', 2]]);
  assert.equal((await getDoc(doc(admin, 'adminMentors/old-mentor'))).exists(), true);
});

test('groups current matches by known mentee cohort and keeps assignment global', async () => {
  await seed({
    'mentees/mentee-a': { email: 'a@example.test', cohort: ' Pilot ' },
    'matches/orphan': { menteeId: 'missing-profile', mentorKey: 'mentor-a' },
    'mentorAssignments/mentor-a': { menteeUid: 'mentee-b' }
  });
  const { mentorRows: [mentor] } = await service.getDashboard();
  assert.deepEqual(mentor.activeMatchCountsByCohort, new Map([['Pilot', 1], [null, 1]]));
  assert.equal(mentor.activeMatchCount, 3);
  assert.equal(mentor.assignmentStatus, 'assigned');
});

test('projects Connected evidence only for the current assignment instance', async () => {
  const assignedAt = Timestamp.fromMillis(1000);
  const record = {
    menteeUid: 'mentee-a', assignedAt, portalMenteeUid: 'mentee-a',
    portalAssignmentAt: assignedAt, firstPortalAccessAt: Timestamp.fromMillis(2000)
  };
  await seed({ 'mentorAssignments/mentor-a': record });
  assert.equal((await service.getDashboard()).mentorRows[0].connectedMenteeUid, 'mentee-a');
  await seed({ 'mentorAssignments/mentor-a': { ...record, assignedAt: Timestamp.fromMillis(3000) } });
  assert.equal((await service.getDashboard()).mentorRows[0].connectedMenteeUid, undefined);
});

test('keeps assigned mentors that no longer have matches, including missing mentor details', async () => {
  await seed({
    'mentorAssignments/old-mentor': { menteeUid: 'mentee-b' },
    'mentorAssignments/missing-details': { menteeUid: 'mentee-a' }
  });
  const dashboard = await service.getDashboard();
  for (const id of ['old-mentor', 'missing-details']) {
    const mentor = dashboard.mentorRows.find(row => row.id === id);
    assert.equal(mentor.assignmentStatus, 'assigned');
    assert.equal(mentor.activeMatchCount, 0);
  }
});

test('preserves assignments even when the assigned account is excluded from the mentee dashboard', async () => {
  await seed({ 'mentorAssignments/old-mentor': { menteeUid: 'admin' } });
  const dashboard = await service.getDashboard();
  assert.equal(dashboard.mentorRows.find(row => row.id === 'old-mentor').assignmentStatus, 'assigned');
});

test('preserves a profile selection even if its assignment record is missing', async () => {
  await seed({ 'mentees/mentee-a': { email: 'a@example.test', selectedMentorKey: 'old-mentor' } });
  const dashboard = await service.getDashboard();
  const mentor = dashboard.mentorRows.find(row => row.id === 'old-mentor');
  assert.equal(mentor.assignmentStatus, 'assigned');
  assert.equal(mentor.assignedMenteeUid, 'mentee-a');
});

test('removes only the target match and updates cached matches without a dashboard reload', async () => {
  const dashboard = await service.getDashboard();
  await service.removeMatch('mentee-a', candidate);
  const matches = await service.getTopMatches('mentee-a', dashboard.mentorRows);
  assert.equal(matches.topMatches.length, 0);
  assert.equal((await getDoc(doc(admin, 'matches/match-a'))).exists(), false);
  assert.equal((await getDoc(doc(admin, 'matches/match-b'))).exists(), true);
  assert.equal((await getDoc(doc(admin, 'adminMentors/mentor-a'))).exists(), true);
  assert.deepEqual((await getDoc(doc(admin, 'mentees/mentee-a'))).data(), { email: 'a@example.test' });
  assert.equal((await service.getDashboard()).mentorRows.find(row => row.id === 'mentor-a').activeMatchCount, 1);
});

for (const records of [
  { 'matches/match-a': { menteeId: 'mentee-a', mentorKey: 'mentor-a', decision: 'selected' } },
  { 'mentees/mentee-a': { selectedMatchId: 'match-a' } },
  { 'mentees/mentee-a': { selectedMentorKey: 'mentor-a' } },
  { 'mentorAssignments/mentor-a': { menteeUid: 'mentee-a' } },
  { 'mentorAssignments/mentor-a': { menteeUid: 'mentee-b' } }
]) {
  test(`current selection/assignment blocks removal: ${JSON.stringify(records)}`, async () => {
    await service.getDashboard(); // Simulate an already loaded, stale panel.
    await seed(records);
    await assert.rejects(service.removeMatch('mentee-a', candidate), /already selected or assigned/);
    assert.equal((await getDoc(doc(admin, 'matches/match-a'))).exists(), true);
  });
}

test('rejects a mismatched mentee or mentor before deleting', async () => {
  await assert.rejects(service.removeMatch('mentee-b', candidate), /no longer belongs/);
  await assert.rejects(service.removeMatch('mentee-a', { ...candidate, mentorKey: 'other-mentor' }), /no longer belongs/);
  assert.equal((await getDoc(doc(admin, 'matches/match-a'))).exists(), true);
});

test('selection and clearing continue to update all three records and the match cache', async () => {
  const dashboard = await service.getDashboard();
  await service.updateTopMatchStatus('mentee-a', candidate, 'selected');
  assert.equal((await service.getTopMatches('mentee-a', dashboard.mentorRows)).topMatches[0].decision, 'selected');
  await assert.rejects(service.removeMatch('mentee-a', candidate), /already selected or assigned/);
  await service.clearTopMatchSelection('mentee-a', candidate);
  assert.equal((await service.getTopMatches('mentee-a', dashboard.mentorRows)).topMatches[0].decision, 'pending');
  await service.removeMatch('mentee-a', candidate);
});
