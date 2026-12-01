import { passwordChecks, readPasswordAction } from './password-action';

describe('password setup', () => {
  it('requires 8 characters, a lowercase English letter, and an ASCII digit', () => {
    expect(passwordChecks('abcdefg1')).toEqual({ length: true, lowercase: true, digit: true });
    expect(passwordChecks('ABCDEFG1').lowercase).toBeFalse();
    expect(passwordChecks('abcdefgh').digit).toBeFalse();
    expect(passwordChecks('אבגדהוז1').lowercase).toBeFalse();
    expect(passwordChecks('abcdef1').length).toBeFalse();
  });

  it('accepts Firebase query links and fragment links without following their redirects', () => {
    const query = 'mode=resetPassword&oobCode=sample-code&apiKey=mock-key&lang=he&continueUrl=https://outside.example';
    const expected = { code: 'sample-code', language: 'he' } as const;
    expect(readPasswordAction(query, '', 'mock-key')).toEqual(expected);
    expect(readPasswordAction('', query, 'mock-key')).toEqual(expected);
  });

  it('requires an unambiguous API key for the configured Firebase project', () => {
    const action = 'mode=resetPassword&oobCode=sample-code';
    expect(readPasswordAction(action, '', 'mock-key')).toBeNull();
    expect(readPasswordAction(action + '&apiKey=other-key', '', 'mock-key')).toBeNull();
    expect(readPasswordAction(action + '&apiKey=mock-key&apiKey=mock-key', '', 'mock-key')).toBeNull();
  });

  it('rejects missing, duplicated, malformed and unsupported actions', () => {
    expect(readPasswordAction('mode=resetPassword', '', 'mock-key')).toBeNull();
    expect(readPasswordAction('mode=resetPassword&oobCode=one&oobCode=two', '', 'mock-key')).toBeNull();
    expect(readPasswordAction('mode=resetPassword&oobCode=%3Cscript%3E', '', 'mock-key')).toBeNull();
    expect(readPasswordAction('mode=signIn&oobCode=one', '', 'mock-key')).toBeNull();
  });
});
