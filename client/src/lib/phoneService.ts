/**
 * Phone number classification for the SMS Gateway sheet separator.
 *
 * Pure functions, no imports — used by the Bitswaresol admin page and
 * tested from server/phoneService.test.ts.
 *
 * Definitions (matching how the supervisor's sheets are named):
 * - "with NDC" = full international digits, country code included
 *   (e.g. 92335518204).
 * - "without NDC" = national number, country code stripped
 *   (e.g. 335518204).
 * - "service" = the operator the prefix was originally allocated to
 *   (PTA numbering plan for Pakistan). Mobile number portability means
 *   a prefix shows where the number started, not necessarily where it
 *   is today — the UI says so.
 */

export interface NumberInfo {
  /** Full international digits, e.g. 92335518204. */
  withNdc: string;
  /** National digits without the country code, e.g. 335518204. */
  withoutNdc: string;
  country: string;
  countryCode: string;
  /** Operator by prefix, or "Unknown". */
  service: string;
}

const COUNTRY_CODES: Array<{ code: string; country: string }> = [
  { code: "92", country: "Pakistan" },
  { code: "880", country: "Bangladesh" },
  { code: "998", country: "Uzbekistan" },
  { code: "996", country: "Kyrgyzstan" },
  { code: "63", country: "Philippines" },
  { code: "222", country: "Mauritania" },
  { code: "504", country: "Honduras" },
  { code: "52", country: "Mexico" },
  { code: "91", country: "India" },
  { code: "971", country: "United Arab Emirates" },
  { code: "966", country: "Saudi Arabia" },
  { code: "44", country: "United Kingdom" },
  { code: "1", country: "USA/Canada" },
];

/** Pakistan operator by the 3-digit mobile prefix after +92 (PTA plan). */
export function pakistanService(prefix3: string): string {
  const n = Number(prefix3);
  if (Number.isNaN(n)) return "Unknown";
  if (n >= 300 && n <= 309) return "Jazz";
  if (n >= 310 && n <= 319) return "Zong";
  if (n >= 320 && n <= 329) return "Jazz";
  if (n >= 330 && n <= 338) return "Ufone";
  if (n === 339) return "Onic";
  if (n >= 340 && n <= 349) return "Telenor";
  if (n === 355) return "SCO";
  if (n === 370 || n === 371) return "Zong";
  return "Unknown";
}

/** Bangladesh operator by the 2-digit mobile prefix after +880. */
export function bangladeshService(prefix2: string): string {
  if (prefix2 === "13" || prefix2 === "17") return "Grameenphone";
  if (prefix2 === "14" || prefix2 === "19") return "Banglalink";
  if (prefix2 === "15") return "Teletalk";
  if (prefix2 === "16" || prefix2 === "18") return "Robi";
  return "Unknown";
}

function serviceFor(countryCode: string, national: string): string {
  if (countryCode === "92") return pakistanService(national.slice(0, 3));
  if (countryCode === "880") return bangladeshService(national.slice(0, 2));
  return "Unknown";
}

/**
 * Classify one number. Returns null when no usable number (7–15 digits)
 * can be found in the input. Accepts +92…, 0092…, 03… and bare forms.
 */
export function classifyNumber(raw: string | null | undefined): NumberInfo | null {
  let digits = String(raw ?? "").replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.length < 7 || digits.length > 15) return null;

  let intl = digits;
  if (digits.startsWith("03") && (digits.length === 10 || digits.length === 11)) {
    intl = "92" + digits.slice(1);
  } else if (digits.length === 10 && digits.startsWith("3")) {
    intl = "92" + digits;
  }

  const match = [...COUNTRY_CODES]
    .sort((a, b) => b.code.length - a.code.length)
    .find((c) => intl.startsWith(c.code));
  if (!match) {
    return { withNdc: intl, withoutNdc: intl, country: "Unknown", countryCode: "", service: "Unknown" };
  }
  const national = intl.slice(match.code.length);
  return {
    withNdc: intl,
    withoutNdc: national || intl,
    country: match.country,
    countryCode: match.code,
    service: serviceFor(match.code, national),
  };
}

/**
 * Extract numbers from free text (a pasted cell such as
 * "ufone 92335518204" or "+92 335 518204"), classified + deduped by
 * their with-NDC form, in first-seen order.
 */
export function extractNumbers(text: string | null | undefined): NumberInfo[] {
  const seen = new Set<string>();
  const out: NumberInfo[] = [];
  for (const line of String(text ?? "").split(/\r?\n/)) {
    for (const m of line.match(/\+?\d[\d \t\-()]{5,}\d/g) ?? []) {
      const info = classifyNumber(m);
      if (!info || seen.has(info.withNdc)) continue;
      seen.add(info.withNdc);
      out.push(info);
    }
  }
  return out;
}
