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
  { code: "1", country: "USA/Canada" },
  { code: "7", country: "Russia/Kazakhstan" },
  { code: "20", country: "Egypt" },
  { code: "27", country: "South Africa" },
  { code: "30", country: "Greece" },
  { code: "31", country: "Netherlands" },
  { code: "32", country: "Belgium" },
  { code: "33", country: "France" },
  { code: "34", country: "Spain" },
  { code: "36", country: "Hungary" },
  { code: "39", country: "Italy" },
  { code: "40", country: "Romania" },
  { code: "41", country: "Switzerland" },
  { code: "43", country: "Austria" },
  { code: "44", country: "United Kingdom" },
  { code: "45", country: "Denmark" },
  { code: "46", country: "Sweden" },
  { code: "47", country: "Norway" },
  { code: "48", country: "Poland" },
  { code: "49", country: "Germany" },
  { code: "51", country: "Peru" },
  { code: "52", country: "Mexico" },
  { code: "53", country: "Cuba" },
  { code: "54", country: "Argentina" },
  { code: "55", country: "Brazil" },
  { code: "56", country: "Chile" },
  { code: "57", country: "Colombia" },
  { code: "58", country: "Venezuela" },
  { code: "60", country: "Malaysia" },
  { code: "61", country: "Australia" },
  { code: "62", country: "Indonesia" },
  { code: "63", country: "Philippines" },
  { code: "64", country: "New Zealand" },
  { code: "65", country: "Singapore" },
  { code: "66", country: "Thailand" },
  { code: "81", country: "Japan" },
  { code: "82", country: "South Korea" },
  { code: "84", country: "Vietnam" },
  { code: "86", country: "China" },
  { code: "90", country: "Turkey" },
  { code: "91", country: "India" },
  { code: "92", country: "Pakistan" },
  { code: "93", country: "Afghanistan" },
  { code: "94", country: "Sri Lanka" },
  { code: "95", country: "Myanmar" },
  { code: "98", country: "Iran" },
  { code: "211", country: "South Sudan" },
  { code: "212", country: "Morocco" },
  { code: "213", country: "Algeria" },
  { code: "216", country: "Tunisia" },
  { code: "218", country: "Libya" },
  { code: "220", country: "Gambia" },
  { code: "221", country: "Senegal" },
  { code: "222", country: "Mauritania" },
  { code: "223", country: "Mali" },
  { code: "224", country: "Guinea" },
  { code: "225", country: "Ivory Coast" },
  { code: "226", country: "Burkina Faso" },
  { code: "227", country: "Niger" },
  { code: "228", country: "Togo" },
  { code: "229", country: "Benin" },
  { code: "230", country: "Mauritius" },
  { code: "231", country: "Liberia" },
  { code: "232", country: "Sierra Leone" },
  { code: "233", country: "Ghana" },
  { code: "234", country: "Nigeria" },
  { code: "235", country: "Chad" },
  { code: "236", country: "Central African Republic" },
  { code: "237", country: "Cameroon" },
  { code: "238", country: "Cape Verde" },
  { code: "239", country: "Sao Tome and Principe" },
  { code: "240", country: "Equatorial Guinea" },
  { code: "241", country: "Gabon" },
  { code: "242", country: "Congo" },
  { code: "243", country: "DR Congo" },
  { code: "244", country: "Angola" },
  { code: "245", country: "Guinea-Bissau" },
  { code: "246", country: "Diego Garcia" },
  { code: "248", country: "Seychelles" },
  { code: "249", country: "Sudan" },
  { code: "250", country: "Rwanda" },
  { code: "251", country: "Ethiopia" },
  { code: "252", country: "Somalia" },
  { code: "253", country: "Djibouti" },
  { code: "254", country: "Kenya" },
  { code: "255", country: "Tanzania" },
  { code: "256", country: "Uganda" },
  { code: "257", country: "Burundi" },
  { code: "258", country: "Mozambique" },
  { code: "260", country: "Zambia" },
  { code: "261", country: "Madagascar" },
  { code: "262", country: "Reunion" },
  { code: "263", country: "Zimbabwe" },
  { code: "264", country: "Namibia" },
  { code: "265", country: "Malawi" },
  { code: "266", country: "Lesotho" },
  { code: "267", country: "Botswana" },
  { code: "268", country: "Eswatini" },
  { code: "269", country: "Comoros" },
  { code: "290", country: "Saint Helena" },
  { code: "291", country: "Eritrea" },
  { code: "297", country: "Aruba" },
  { code: "298", country: "Faroe Islands" },
  { code: "299", country: "Greenland" },
  { code: "350", country: "Gibraltar" },
  { code: "351", country: "Portugal" },
  { code: "352", country: "Luxembourg" },
  { code: "353", country: "Ireland" },
  { code: "354", country: "Iceland" },
  { code: "355", country: "Albania" },
  { code: "356", country: "Malta" },
  { code: "357", country: "Cyprus" },
  { code: "358", country: "Finland" },
  { code: "359", country: "Bulgaria" },
  { code: "370", country: "Lithuania" },
  { code: "371", country: "Latvia" },
  { code: "372", country: "Estonia" },
  { code: "373", country: "Moldova" },
  { code: "374", country: "Armenia" },
  { code: "375", country: "Belarus" },
  { code: "376", country: "Andorra" },
  { code: "377", country: "Monaco" },
  { code: "378", country: "San Marino" },
  { code: "380", country: "Ukraine" },
  { code: "381", country: "Serbia" },
  { code: "382", country: "Montenegro" },
  { code: "383", country: "Kosovo" },
  { code: "385", country: "Croatia" },
  { code: "386", country: "Slovenia" },
  { code: "387", country: "Bosnia and Herzegovina" },
  { code: "389", country: "North Macedonia" },
  { code: "420", country: "Czechia" },
  { code: "421", country: "Slovakia" },
  { code: "423", country: "Liechtenstein" },
  { code: "500", country: "Falkland Islands" },
  { code: "501", country: "Belize" },
  { code: "502", country: "Guatemala" },
  { code: "503", country: "El Salvador" },
  { code: "504", country: "Honduras" },
  { code: "505", country: "Nicaragua" },
  { code: "506", country: "Costa Rica" },
  { code: "507", country: "Panama" },
  { code: "508", country: "Saint Pierre and Miquelon" },
  { code: "509", country: "Haiti" },
  { code: "590", country: "Guadeloupe" },
  { code: "591", country: "Bolivia" },
  { code: "592", country: "Guyana" },
  { code: "593", country: "Ecuador" },
  { code: "594", country: "French Guiana" },
  { code: "595", country: "Paraguay" },
  { code: "596", country: "Martinique" },
  { code: "597", country: "Suriname" },
  { code: "598", country: "Uruguay" },
  { code: "599", country: "Curacao" },
  { code: "670", country: "Timor-Leste" },
  { code: "672", country: "Norfolk Island" },
  { code: "673", country: "Brunei" },
  { code: "674", country: "Nauru" },
  { code: "675", country: "Papua New Guinea" },
  { code: "676", country: "Tonga" },
  { code: "677", country: "Solomon Islands" },
  { code: "678", country: "Vanuatu" },
  { code: "679", country: "Fiji" },
  { code: "680", country: "Palau" },
  { code: "681", country: "Wallis and Futuna" },
  { code: "682", country: "Cook Islands" },
  { code: "683", country: "Niue" },
  { code: "685", country: "Samoa" },
  { code: "686", country: "Kiribati" },
  { code: "687", country: "New Caledonia" },
  { code: "688", country: "Tuvalu" },
  { code: "689", country: "French Polynesia" },
  { code: "690", country: "Tokelau" },
  { code: "691", country: "Micronesia" },
  { code: "692", country: "Marshall Islands" },
  { code: "850", country: "North Korea" },
  { code: "852", country: "Hong Kong" },
  { code: "853", country: "Macau" },
  { code: "855", country: "Cambodia" },
  { code: "856", country: "Laos" },
  { code: "880", country: "Bangladesh" },
  { code: "886", country: "Taiwan" },
  { code: "960", country: "Maldives" },
  { code: "961", country: "Lebanon" },
  { code: "962", country: "Jordan" },
  { code: "963", country: "Syria" },
  { code: "964", country: "Iraq" },
  { code: "965", country: "Kuwait" },
  { code: "966", country: "Saudi Arabia" },
  { code: "967", country: "Yemen" },
  { code: "968", country: "Oman" },
  { code: "970", country: "Palestine" },
  { code: "971", country: "United Arab Emirates" },
  { code: "972", country: "Israel" },
  { code: "973", country: "Bahrain" },
  { code: "974", country: "Qatar" },
  { code: "975", country: "Bhutan" },
  { code: "976", country: "Mongolia" },
  { code: "977", country: "Nepal" },
  { code: "992", country: "Tajikistan" },
  { code: "993", country: "Turkmenistan" },
  { code: "994", country: "Azerbaijan" },
  { code: "995", country: "Georgia" },
  { code: "996", country: "Kyrgyzstan" },
  { code: "998", country: "Uzbekistan" },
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

