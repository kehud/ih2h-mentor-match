import { readFileSync } from 'node:fs';
import XLSX from 'xlsx';
import { digest, normalizeEmail } from './firebase-script-utils.mjs';

const schemas = {
  Mentees: [
    'menteeEmail', 'menteeName', 'cohort', 'menteePhone', 'menteeBioEn', 'menteeBioHe',
    'menteeProfessionalBackgroundEn', 'menteeProfessionalBackgroundHe', 'menteeGoalsEn', 'menteeGoalsHe',
    'menteeInterestsEn', 'menteeInterestsHe', 'menteeHobbiesEn', 'menteeHobbiesHe', 'menteeLanguages'
  ],
  Mentors: [
    'mentorEmail', 'mentorName', 'mentorPhone', 'mentorBioEn', 'mentorBioHe', 'mentorProfessionalBackgroundEn',
    'mentorProfessionalBackgroundHe', 'mentorInterestsEn', 'mentorInterestsHe', 'mentorHobbiesEn',
    'mentorHobbiesHe', 'mentorLanguages', 'isActive'
  ],
  Matches: [
    'menteeEmail', 'mentorEmail', 'rank', 'matchScore', 'menteeReasonsEn', 'menteeReasonsHe',
    'mentorReasonsEn', 'mentorReasonsHe', 'matchedAreasEn', 'matchedAreasHe', 'generatedAt'
  ]
};
const v3Matches = [
  'menteeEmail', 'mentorEmail', 'rank', 'matchScore', 'menteeReasonsEn', 'menteeReasonsHe',
  'mentorReasonsEn', 'mentorReasonsHe', 'menteeMatchedAreasEn', 'menteeMatchedAreasHe',
  'mentorMatchedAreasEn', 'mentorMatchedAreasHe', 'generatedAt'
];
const blank = value => value == null || (typeof value === 'string' && !value.trim());
const looksLikeContact = value => /[\w.+%-]+@[\w.-]+\.[A-Za-z]{2,}|(?:\+?\d[ .()-]?){9,}/.test(value);
const isArrayField = name => /(?:Interests|Hobbies|Languages|Reasons|Areas)(?:En|He)?$/.test(name);

function parseCell(name, cell, date1904, required) {
  const value = cell?.v;
  if (cell?.f || cell?.t === 'e') throw new Error(`${name} must be a literal value`);
  if (blank(value)) {
    if (required) throw new Error(`${name} is required`);
    return undefined;
  }
  if (name.endsWith('Email')) {
    if (typeof value !== 'string') throw new Error(`${name} must be text`);
    return normalizeEmail(value, name);
  }
  if (name === 'rank' || name === 'matchScore') {
    const valid = name === 'rank' ? Number.isInteger(value) && value >= 1 && value <= 5
      : Number.isFinite(value) && value >= 0 && value <= 100;
    if (!valid) throw new Error(`Invalid ${name}`);
    return value;
  }
  if (name === 'isActive') {
    if (typeof value !== 'boolean') throw new Error('isActive must be an Excel Boolean');
    return value;
  }
  if (name === 'generatedAt') {
    const parts = typeof value === 'number' && XLSX.SSF.is_date(cell.z ?? '')
      ? XLSX.SSF.parse_date_code(value, { date1904 }) : null;
    if (!parts || !parts.y || !parts.m || !parts.d || (parts.y === 1900 && parts.m === 2 && parts.d === 29)) {
      throw new Error('generatedAt must be a valid typed Excel date-time');
    }
    return { excelSerial: value };
  }
  if (typeof value !== 'string') throw new Error(`${name} must be text`);
  if (!isArrayField(name)) return value.trim();
  let list;
  try { list = JSON.parse(value); } catch { /* Report with the worksheet cell context. */ }
  if (!Array.isArray(list) || list.some(item => typeof item !== 'string' || !item.trim())) {
    throw new Error(`${name} must be a JSON array of nonblank strings`);
  }
  return list.map(item => item.trim());
}

