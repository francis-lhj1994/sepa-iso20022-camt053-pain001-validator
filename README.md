# ISO 20022 SEPA XML (`pain.001`, `pain.008`, `CBI`), `CAMT.053`, `MT940`, `Norma 43` & `CFONB 120` Parser + IBAN / Creditor-ID Validator

[![Live Offline Previewer](https://img.shields.io/badge/Offline_Web_Previewer-launchfastinco.com%2Fseparadar-059669)](https://launchfastinco.com/separadar/)
[![Interactive Docs](https://img.shields.io/badge/GitHub_Pages-Interactive_Validator-f59e0b)](https://francis-lhj1994.github.io/sepa-iso20022-camt053-pain001-validator/)
[![License: MIT](https://img.shields.io/badge/License-MIT-slate.svg)](./LICENSE)

Zero-dependency JavaScript parser, mathematical balance reconciler, and 2027 EPC Rulebook validator for European corporate banking & accounting files:

1. **ISO 20022 `pain.001` (`.02`–`.11`) & Italian `CBI` (`CBIBdyPaymentRequest` / `CBIPaymentRequest`)** — Credit Transfers / Sammelüberweisungen / Distinte Bonifici / Remesas Cuaderno 34.
2. **ISO 20022 `pain.008` (`.02`–`.10`)** — SEPA Direct Debits (`CORE` & `B2B`) / Lastschriften / SDD / Norma 19 with EPC `AT-02` Creditor Scheme ID Modulo-97 check.
3. **ISO 20022 `camt.053`, `camt.052`, `camt.054`** — Electronic Bank Statements (flattens nested `<NtryDtls><TxDtls>` batch entries and verifies `Opening + Credits − Debits === Closing` to `0.00`).
4. **SWIFT `MT940` (`.sta`)** — Parses `:60F:`, `:61:`, structured `:86:` German/Dutch SEPA subfields (`?20..33`, `EREF+`, `MREF+`, `SVWZ+`), and `:62F:`.
5. **Spanish `AEB Norma 43` (`.n43`) & French `CFONB 120` (`.cfonb`)** — Fixed-width national bank statements with signed overpunch centimes and balance reconciliation.
6. **UTF-8 BOM Excel CSV & DATEV Buchungsstapel CSV Exporters**.

---

## Quick Usage (Node.js & Browser)

```js
const {
  validateIban,
  validateCreditorSchemeId,
  validateRfReference,
  parseBankDocument,
  exportTransactionsCsv,
  exportDatevCsv,
  SAMPLE_FILES
} = require("./index");

console.log(validateIban("DE89 3704 0044 0532 0130 00"));
// { valid: true, code: 'OK', country: 'DE', isSepaZone: true, ... }

console.log(validateCreditorSchemeId("DE98ZZZ09999999999"));
// { valid: true, code: 'OK', country: 'DE', businessCode: 'ZZZ', ... }

const camt = parseBankDocument(SAMPLE_FILES.camt053_de.content, "statement.xml");
console.log(camt.openingBalance, camt.closingBalance, camt.balanceReconciled);
// 42500 51320.5 true
```

---

## Localized Offline Browser Tools & Technical Guides (0 Bytes Server Upload)

- 🇩🇪 **[SEPA XML, CAMT.053 & MT940 Viewer nach Excel, DATEV & PDF](https://launchfastinco.com/separadar/)**
- 🇩🇪 **[CAMT.053 XML Kontoauszug öffnen & in Excel / DATEV konvertieren](https://launchfastinco.com/separadar/camt-053-xml-in-excel-konvertieren)**
- 🇩🇪 **[SEPA pain.001 & pain.008 XML vor Bank-Upload prüfen (Regeln 2027)](https://launchfastinco.com/separadar/sepa-pain-001-pain-008-xml-pruefen)**
- 🇮🇹 **[Visualizzatore SEPA XML, Distinta Bonifici CBI e CAMT.053 in Excel/PDF](https://launchfastinco.com/separadar/visualizzatore-sepa-xml-distinta-bonifici-cbi)**
- 🇪🇸 **[Visor SEPA XML, Cuaderno 34, Norma 19 y Extracto Norma 43 a Excel](https://launchfastinco.com/separadar/visor-sepa-xml-cuaderno-34-norma-19-norma-43)**
- 🇫🇷 **[Lecteur Fichier SEPA XML, CAMT.053 & Relevé CFONB 120 vers Excel](https://launchfastinco.com/separadar/lecteur-fichier-sepa-xml-camt-053-cfonb)**

## License

MIT License — Maintained by LaunchFast Technologies.