/** Philippines operator by the 3-digit mobile prefix after +63. */
export function philippinesService(prefix3: string): string {
  const globe = new Set(["905", "906", "915", "916", "917", "926", "927", "935", "936", "937", "945", "955", "956", "965", "966", "967", "975", "976", "977", "978", "979", "995", "996", "997"]);
  const smart = new Set(["908", "909", "910", "912", "918", "919", "920", "921", "928", "929", "930", "931", "938", "939", "946", "947", "948", "949", "950", "951", "961", "962", "963", "964", "968", "969", "970", "981", "989", "998", "999"]);
  const dito = new Set(["895", "896", "897", "898", "899", "991", "992", "993", "994"]);
  const sun = new Set(["922", "923", "924", "925", "932", "933", "934", "940", "941", "942", "943"]);
  if (globe.has(prefix3)) return "Globe";
  if (smart.has(prefix3)) return "Smart";
  if (dito.has(prefix3)) return "DITO";
  if (sun.has(prefix3)) return "Sun Cellular";
  return "Unknown";
}

/** Uzbekistan operator by the 2-digit mobile prefix after +998. */
export function uzbekistanService(prefix2: string): string {
  if (prefix2 === "90" || prefix2 === "91") return "Beeline";
  if (prefix2 === "93" || prefix2 === "94") return "Ucell";
  if (prefix2 === "97" || prefix2 === "98" || prefix2 === "99" || prefix2 === "88") return "Mobiuz";
  if (prefix2 === "95") return "UzMobile";
  return "Unknown";
}

