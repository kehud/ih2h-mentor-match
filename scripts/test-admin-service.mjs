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
  // Transpile the service and its runtime model helpers against the real SDK.
  await mkdir(new URL('../tmp/', import.meta.url), { recursive: true });
  temporaryDirectory = await mkdtemp(new URL('../tmp/admin-service-test-', import.meta.url));
  for (const [folder, name] of [
    ['services', 'admin.service'], ['models', 'match.model'], ['models', 'mentee.model']
  ]) {
    const source = await readFile(new URL(`../src/app/${folder}/${name}.ts`, import.meta.url), 'utf8');
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, experimentalDecorators: true }
    });
    await writeFile(`${temporaryDirectory}/${name}.mjs`,
      outputText.replace(/\.\.\/models\/(match|mentee)\.model/g, './$1.model.mjs'));
  }
  ({ AdminService } = await import(new URL(`file://${temporaryDirectory}/admin.service.mjs`)));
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
    'matches/match-a': { menteeUid: 'mentee-a', mentorKey: 'mentor-a', decision: 'pending', rank: 1 },
    'matches/match-b': { menteeUid: 'mentee-b', mentorKey: 'mentor-a', decision: 'pending', rank: 1 },
    'adminMentors/mentor-a': { mentorFullName: 'Ignored directory name', mentorEmail: 'mentor@example.test' },
    'adminMentors/old-mentor': { mentorFullName: 'Historical mentor' }
  });
  injector = createEnvironmentInjector([{ provide: Firestore, useValue: admin._delegate ?? admin }], null);
  service = runInInjectionContext(injector, () => new AdminService());
});

test('admin details ignore root and mentor text with and without the dashboard cache', async () => {
  await seed({
    'matches/match-a': { menteeUid: 'mentee-a', mentorKey: 'mentor-a', rank: 1, decision: 'pending',
      reasons: ['legacy'], matchedAreas: { en: ['legacy area'] } },
    'matches/match-a/mentorView/details': { reasonsEn: ['mentor only'], matchedAreasHe: ['פרטי'] }
  });
  const uncached = await service.getTopMatches('mentee-a', []);
  assert.deepEqual(uncached.matchDetailsById.get('match-a'), {
    reasons: { en: [], he: [] }, matchedAreas: { en: [], he: [] }
  });

  const { mentorRows } = await service.getDashboard();
  await seed({ 'matches/match-a/menteeView/details': {
    reasonsHe: ['ניסיון'], matchedAreasEn: ['Career'], matchedAreasHe: ['קריירה']
  } });
  const cached = await service.getTopMatches('mentee-a', mentorRows);
  assert.deepEqual(cached.matchDetailsById.get('match-a'), {
    reasons: { en: [], he: ['ניסיון'] }, matchedAreas: { en: ['Career'], he: ['קריירה'] }
  });
});

test('dashboard hides historical unassigned mentors without deleting records', async () => {
  const dashboard = await service.getDashboard();
  assert.deepEqual(dashboard.mentorRows.map(row => [row.id, row.activeMatchCount]), [['mentor-a', 2]]);
  await assert.rejects(getDoc(doc(admin, 'adminMentors/old-mentor')), { code: 'permission-denied' });
  await environment.withSecurityRulesDisabled(async context => {
    assert.equal((await getDoc(doc(context.firestore(), 'adminMentors/old-mentor'))).exists(), true);
  });
});

