export function readPasswordAction(query: string, fragment: string, expectedApiKey: string) {
  const queryParams = new URLSearchParams(query);
  const fragmentParams = new URLSearchParams(fragment);
  const params = fragmentParams.has('oobCode') ? fragmentParams : queryParams;
  const code = params.get('oobCode');
  if (['mode', 'oobCode', 'apiKey'].some(key => params.getAll(key).length !== 1) ||
      params.get('mode') !== 'resetPassword' || !code || !/^[\w-]{1,1024}$/.test(code) ||
      !expectedApiKey || params.get('apiKey') !== expectedApiKey || params.has('tenantId')) return null;
  return { code, language: params.get('lang') };
}

export function passwordChecks(password: string) {
  return { length: password.length >= 8, lowercase: /[a-z]/.test(password), digit: /[0-9]/.test(password) };
}
