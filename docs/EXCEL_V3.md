# Excel V3 matching contract

The V3 importer accepts exactly three sheets. Use literal cell values and these headers in order.

| Sheet | Ordered headers |
| --- | --- |
| Mentees | `menteeEmail`, `menteeName`, `cohort`, `menteePhone`, `menteeBioEn`, `menteeBioHe`, `menteeProfessionalBackgroundEn`, `menteeProfessionalBackgroundHe`, `menteeGoalsEn`, `menteeGoalsHe`, `menteeInterestsEn`, `menteeInterestsHe`, `menteeHobbiesEn`, `menteeHobbiesHe`, `menteeLanguages` |
| Mentors | `mentorEmail`, `mentorName`, `mentorPhone`, `mentorBioEn`, `mentorBioHe`, `mentorProfessionalBackgroundEn`, `mentorProfessionalBackgroundHe`, `mentorInterestsEn`, `mentorInterestsHe`, `mentorHobbiesEn`, `mentorHobbiesHe`, `mentorLanguages`, `isActive` |
| Matches | `menteeEmail`, `mentorEmail`, `rank`, `matchScore`, `menteeReasonsEn`, `menteeReasonsHe`, `mentorReasonsEn`, `mentorReasonsHe`, `menteeMatchedAreasEn`, `menteeMatchedAreasHe`, `mentorMatchedAreasEn`, `mentorMatchedAreasHe`, `generatedAt` |

Example reason cell `["Experience in the target field"]`. Example area cell `["Data analysis","Interview practice"]`. Use `[]` for an explicitly empty required V3 list. All reasons, areas, hobbies, interests and languages use JSON string arrays when provided. Participant emails and all V3 match cells are required. Rank is 1–5 and score is 0–100. `generatedAt` is a typed Excel date-time. New matches require the workbook's verified time offset.

The importer uses normalized email to resolve Auth UID and preserves existing credentials. It writes safe recommendation metadata to the root match. Each audience's localized columns map to `reasonsEn/He` and `matchedAreasEn/He` in its own details document. It writes reviewed workbook contact and shareable profile fields to role profiles, formatting localized hobbies and interests as newline-separated text. Source intake stays private. Admin assignment approval controls counterpart access. Import does not approve assignments or send mail.

V3 import preserves existing match identity, ranking, scores, decisions and timestamps. Review conflicting values and rank collisions. The protected selection's recommendation set remains frozen. The historical V2 workbook header is recognized for read-only previews and local emulators. Its shared `matchedAreasEn/He` maps to the mentee view. An absent mentor area remains missing.

```sh
npm run import-v3 -- ./v3-workbook.xlsx --dry-run
npm run import-v3 -- ./v3-workbook.xlsx --dry-run --live --new-match-offset=+02:00
```

Use `--live` without `--dry-run` only for a separately approved V3 import with the same workbook and verified offset. Use the existing private reservation and receipt directory. Provide `MENTOR_KEY_SECRET` for connected previews and imports. Workbook contact must be approved for sharing with assigned counterparts.

For contact-only updates to an existing canonical profile, the trusted publisher can preview specific absent fields with a V3 workbook tied to the verified intake row:

```sh
node scripts/publish-assignment-profile.mjs --live --uid "$UID" --subject mentor \
  --operator "$OPERATOR_UID" --workbook ./v3-workbook.xlsx --fields email,phone
```

Change the subject to `mentee` for a mentee profile. Confirm the reviewed hash before writing. Existing conflicting profile values are held. Historical approval scoped to a specific pair remains in its recipient disclosure.
