import { describe, expect, it } from "vitest";
import { classifyNumber, extractNumbers } from "../client/src/lib/phoneService";

describe("classifyNumber", () => {
  it("classifies Fahad's example: 92335518204 is Ufone (Pakistan)", () => {
    const info = classifyNumber("92335518204");
    expect(info).toEqual({
      withNdc: "92335518204",
      withoutNdc: "335518204",
      country: "Pakistan",
      countryCode: "92",
      service: "Ufone",
    });
  });

  it("handles +92 and 0092 forms the same way", () => {
    expect(classifyNumber("+92335518204")?.withNdc).toBe("92335518204");
    expect(classifyNumber("0092335518204")?.withNdc).toBe("92335518204");
  });

  it("handles national 03… form", () => {
    const info = classifyNumber("0335518204");
    expect(info?.withNdc).toBe("92335518204");
    expect(info?.withoutNdc).toBe("335518204");
    expect(info?.service).toBe("Ufone");
  });

  it("maps Pakistani prefixes to the right operator", () => {
    expect(classifyNumber("923001234567")?.service).toBe("Jazz");
    expect(classifyNumber("923111234567")?.service).toBe("Zong");
    expect(classifyNumber("923211234567")?.service).toBe("Jazz");
    expect(classifyNumber("923331234567")?.service).toBe("Ufone");
    expect(classifyNumber("923391234567")?.service).toBe("Onic");
    expect(classifyNumber("923451234567")?.service).toBe("Telenor");
    expect(classifyNumber("923551234567")?.service).toBe("SCO");
    expect(classifyNumber("923701234567")?.service).toBe("Zong");
  });

  it("classifies Bangladesh numbers", () => {
    const info = classifyNumber("8801712345678");
    expect(info?.country).toBe("Bangladesh");
    expect(info?.service).toBe("Grameenphone");
    expect(info?.withoutNdc).toBe("1712345678");
    expect(classifyNumber("8801912345678")?.service).toBe("Banglalink");
    expect(classifyNumber("8801512345678")?.service).toBe("Teletalk");
    expect(classifyNumber("8801812345678")?.service).toBe("Robi");
  });

  it("returns Unknown service for countries without a prefix table", () => {
    const info = classifyNumber("447911123456");
    expect(info?.country).toBe("United Kingdom");
    expect(info?.service).toBe("Unknown");
  });

  it("returns Unknown country for unlisted codes and null for junk", () => {
    expect(classifyNumber("9991234567")?.country).toBe("Unknown");
    expect(classifyNumber("abc")).toBeNull();
    expect(classifyNumber("123")).toBeNull();
    expect(classifyNumber("")).toBeNull();
  });

  it("identifies countries worldwide, not just Pakistan", () => {
    expect(classifyNumber("12025551234")?.country).toBe("USA/Canada");
    expect(classifyNumber("919876543210")?.country).toBe("India");
    expect(classifyNumber("971501234567")?.country).toBe("United Arab Emirates");
    expect(classifyNumber("966501234567")?.country).toBe("Saudi Arabia");
    expect(classifyNumber("2348012345678")?.country).toBe("Nigeria");
    expect(classifyNumber("254712345678")?.country).toBe("Kenya");
    expect(classifyNumber("79001234567")?.country).toBe("Russia/Kazakhstan");
    expect(classifyNumber("5511912345678")?.country).toBe("Brazil");
    expect(classifyNumber("905321234567")?.country).toBe("Turkey");
    expect(classifyNumber("628123456789")?.country).toBe("Indonesia");
  });

  it("classifies Philippines, Uzbekistan and Kyrgyzstan operators", () => {
    expect(classifyNumber("639171234567")?.service).toBe("Globe");
    expect(classifyNumber("639201234567")?.service).toBe("Smart");
    expect(classifyNumber("639221234567")?.service).toBe("Sun Cellular");
    expect(classifyNumber("639911234567")?.service).toBe("DITO");
    expect(classifyNumber("998901234567")?.service).toBe("Beeline");
    expect(classifyNumber("998931234567")?.service).toBe("Ucell");
    expect(classifyNumber("998971234567")?.service).toBe("Mobiuz");
    expect(classifyNumber("996700123456")?.service).toBe("O!");
    expect(classifyNumber("996550123456")?.service).toBe("MegaCom");
    expect(classifyNumber("996770123456")?.service).toBe("Beeline");
  });
});

describe("extractNumbers", () => {
  it("pulls numbers out of 'service number' cells and dedupes", () => {
    const out = extractNumbers("ufone 92335518204\n+92 300 1234567\n92335518204");
    expect(out.map((n) => n.withNdc)).toEqual(["92335518204", "923001234567"]);
    expect(out[0].service).toBe("Ufone");
    expect(out[1].service).toBe("Jazz");
  });

  it("lets a service name written in the sheet beat the prefix guess", () => {
    // 345 is a Telenor prefix, but the sheet says Jazz — the sheet wins.
    const out = extractNumbers("jazz 923451234567");
    expect(out[0].service).toBe("Jazz");
    const uk = extractNumbers("vodafone 447911123456");
    expect(uk[0].country).toBe("United Kingdom");
    expect(uk[0].service).toBe("Vodafone");
  });
});
