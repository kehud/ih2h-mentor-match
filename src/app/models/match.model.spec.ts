import { matchDetails, readMatchRoot } from './match.model';

describe('V3 directional match details', () => {
  it('drops legacy detail fields without changing the selected relationship or source', () => {
    const pair = { menteeUid: 'a', mentorUid: 'b', mentorKey: 'key', rank: 2, decision: 'selected' };
    const root = Object.freeze({ ...pair, reasons: ['old'], matchedAreas: { he: ['ישן'] } });
    const stored = readMatchRoot('match', root);
    expect(stored).toEqual(jasmine.objectContaining({ ...pair, id: 'match' }));
    expect('reasons' in stored).toBeFalse();
    expect('matchedAreas' in stored).toBeFalse();
    expect(root.reasons).toEqual(['old']);
  });

  it('normalizes missing and partial views independently for both languages', () => {
    expect(matchDetails(undefined)).toEqual({
      reasons: { en: [], he: [] }, matchedAreas: { en: [], he: [] }
    });
    expect(matchDetails({ reasonsEn: ['Growth', null], reasonsHe: ['צמיחה'], matchedAreasHe: ['קריירה'] }))
      .toEqual({ reasons: { en: ['Growth'], he: ['צמיחה'] }, matchedAreas: { en: [], he: ['קריירה'] } });
  });
});