/** Kyrgyzstan operator by the 3-digit mobile prefix after +996. */
export function kyrgyzstanService(prefix3: string): string {
  const n = Number(prefix3);
  if (Number.isNaN(n)) return "Unknown";
  if (n >= 700 && n <= 709) return "O!";
  if (n >= 550 && n <= 559) return "MegaCom";
  if (n >= 770 && n <= 779) return "Beeline";
  return "Unknown";
}

/**
 * Service names the supervisor's sheet itself may spell out next to a
 * number ("ufone 92335518204"). A hint in the sheet beats the prefix,
 * because the sheet knows the network the number is on now.
 */
const SERVICE_HINTS: Array<{ match: RegExp; name: string }> = [
  { match: /\bufone\b/i, name: "Ufone" },
  { match: /\bjazz\b/i, name: "Jazz" },
  { match: /\bzong\b/i, name: "Zong" },
  { match: /\btelenor\b/i, name: "Telenor" },
  { match: /\bonic\b/i, name: "Onic" },
  { match: /\bsco\b/i, name: "SCO" },
  { match: /\bgrameenphone\b|\bgp\b/i, name: "Grameenphone" },
  { match: /\bbanglalink\b/i, name: "Banglalink" },
  { match: /\bteletalk\b/i, name: "Teletalk" },
  { match: /\brobi\b/i, name: "Robi" },
  { match: /\bglobe\b/i, name: "Globe" },
  { match: /\bsmart\b/i, name: "Smart" },
  { match: /\bdito\b/i, name: "DITO" },
  { match: /\bsun\b/i, name: "Sun Cellular" },
  { match: /\bbeeline\b/i, name: "Beeline" },
  { match: /\bucell\b/i, name: "Ucell" },
  { match: /\bmobiuz\b/i, name: "Mobiuz" },
  { match: /\buzmobile\b/i, name: "UzMobile" },
  { match: /\bmegacom\b/i, name: "MegaCom" },
  { match: /\btigo\b/i, name: "Tigo" },
  { match: /\bclaro\b/i, name: "Claro" },
  { match: /\bmtn\b/i, name: "MTN" },
  { match: /\bairtel\b/i, name: "Airtel" },
  { match: /\bvodafone\b/i, name: "Vodafone" },
  { match: /\borange\b/i, name: "Orange" },
  { match: /\bmovistar\b/i, name: "Movistar" },
  { match: /\btelcel\b/i, name: "Telcel" },
  { match: /\bt-?mobile\b/i, name: "T-Mobile" },
  { match: /\bverizon\b/i, name: "Verizon" },
  { match: /\bat\s*&\s*t\b/i, name: "AT&T" },
  { match: /\bvodacom\b/i, name: "Vodacom" },
  { match: /\bsafaricom\b/i, name: "Safaricom" },
  { match: /\bdigicel\b/i, name: "Digicel" },
  { match: /\bturkcell\b/i, name: "Turkcell" },
  { match: /\bjio\b/i, name: "Jio" },
  { match: /\betisalat\b/i, name: "Etisalat" },
  { match: /\bdu\b/i, name: "du" },
  { match: /\bstc\b/i, name: "STC" },
  { match: /\bmobily\b/i, name: "Mobily" },
  { match: /\bzain\b/i, name: "Zain" },
];

export function serviceHint(text: string | null | undefined): string | null {
  const hay = String(text ?? "");
  for (const h of SERVICE_HINTS) {
    if (h.match.test(hay)) return h.name;
  }
  return null;
}

function serviceFor(countryCode: string, national: string): string {
  if (countryCode === "92") return pakistanService(national.slice(0, 3));
  if (countryCode === "880") return bangladeshService(national.slice(0, 2));
  if (countryCode === "63") return philippinesService(national.slice(0, 3));
  if (countryCode === "998") return uzbekistanService(national.slice(0, 2));
  if (countryCode === "996") return kyrgyzstanService(national.slice(0, 3));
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
 * their with-NDC form, in first-seen order. A service name written in
 * the same line beats the prefix guess for every number on that line.
 */
export function extractNumbers(text: string | null | undefined): NumberInfo[] {
  const seen = new Set<string>();
  const out: NumberInfo[] = [];
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const hint = serviceHint(line);
    for (const m of line.match(/\+?\d[\d \t\-()]{5,}\d/g) ?? []) {
      const info = classifyNumber(m);
      if (!info || seen.has(info.withNdc)) continue;
      seen.add(info.withNdc);
      out.push(hint ? { ...info, service: hint } : info);
    }
  }
  return out;
}