test('groups current matches by known mentee cohort and keeps assignment global', async () => {
  await seed({
    'menteeProfiles/mentee-a': { uid: 'mentee-a', cohort: ' Pilot ' },
    'matches/orphan': { menteeUid: 'missing-profile', mentorKey: 'mentor-a' },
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

test('reserves a mentor for a canonical selection even if the assignment is missing', async () => {
  await seed({
    'users/mentee-a': { role: 'mentee', selection: { matchId: 'missing-match', mentorKey: 'old-mentor' } },
    'mentees/mentee-a': { email: 'a@example.test', selectedMentorKey: 'legacy-only-mentor' },
    'adminMentors/legacy-only-mentor': { mentorFullName: 'Legacy-only mentor' }
  });
  const dashboard = await service.getDashboard();
  const mentor = dashboard.mentorRows.find(row => row.id === 'old-mentor');
  assert.equal(mentor?.assignmentStatus, 'assigned');
  assert.equal(mentor.assignedMenteeUid, 'mentee-a');
  assert.deepEqual(dashboard.rows.find(row => row.id === 'mentee-a').assignedMentorKeys, []);
  assert.equal(dashboard.mentorRows.some(row => row.id === 'legacy-only-mentor'), false);
});

test('removes only the target match and updates cached matches without a dashboard reload', async () => {
  const dashboard = await service.getDashboard();
  await service.removeMatch('mentee-a', candidate);
  const matches = await service.getTopMatches('mentee-a', dashboard.mentorRows);
  assert.equal(matches.topMatches.length, 0);
  assert.equal((await getDoc(doc(admin, 'matches/match-a'))).exists(), false);
  assert.equal((await getDoc(doc(admin, 'matches/match-b'))).exists(), true);
  await environment.withSecurityRulesDisabled(async context => {
    assert.equal((await getDoc(doc(context.firestore(), 'adminMentors/mentor-a'))).exists(), true);
  });
  await environment.withSecurityRulesDisabled(async context => {
    assert.deepEqual((await getDoc(doc(context.firestore(), 'mentees/mentee-a'))).data(), { email: 'a@example.test' });
  });
  assert.equal((await service.getDashboard()).mentorRows.find(row => row.id === 'mentor-a').activeMatchCount, 1);
});

for (const records of [
  { 'matches/match-a': { menteeUid: 'mentee-a', mentorKey: 'mentor-a', decision: 'selected' } },
  { 'users/mentee-a': { role: 'mentee', selection: { matchId: 'match-a', mentorKey: 'other' } } },
  { 'users/mentee-a': { role: 'mentee', selection: { matchId: 'other', mentorKey: 'mentor-a' } } },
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

test('canonical names and cohort populate the dashboard while the current assignment overrides stale pointers', async () => {
  await seed({
    'users/mentor-uid': { role: 'mentor', mentorKey: 'mentor-a', email: 'canonical-mentor@example.test' },
    'mentees/mentee-a': { email: 'a@example.test', firstName: 'Legacy', selectedMentorKey: 'old-mentor' },
    'menteeProfiles/mentee-a': { uid: 'mentee-a', displayName: 'Canonical Mentee', cohort: 'Cohort ט' },
    'mentorProfiles/mentor-uid': { uid: 'mentor-uid', displayName: 'Canonical Mentor' },
    'mentorAssignments/mentor-a': { menteeUid: 'mentee-a', mentorUid: 'mentor-uid', matchId: 'match-a' }
  });
  const dashboard = await service.getDashboard();
  const mentee = dashboard.rows.find(item => item.id === 'mentee-a');
  assert.equal(service.getMenteeName(mentee), 'Canonical Mentee');
  assert.equal(mentee.cohort, 'Cohort ט');
  assert.equal(mentee.selectedMentorKey, 'mentor-a');
  assert.equal(mentee.selectedMatchId, 'match-a');
  const mentor = dashboard.mentorRows.find(item => item.id === 'mentor-a');
  assert.equal(mentor.mentorFullName, 'Canonical Mentor');
  assert.equal(mentor.mentorEmail, 'canonical-mentor@example.test');
  assert.equal(mentor.assignedMenteeUid, 'mentee-a');
});

test('writes the verified match and mentor UID on a new assignment through the canonical selection lock', async () => {
  await seed({
    'users/mentor-uid': { role: 'mentor', mentorKey: 'mentor-a' },
    'matches/match-a': { menteeId: 'mentee-a', menteeUid: 'mentee-a', mentorUid: 'mentor-uid',
      mentorKey: 'mentor-a', decision: 'pending', rank: 1 }
  });
  await service.updateTopMatchStatus('mentee-a', candidate, 'selected');
  const assignment = await getDoc(doc(admin, 'mentorAssignments/mentor-a'));
  assert.equal(assignment.get('mentorUid'), 'mentor-uid');
  assert.equal(assignment.get('matchId'), 'match-a');
  assert.equal((await getDoc(doc(admin, 'users/mentee-a'))).get('selection.mentorKey'), 'mentor-a');
  await environment.withSecurityRulesDisabled(async context => {
    assert.equal((await getDoc(doc(context.firestore(), 'mentees/mentee-a'))).get('selectedMentorKey'), undefined);
  });
});

test('canonical locks block availability and admin selection without producing a verified assignment', async () => {
  await seed({ 'users/mentee-b': { role: 'mentee', selection: { matchId: 'match-b', mentorKey: 'mentor-a' } } });
  const dashboard = await service.getDashboard();
  const mentor = dashboard.mentorRows.find(row => row.id === 'mentor-a');
  assert.equal(mentor.assignmentStatus, 'assigned');
  assert.equal(mentor.assignedMenteeUid, 'mentee-b');
  assert.deepEqual(dashboard.rows.find(row => row.id === 'mentee-b').assignedMentorKeys, []);
  assert.equal((await service.getTopMatches('mentee-a', dashboard.mentorRows)).topMatches[0].isUnavailable, true);
  await assert.rejects(service.updateTopMatchStatus('mentee-a', candidate, 'selected'), /saved selection/);
  assert.equal((await getDoc(doc(admin, 'mentorAssignments/mentor-a'))).exists(), false);
});

test('a verified assignment takes precedence over competing canonical selection claims', async () => {
  await seed({
    'users/mentee-b': { role: 'mentee', selection: { matchId: 'match-b', mentorKey: 'mentor-a' } },
    'mentorAssignments/mentor-a': { menteeUid: 'mentee-a' }
  });
  const dashboard = await service.getDashboard();
  assert.equal(dashboard.mentorRows.find(row => row.id === 'mentor-a').assignedMenteeUid, 'mentee-a');
  assert.deepEqual(dashboard.rows.find(row => row.id === 'mentee-b').assignedMentorKeys, []);
  assert.equal(service.getMenteeName(dashboard.rows.find(row => row.id === 'mentee-b')), 'mentee-b');
});
