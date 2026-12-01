import { mailbox } from './message.mjs';

function unescapeSpreadsheetCell(value) {
  return value.replace(/^'(?=[=+\-@\t\r\n])/, '');
}

export function parseCredentialsCsv(source) {
  const records = [];
  const field = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r\n|[\r\n]|$)/gy;
  let values = [];
  let delimiter;
  while (field.lastIndex < source.length || delimiter === ',') {
    const match = field.exec(source);
    if (!match) return { rows: [], errors: [{ record: records.length + 1, issue: 'Invalid CSV quoting or separator.' }] };
    values.push(match[1]?.replaceAll('""', '"') ?? match[2]);
    delimiter = match[3];
    if (delimiter !== ',') {
      records.push(values);
      values = [];
    }
  }

  const headers = records.shift()?.map(value => value.trim().toLowerCase()) ?? [];
  const requiredHeaders = ['name', 'email', 'cohort'];
  const allowedHeaders = [...requiredHeaders, 'password', 'reset_id'];
  if (new Set(headers).size !== headers.length ||
      !requiredHeaders.every(header => headers.includes(header)) ||
      !headers.every(header => allowedHeaders.includes(header))) {
    return { rows: [], errors: [{ record: 1, issue: 'Expected name, email, and cohort columns, with optional password and reset_id columns.' }] };
  }

  const rows = [];
  const errors = [];
  const seen = new Set();
  for (const [index, values] of records.entries()) {
    const record = index + 2;
    if (values.length === 1 && !values[0].trim()) continue;
    if (values.length !== headers.length || values.some(value => /[\u0000-\u001f\u007f]/.test(value))) {
      errors.push({ record, issue: 'Expected matching columns without control characters.' });
      continue;
    }
    const name = unescapeSpreadsheetCell(values[headers.indexOf('name')]).trim();
    const resetId = values[headers.indexOf('reset_id')];
    let email;
    try {
      email = mailbox(unescapeSpreadsheetCell(values[headers.indexOf('email')]));
    } catch {
      errors.push({ record, issue: 'Invalid login email address.' });
      continue;
    }
    if (seen.has(email)) errors.push({ record, issue: 'Duplicate login email address.' });
    seen.add(email);
    if (resetId !== undefined && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(resetId)) {
      errors.push({ record, issue: 'Invalid reset ID.' });
    }
    rows.push({ record, name, email, cohort: unescapeSpreadsheetCell(values[headers.indexOf('cohort')]), ...(resetId ? { resetId } : {}) });
  }
  if (!rows.length && !errors.length) errors.push({ issue: 'CSV contains no credentials.' });
  return { rows, errors };
}
