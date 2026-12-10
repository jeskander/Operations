/**
 * The patient fields every app shares, whatever its own table calls them.
 *
 * Each app keeps its own records and maps them to this shape in lib/patient-core.ts. Shared parts
 * (the side panel, the row's second line, the identity strip) read only this, so they behave the
 * same in every app. Canonical copy in Theatres (shared/); scripts/sync-theme.sh copies it out.
 */

export type AppId = "theatres" | "oncall" | "clinic";

export type PatientCore = {
  /** The app's own record id. */
  id: string;
  app: AppId;
  name: string | null;
  mrn: string | null;
  nhsNumber: string | null;
  /** YYYY-MM-DD. */
  dob: string | null;
  /** From the date of birth when there is one; otherwise as recorded. */
  age: number | null;
  sex: "M" | "F" | null;
  /** Written out, e.g. "Right neck of femur fracture". */
  diagnosis: string | null;
  /** Written out, e.g. "Right total knee replacement". */
  procedure: string | null;
  /** The list form, e.g. "R NOF #" or "L TKR". */
  short: string | null;
  /** The day of this visit: surgery, the on-call, or clinic. YYYY-MM-DD. */
  date: string | null;
  archivedAt: string | null;
  /** Why it needs you, if it does: shows the rose dot. */
  needsYou: string | null;
};

/** Age in whole years on a day (today by default), from a YYYY-MM-DD date of birth. */
export function ageOn(dob: string | null, on: Date = new Date()): number | null {
  const m = dob?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  let age = on.getFullYear() - y;
  if (on.getMonth() + 1 < mo || (on.getMonth() + 1 === mo && on.getDate() < d)) age--;
  return age >= 0 && age < 130 ? age : null;
}

/** An MRN as stored and compared: no spaces, upper case. */
export function normaliseMrn(mrn: string | null | undefined): string | null {
  const s = (mrn ?? "").replace(/\s+/g, "").toUpperCase();
  return s || null;
}

/** Whether a 10-digit NHS number passes its check digit (spaces allowed). */
export function isValidNhsNumber(nhs: string | null | undefined): boolean {
  const digits = (nhs ?? "").replace(/\s+/g, "");
  if (!/^\d{10}$/.test(digits)) return false;
  const sum = [...digits.slice(0, 9)].reduce((n, c, i) => n + Number(c) * (10 - i), 0);
  const check = 11 - (sum % 11);
  if (check === 10) return false;
  return (check === 11 ? 0 : check) === Number(digits[9]);
}

/** An NHS number as people read it: 485 777 3456. */
export function formatNhsNumber(nhs: string | null | undefined): string | null {
  const digits = (nhs ?? "").replace(/\s+/g, "");
  return /^\d{10}$/.test(digits) ? `${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6)}` : nhs || null;
}

/** What a row's second line can show. */
export const PATIENT_LINES = {
  short: "List form",
  procedure: "Operation",
  diagnosis: "Diagnosis",
  mrn: "MRN",
  nhsNumber: "NHS number",
  age: "Age and sex",
  dob: "Date of birth",
} as const;

export type PatientLine = keyof typeof PATIENT_LINES;

/** The text for one of a row's lines, or null when this patient has nothing for it. */
export function lineText(p: PatientCore, line: PatientLine): string | null {
  switch (line) {
    case "age":
      return p.age === null ? null : `${p.age}${p.sex ?? ""}`;
    case "nhsNumber":
      return formatNhsNumber(p.nhsNumber);
    case "dob":
      return p.dob ? p.dob.split("-").reverse().join("/") : null;
    default:
      return p[line] || null;
  }
}
