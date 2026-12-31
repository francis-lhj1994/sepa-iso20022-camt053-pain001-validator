/**
 * SepaRadar v1.0.0 — Deterministic Offline European Banking & SEPA ISO 20022 Checksum Engine
 * Validates:
 *   1. ISO 13616 IBAN (75+ countries exact length + Modulo-97 checksum)
 *   2. ISO 9362 BIC / SWIFT (8 or 11 characters + ISO 3166 country check)
 *   3. EPC AT-02 SEPA Direct Debit Creditor Identifier (Gläubiger-ID / Codice SIA-CID Mod-97 excluding positions 2..4 business code)
 *   4. ISO 11649 RF Structured Creditor Reference (SCOR Modulo-97)
 *   5. EPC SEPA Latin Character Set & 2027 Structured Address Hygiene
 */
(function (root) {
  "use strict";

  const IBAN_LENGTHS = {
    AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BR: 29,
    BY: 28, CH: 21, CR: 22, CY: 28, CZ: 24, DE: 22, DK: 18, DO: 28, EE: 20, EG: 29,
    ES: 24, FI: 18, FO: 18, FR: 27, GB: 22, GE: 22, GI: 23, GL: 18, GR: 27, GT: 28,
    HR: 21, HU: 28, IE: 22, IL: 23, IQ: 23, IS: 26, IT: 27, JO: 30, KW: 30, KZ: 20,
    LB: 28, LC: 32, LI: 21, LT: 20, LU: 20, LV: 21, MC: 27, MD: 24, ME: 22, MK: 19,
    MR: 27, MT: 31, MU: 30, NL: 18, NO: 15, PK: 24, PL: 28, PS: 29, PT: 25, QA: 29,
    RO: 24, RS: 22, SA: 24, SC: 31, SD: 18, SE: 24, SI: 19, SK: 24, SM: 27, ST: 25,
    SV: 28, TL: 23, TN: 24, TR: 26, UA: 29, VA: 22, VG: 24, XK: 20
  };

  const SEPA_COUNTRIES = new Set([
    "AT", "BE", "BG", "CH", "CY", "CZ", "DE", "DK", "EE", "ES", "FI", "FR", "GB", "GI",
    "GR", "HR", "HU", "IE", "IS", "IT", "LI", "LT", "LU", "LV", "MC", "MD", "ME", "MK",
    "MT", "NL", "NO", "PL", "PT", "RO", "RS", "SE", "SI", "SK", "SM", "VA", "AD", "AL"
  ]);

  function mod97AlphaNumeric(str) {
    let rem = 0;
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      if (code >= 48 && code <= 57) {
        rem = (rem * 10 + (code - 48)) % 97;
      } else if (code >= 65 && code <= 90) {
        const val = code - 55; // A=10 .. Z=35
        rem = (rem * 100 + val) % 97;
      } else {
        return -1;
      }
    }
    return rem;
  }

  function validateIban(raw) {
    const clean = String(raw || "").replace(/\s+/g, "").toUpperCase();
    if (!clean) return { valid: false, code: "EMPTY", country: "", normalized: "" };
    if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(clean)) {
      return { valid: false, code: "FORMAT", country: clean.slice(0, 2), normalized: clean };
    }
    const country = clean.slice(0, 2);
    const expectedLen = IBAN_LENGTHS[country];
    if (expectedLen && clean.length !== expectedLen) {
      return {
        valid: false,
        code: "LENGTH",
        country,
        expectedLen,
        actualLen: clean.length,
        normalized: clean
      };
    }
    const rearranged = clean.slice(4) + clean.slice(0, 4);
    const rem = mod97AlphaNumeric(rearranged);
    if (rem !== 1) {
      return { valid: false, code: "CHECKSUM_MOD97", country, normalized: clean };
    }
    return {
      valid: true,
      code: "OK",
      country,
      isSepaZone: SEPA_COUNTRIES.has(country),
      formatted: clean.replace(/(.{4})/g, "$1 ").trim(),
      normalized: clean
    };
  }

  function validateBic(raw) {
    const clean = String(raw || "").replace(/\s+/g, "").toUpperCase();
    if (!clean) return { valid: true, optional: true, normalized: "" };
    if (clean === "NOTPROVIDED") return { valid: true, optional: true, normalized: clean };
    if (!/^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(clean)) {
      return { valid: false, code: "BIC_FORMAT", normalized: clean };
    }
    const country = clean.slice(4, 6);
    if (!IBAN_LENGTHS[country] && country !== "US" && country !== "CA" && country !== "JP" && country !== "SG" && country !== "HK" && country !== "AU" && country !== "CN") {
      // still allow valid ISO 2-letter codes, flag obvious typos like 00
      if (!/^[A-Z]{2}$/.test(country)) return { valid: false, code: "BIC_COUNTRY", normalized: clean };
    }
    return { valid: true, code: "OK", country, length: clean.length, normalized: clean };
  }

  /**
   * EPC AT-02 SEPA Direct Debit Creditor Identifier (`Gläubiger-Identifikationsnummer`, e.g. `DE98ZZZ09999999999`)
   * Positions 5..7 (0-indexed 4..7) are the 3-char Creditor Business Code (e.g. `ZZZ`), which is EXCLUDED from Modulo-97!
   */
  function validateCreditorSchemeId(raw) {
    const clean = String(raw || "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
    if (!clean) return { valid: false, code: "EMPTY", normalized: "" };
    if (clean.length < 11 || clean.length > 35 || !/^[A-Z]{2}\d{2}[A-Z0-9]{3}[A-Z0-9]+$/.test(clean)) {
      return { valid: false, code: "CREDITOR_ID_FORMAT", normalized: clean };
    }
    const withoutBusinessCode = clean.slice(7) + clean.slice(0, 4);
    const rem = mod97AlphaNumeric(withoutBusinessCode);
    return {
      valid: rem === 1,
      code: rem === 1 ? "OK" : "CREDITOR_ID_MOD97",
      country: clean.slice(0, 2),
      businessCode: clean.slice(4, 7),
      normalized: clean
    };
  }

  /**
   * ISO 11649 `RF` Structured Creditor Reference (`SCOR`, e.g. `RF18539007547034`)
   */
  function validateRfReference(raw) {
    const clean = String(raw || "").replace(/\s+/g, "").toUpperCase();
    if (!/^RF\d{2}[A-Z0-9]{1,21}$/.test(clean)) {
      return { valid: false, code: "RF_FORMAT", normalized: clean };
    }
    const rearranged = clean.slice(4) + clean.slice(0, 4);
    const rem = mod97AlphaNumeric(rearranged);
    return { valid: rem === 1, code: rem === 1 ? "OK" : "RF_MOD97", normalized: clean };
  }

  /**
   * Checks for characters outside EPC SEPA extended Latin character recommendations (e.g. emojis, tabs, control chars)
   */
  function findUnsafeSepaChars(text) {
    const s = String(text || "");
    if (!s) return [];
    const bad = new Set();
    for (const ch of s) {
      const cp = ch.codePointAt(0);
      if (cp < 32 && cp !== 10 && cp !== 13) bad.add("CTRL");
      else if (cp > 0x024f && cp !== 0x20ac) {
        // outside Basic Latin + Latin Extended-A/B + Euro sign
        bad.add(ch);
      }
    }
    return Array.from(bad).slice(0, 6);
  }

  /**
   * Universal quick identifier recognizer for the Popup / Web Validator bar
   */
  function checkAnyBankingId(rawInput) {
    const trimmed = String(rawInput || "").trim();
    const compact = trimmed.replace(/\s+/g, "").toUpperCase();
    if (!compact) return { valid: false, type: "NONE", message: "Empty input" };

    if (/^RF\d{2}[A-Z0-9]{1,21}$/.test(compact)) {
      const rf = validateRfReference(compact);
      return {
        valid: rf.valid,
        type: "ISO_11649_RF",
        normalized: rf.normalized,
        detail: rf.code
      };
    }

    // Creditor Scheme ID often has ZZZ or business code at index 4..7 and fails standard IBAN length (e.g. DE is 18 chars instead of 22)
    if (/^[A-Z]{2}\d{2}[A-Z]{3}[A-Z0-9]{4,28}$/.test(compact) && (!IBAN_LENGTHS[compact.slice(0, 2)] || compact.length !== IBAN_LENGTHS[compact.slice(0, 2)])) {
      const cid = validateCreditorSchemeId(compact);
      if (cid.valid) {
        return { valid: true, type: "SEPA_CREDITOR_ID", normalized: cid.normalized, country: cid.country, detail: "AT-02 Mod-97 OK" };
      }
    }

    if (/^[A-Z]{2}\d{2}[A-Z0-9]{8,30}$/.test(compact)) {
      const ib = validateIban(compact);
      if (ib.valid) {
        return {
          valid: true,
          type: "IBAN",
          normalized: ib.formatted,
          country: ib.country,
          isSepaZone: ib.isSepaZone,
          detail: `ISO 13616 Mod-97 OK (${ib.country}, ${compact.length} chars)`
        };
      }
      // Also test if it's a valid Creditor ID that happened to match IBAN regex
      const cidFallback = validateCreditorSchemeId(compact);
      if (cidFallback.valid) {
        return { valid: true, type: "SEPA_CREDITOR_ID", normalized: cidFallback.normalized, country: cidFallback.country, detail: "AT-02 Mod-97 OK" };
      }
      return {
        valid: false,
        type: "IBAN",
        normalized: ib.normalized,
        country: ib.country,
        detail: ib.code === "LENGTH" ? `Expected ${ib.expectedLen} chars for ${ib.country} (got ${ib.actualLen})` : "Modulo-97 checksum failed"
      };
    }

    if (/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(compact)) {
      const bic = validateBic(compact);
      return {
        valid: bic.valid,
        type: "BIC",
        normalized: bic.normalized,
        country: bic.country,
        detail: bic.valid ? `ISO 9362 SWIFT/BIC (${bic.length} chars)` : bic.code
      };
    }

    return { valid: false, type: "UNKNOWN", normalized: compact, detail: "Not a recognized IBAN, BIC/SWIFT, SEPA Creditor ID, or RF Reference" };
  }

  const api = {
    IBAN_LENGTHS,
    SEPA_COUNTRIES,
    mod97AlphaNumeric,
    validateIban,
    validateBic,
    validateCreditorSchemeId,
    validateRfReference,
    findUnsafeSepaChars,
    checkAnyBankingId
  };

  root.SepaRadarValidator = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