export function readMigrationWorkbook(bytes) {
  const workbook = XLSX.read(bytes, { type: 'buffer', cellNF: true });
  const date1904 = Boolean(workbook.Workbook?.WBProps?.date1904);
  const errors = [];
  const rows = { Mentees: [], Mentors: [], Matches: [] };
  if (workbook.SheetNames.length !== 3 || workbook.SheetNames.some(name => !Object.hasOwn(schemas, name))) {
    errors.push('Expected exactly the Mentees, Mentors, and Matches sheets.');
  }
  const v3 = workbook.Sheets.Matches?.I1?.v === 'menteeMatchedAreasEn';
  for (const [sheetName, fields] of Object.entries(v3 ? { ...schemas, Matches: v3Matches } : schemas)) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;
    const populated = new Set();
    for (const [address, cell] of Object.entries(sheet)) {
      if (address.startsWith('!') || (!cell.f && cell.t !== 'e' && blank(cell.v))) continue;
      const { r, c } = XLSX.utils.decode_cell(address);
      if (c >= fields.length) errors.push(`${sheetName}!${address}: unexpected populated column`);
      if (r) populated.add(r);
    }
    for (const [c, name] of fields.entries()) {
      const header = sheet[XLSX.utils.encode_cell({ r: 0, c })];
      if (header?.v !== name || header.f) errors.push(`${sheetName}: expected ${name} in column ${c + 1}`);
    }
    for (const r of [...populated].sort((a, b) => a - b)) {
      const row = { row: r + 1 };
      let valid = true;
      for (const [c, name] of fields.entries()) {
        const required = name.endsWith('Email') || (sheetName === 'Matches'
          && (v3 || !name.startsWith('mentorReasons')));
        try {
          const value = parseCell(name, sheet[XLSX.utils.encode_cell({ r, c })], date1904, required);
          if (v3 && ((sheetName === 'Matches' && Array.isArray(value) && value.some(looksLikeContact))
              || (sheetName === 'Mentors' && name === 'mentorName' && value && looksLikeContact(value)))) {
            throw new Error(`${name} contains contact information outside a profile contact field`);
          }
          if (value !== undefined) row[name] = value;
        } catch (error) {
          valid = false;
          errors.push(`${sheetName} row ${r + 1}: ${error.message}`);
        }
      }
      if (valid) rows[sheetName].push(row);
    }
  }
  const unique = (records, key, label) => {
    const index = new Map();
    for (const row of records) {
      const id = key(row);
      if (index.has(id)) errors.push(`${label} row ${row.row}: duplicate of row ${index.get(id).row}`);
      else index.set(id, row);
    }
    return index;
  };
  const mentees = unique(rows.Mentees, row => row.menteeEmail, 'Mentees');
  const mentors = unique(rows.Mentors, row => row.mentorEmail, 'Mentors');
  for (const [email, row] of mentees) {
    if (mentors.has(email)) errors.push(`Mentees row ${row.row}: email also appears in Mentors`);
  }
  unique(rows.Matches, row => JSON.stringify([row.menteeEmail, row.mentorEmail]), 'Match pair');
  unique(rows.Matches, row => JSON.stringify([row.menteeEmail, row.rank]), 'Match rank');
  if (!rows.Matches.length) errors.push('Matches contains no valid match rows.');
  for (const row of rows.Matches) {
    if (!mentees.has(row.menteeEmail) || !mentors.has(row.mentorEmail)) {
      errors.push(`Matches row ${row.row}: missing participant on the corresponding profile sheet`);
    }
  }
  return { version: v3 ? 3 : 2, rows, dateSystem: date1904 ? 1904 : 1900, errors };
}

export function loadV2Workbook(file) {
  const bytes = readFileSync(file);
  return { ...readMigrationWorkbook(bytes), workbookHash: digest(bytes) };
}
