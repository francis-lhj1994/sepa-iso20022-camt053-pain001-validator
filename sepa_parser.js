/**
 * SepaRadar v1.0.0 — Universal 100% Offline European SEPA ISO 20022 & Bank Statement Parser + 2027 Compliance Engine
 *
 * Supported Formats (Zero Dependencies, Runs Identically in Chrome MV3, Cloudflare Workers & Node.js 20+):
 *   1. ISO 20022 `pain.001` (.02 .. .11) + Italian `CBI` (`CBIPaymentRequest` / `CBIBdyPaymentRequest`) — Credit Transfers / Cuaderno 34
 *   2. ISO 20022 `pain.008` (.02 .. .10) + Italian `CBISDDReqLogMsg` — SEPA Direct Debits (`CORE` / `B2B`) / Norma 19
 *   3. ISO 20022 `camt.053`, `camt.052`, `camt.054` (.02 .. .10) — Electronic Bank Statements & Debit/Credit Notifications
 *   4. SWIFT `MT940` / `MT942` (`.sta`, `.mt940`, `.940`) — Structured `:86:` German/Dutch/Polish SEPA Subfields
 *   5. Spanish `AEB Norma 43` / `Cuaderno 43` (`.n43`, `.c43`) — Records `11`, `22`, `23`, `33`
 *   6. French `CFONB 120` (`.cfonb`) — Records `01` (Ancien Solde), `04` (Mouvement), `05` (Complément), `07` (Nouveau Solde)
 */
(function (root) {
  "use strict";

  const validator =
    (root && root.SepaRadarValidator) ||
    (typeof require === "function" ? require("./iban_validator.js") : null);

  // --- Lightweight Pure-JS Namespace-Agnostic XML AST Parser ---
  function decodeXmlEntities(str) {
    if (!str || !str.includes("&")) return str || "";
    return str
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
      .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
      .replace(/&amp;/g, "&");
  }

  function parseXmlTree(xmlRaw) {
    const src = String(xmlRaw || "")
      .replace(/^\uFEFF/, "")
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<\?[\s\S]*?\?>/g, "");

    const rootNode = { name: "#root", attrs: {}, children: [], textParts: [] };
    const stack = [rootNode];
    const tagRe = /<!\[CDATA\[([\s\S]*?)\]\]>|<\/([A-Za-z0-9_.:-]+)\s*>|<([A-Za-z0-9_.:-]+)((?:\s+[A-Za-z0-9_.:-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;

    let lastIdx = 0;
    let m;
    while ((m = tagRe.exec(src)) !== null) {
      if (m.index > lastIdx) {
        const txt = src.slice(lastIdx, m.index);
        if (txt.trim()) stack[stack.length - 1].textParts.push(decodeXmlEntities(txt));
      }
      lastIdx = tagRe.lastIndex;

      if (m[1] !== undefined) {
        // CDATA
        stack[stack.length - 1].textParts.push(m[1]);
      } else if (m[2] !== undefined) {
        // Closing tag
        const closeLocal = m[2].split(":").pop();
        while (stack.length > 1) {
          const popped = stack.pop();
          if (popped.name === closeLocal) break;
        }
      } else if (m[3] !== undefined) {
        // Opening or self-closing tag
        const localName = m[3].split(":").pop();
        const attrRaw = m[4] || "";
        const selfClose = m[5] === "/";
        const attrs = {};
        if (attrRaw) {
          const attrRe = /([A-Za-z0-9_.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
          let am;
          while ((am = attrRe.exec(attrRaw)) !== null) {
            const aKey = am[1].split(":").pop();
            attrs[aKey] = decodeXmlEntities(am[2] !== undefined ? am[2] : am[3]);
          }
        }
        const node = { name: localName, fullName: m[3], attrs, children: [], textParts: [] };
        stack[stack.length - 1].children.push(node);
        if (!selfClose) stack.push(node);
      }
    }
    return rootNode;
  }

  function child(node, localName) {
    if (!node || !node.children) return null;
    for (let i = 0; i < node.children.length; i++) {
      if (node.children[i].name === localName) return node.children[i];
    }
    return null;
  }

  function children(node, localName) {
    const out = [];
    if (!node || !node.children) return out;
    for (let i = 0; i < node.children.length; i++) {
      if (node.children[i].name === localName) out.push(node.children[i]);
    }
    return out;
  }

  function findFirst(node, localName) {
    if (!node) return null;
    if (node.name === localName) return node;
    for (let i = 0; i < (node.children || []).length; i++) {
      const hit = findFirst(node.children[i], localName);
      if (hit) return hit;
    }
    return null;
  }

  function findAll(node, localName, out) {
    const acc = out || [];
    if (!node) return acc;
    if (node.name === localName) acc.push(node);
    for (let i = 0; i < (node.children || []).length; i++) {
      findAll(node.children[i], localName, acc);
    }
    return acc;
  }

  function nodeText(node) {
    if (!node) return "";
    if (node.textParts && node.textParts.length) return node.textParts.join("").trim();
    let s = "";
    for (let i = 0; i < (node.children || []).length; i++) {
      s += " " + nodeText(node.children[i]);
    }
    return s.trim();
  }

  function pathNode(node, segments) {
    let cur = node;
    for (let i = 0; i < segments.length; i++) {
      if (!cur) return null;
      cur = child(cur, segments[i]);
    }
    return cur;
  }

  function pathText(node, segments) {
    return nodeText(pathNode(node, segments));
  }

  function roundCents(num) {
    return Math.round((Number(num) || 0) * 100) / 100;
  }

  function parseAmount(str) {
    if (str === null || str === undefined || str === "") return 0;
    const cleaned = String(str).trim().replace(/\s+/g, "").replace(",", ".");
    const v = Number(cleaned);
    return Number.isFinite(v) ? roundCents(v) : 0;
  }

  function extractPartyAddress(partyNode) {
    const adr = child(partyNode, "PstlAdr");
    if (!adr) return { mode: "none", town: "", country: "", lines: [] };
    const strt = pathText(adr, ["StrtNm"]);
    const bldg = pathText(adr, ["BldgNb"]);
    const pst = pathText(adr, ["PstCd"]);
    const town = pathText(adr, ["TwnNm"]);
    const ctry = pathText(adr, ["Ctry"]);
    const adrLines = children(adr, "AdrLine").map(nodeText).filter(Boolean);
    const hasStructuredCore = Boolean(town && ctry);
    let mode = "none";
    if (hasStructuredCore && adrLines.length === 0) mode = "structured";
    else if (hasStructuredCore && adrLines.length > 0) mode = "hybrid";
    else if (adrLines.length > 0) mode = "unstructured_legacy";
    else if (ctry) mode = "country_only";
    return { mode, street: strt, building: bldg, postalCode: pst, town, country: ctry, lines: adrLines };
  }

  function extractBicFromAgent(agtNode) {
    if (!agtNode) return "";
    const fin = child(agtNode, "FinInstnId");
    if (!fin) return "";
    return pathText(fin, ["BICFI"]) || pathText(fin, ["BIC"]) || pathText(fin, ["Othr", "Id"]);
  }

  function extractAccountId(acctNode) {
    if (!acctNode) return "";
    const idNode = child(acctNode, "Id");
    if (!idNode) return "";
    return pathText(idNode, ["IBAN"]) || pathText(idNode, ["Othr", "Id"]);
  }

  function extractRemittance(rmtNode) {
    if (!rmtNode) return { text: "", rfRef: "" };
    const ustrd = children(rmtNode, "Ustrd").map(nodeText).filter(Boolean).join(" / ");
    const rfRef = pathText(rmtNode, ["Strd", "CdtrRefInf", "Ref"]);
    const addtl = children(pathNode(rmtNode, ["Strd"]), "AddtlRmtInf").map(nodeText).filter(Boolean).join(" ");
    const combined = [ustrd, rfRef ? "RF:" + rfRef : "", addtl].filter(Boolean).join(" | ");
    return { text: combined, rfRef };
  }

  // =========================================================================
  // 1. ISO 20022 `pain.001` & Italian `CBI` SEPA Credit Transfer Parser
  // =========================================================================
  function parsePain001(tree, rawXml, fileName, isCbiWrapper) {
    const rootInit =
      findFirst(tree, "CstmrCdtTrfInitn") ||
      findFirst(tree, "CBIPaymentRequest") ||
      findFirst(tree, "CBIBdyPaymentRequest");

    const nsMatch = String(rawXml || "").match(/pain\.001\.001\.(\d{2})/i);
    const schemaVersion = isCbiWrapper
      ? "CBI-SEPA-pain.001"
      : nsMatch
      ? "pain.001.001." + nsMatch[1]
      : "pain.001";

    const grpHdr = findFirst(rootInit, "GrpHdr");
    const msgId = pathText(grpHdr, ["MsgId"]) || fileName;
    const createdAt = pathText(grpHdr, ["CreDtTm"]);
    const declaredTxCount = parseInt(pathText(grpHdr, ["NbOfTxs"]) || "0", 10) || 0;
    const hasHeaderCtrlSum = Boolean(pathText(grpHdr, ["CtrlSum"]));
    const declaredCtrlSum = parseAmount(pathText(grpHdr, ["CtrlSum"]));
    const initiatingParty =
      pathText(grpHdr, ["InitgPty", "Nm"]) ||
      pathText(grpHdr, ["InitgPty", "Id", "OrgId", "Othr", "Id"]) ||
      "—";

    const pmtInfNodes = findAll(rootInit, "PmtInf");
    const transactions = [];
    const batches = [];
    const warnings = [];
    const errors = [];

    let computedTotal = 0;
    let mainDebtorName = "";
    let mainDebtorIban = "";
    let mainDebtorBic = "";
    let mainCurrency = "EUR";
    const duplicateKeySeen = new Set();

    pmtInfNodes.forEach((pmt, bIdx) => {
      const pmtInfId = pathText(pmt, ["PmtInfId"]) || "BATCH-" + (bIdx + 1);
      const execDate = pathText(pmt, ["ReqdExctnDt", "Dt"]) || pathText(pmt, ["ReqdExctnDt"]) || "";
      const debtorName = pathText(pmt, ["Dbtr", "Nm"]) || initiatingParty;
      const debtorIban = extractAccountId(child(pmt, "DbtrAcct"));
      const debtorBic = extractBicFromAgent(child(pmt, "DbtrAgt"));
      const svcLvl =
        pathText(pmt, ["PmtTpInf", "SvcLvl", "Cd"]) ||
        pathText(pmt, ["PmtTpInf", "LclInstrm", "Cd"]) ||
        "SEPA";
      const batchNbOfTxsRaw = pathText(pmt, ["NbOfTxs"]);
      const batchCtrlSumRaw = pathText(pmt, ["CtrlSum"]);

      if (!mainDebtorName && debtorName) mainDebtorName = debtorName;
      if (!mainDebtorIban && debtorIban) mainDebtorIban = debtorIban;
      if (!mainDebtorBic && debtorBic) mainDebtorBic = debtorBic;

      if (validator && debtorIban) {
        const dIb = validator.validateIban(debtorIban);
        if (!dIb.valid) {
          errors.push({
            code: "DEBTOR_IBAN_INVALID",
            message: `Batch ${pmtInfId}: Invalid Debtor IBAN ${debtorIban} (${dIb.code})`
          });
        }
      }

      const txNodes = children(pmt, "CdtTrfTxInf");
      let batchSum = 0;

      txNodes.forEach((tx) => {
        const idx = transactions.length + 1;
        const endToEndId = pathText(tx, ["PmtId", "EndToEndId"]) || pathText(tx, ["PmtId", "InstrId"]) || "TX-" + idx;
        const instdNode = pathNode(tx, ["Amt", "InstdAmt"]) || pathNode(tx, ["Amt", "EqvtAmt", "Amt"]);
        const amount = parseAmount(nodeText(instdNode));
        const currency = (instdNode && instdNode.attrs && instdNode.attrs.Ccy) || "EUR";
        if (idx === 1 && currency) mainCurrency = currency;

        const cdtrNode = child(tx, "Cdtr");
        const creditorName = pathText(tx, ["Cdtr", "Nm"]) || "—";
        const creditorIban = extractAccountId(child(tx, "CdtrAcct"));
        const creditorBic = extractBicFromAgent(child(tx, "CdtrAgt"));
        const addr = extractPartyAddress(cdtrNode);
        const rmt = extractRemittance(child(tx, "RmtInf"));
        const purpose = pathText(tx, ["Purp", "Cd"]) || "";

        batchSum = roundCents(batchSum + amount);
        computedTotal = roundCents(computedTotal + amount);

        const rowIssues = [];
        let ibanValid = true;
        if (validator) {
          const cIb = validator.validateIban(creditorIban);
          ibanValid = cIb.valid;
          if (!cIb.valid) {
            rowIssues.push(`IBAN ${cIb.code}`);
            errors.push({
              code: "CREDITOR_IBAN_INVALID",
              row: idx,
              message: `Row #${idx} (${endToEndId} — ${creditorName}): Invalid Creditor IBAN "${creditorIban}" (${cIb.code})`
            });
          }
          if (creditorBic) {
            const cBic = validator.validateBic(creditorBic);
            if (!cBic.valid) {
              rowIssues.push("BIC_FORMAT");
              errors.push({
                code: "CREDITOR_BIC_INVALID",
                row: idx,
                message: `Row #${idx} (${endToEndId}): Invalid SWIFT/BIC "${creditorBic}"`
              });
            }
          }
          if (rmt.rfRef) {
            const rf = validator.validateRfReference(rmt.rfRef);
            if (!rf.valid) {
              rowIssues.push("RF_REF_MOD97");
              warnings.push({
                code: "RF_REF_INVALID",
                row: idx,
                message: `Row #${idx} (${endToEndId}): Structured RF Creditor Reference "${rmt.rfRef}" failed ISO 11649 Mod-97`
              });
            }
          }
          const badChars = validator.findUnsafeSepaChars(creditorName + " " + rmt.text);
          if (badChars.length > 0) {
            rowIssues.push("UNSAFE_CHARS");
            warnings.push({
              code: "UNSAFE_SEPA_CHARS",
              row: idx,
              message: `Row #${idx} (${endToEndId}): Contains non-Latin SEPA characters (${badChars.join(" ")}) that some bank gateways reject`
            });
          }
        }

        // 2027 EPC Rulebook Structured Postal Address Check
        if (addr.mode === "unstructured_legacy") {
          rowIssues.push("LEGACY_ADRLINE_2027");
          warnings.push({
            code: "UNSTRUCTURED_ADDRESS_2027",
            row: idx,
            message: `Row #${idx} (${endToEndId}): Uses legacy unstructured <AdrLine> without <TwnNm> & <Ctry> (rejected under Nov 2026–2027 ISO 20022 structured address rules)`
          });
        }

        // Duplicate payment guard
        const dupKey = `${creditorIban}|${amount.toFixed(2)}|${rmt.text}`;
        if (creditorIban && amount > 0 && duplicateKeySeen.has(dupKey)) {
          rowIssues.push("DUPLICATE_TX");
          warnings.push({
            code: "POTENTIAL_DUPLICATE_PAYMENT",
            row: idx,
            message: `Row #${idx} (${endToEndId}): Duplicate IBAN + Amount (${amount.toFixed(2)} ${currency}) + Remittance detected in same file`
          });
        }
        duplicateKeySeen.add(dupKey);

        transactions.push({
          index: idx,
          batchId: pmtInfId,
          date: execDate,
          valueDate: execDate,
          direction: "OUT",
          dcIndicator: "DBIT",
          amount,
          signedAmount: -amount,
          currency,
          counterpartyName: creditorName,
          counterpartyIban: creditorIban,
          counterpartyBic: creditorBic,
          ownName: debtorName,
          ownIban: debtorIban,
          endToEndId,
          mandateId: "",
          sequenceType: svcLvl,
          purpose,
          addressMode: addr.mode,
          remittance: rmt.text,
          ibanValid,
          issues: rowIssues
        });
      });

      if (batchNbOfTxsRaw && parseInt(batchNbOfTxsRaw, 10) !== txNodes.length) {
        errors.push({
          code: "BATCH_TX_COUNT_MISMATCH",
          message: `Batch ${pmtInfId}: Declared NbOfTxs=${batchNbOfTxsRaw} does not match actual ${txNodes.length} transactions`
        });
      }
      if (batchCtrlSumRaw) {
        const bCtrl = parseAmount(batchCtrlSumRaw);
        if (Math.abs(bCtrl - batchSum) >= 0.005) {
          errors.push({
            code: "BATCH_CTRLSUM_MISMATCH",
            message: `Batch ${pmtInfId}: Declared CtrlSum=${bCtrl.toFixed(2)} does not match actual sum ${batchSum.toFixed(2)}`
          });
        }
      }

      batches.push({
        batchId: pmtInfId,
        executionDate: execDate,
        serviceLevel: svcLvl,
        partyName: debtorName,
        partyIban: debtorIban,
        partyBic: debtorBic,
        txCount: txNodes.length,
        totalAmount: batchSum
      });
    });

    if (declaredTxCount && declaredTxCount !== transactions.length) {
      errors.push({
        code: "HEADER_TX_COUNT_MISMATCH",
        message: `GrpHdr NbOfTxs (${declaredTxCount}) does not match actual transaction count (${transactions.length})`
      });
    }
    const ctrlSumDiff = hasHeaderCtrlSum ? roundCents(declaredCtrlSum - computedTotal) : 0;
    if (hasHeaderCtrlSum && Math.abs(ctrlSumDiff) >= 0.005) {
      errors.push({
        code: "HEADER_CTRLSUM_MISMATCH",
        message: `GrpHdr CtrlSum (${declaredCtrlSum.toFixed(2)}) differs from actual transaction sum (${computedTotal.toFixed(2)}) by ${ctrlSumDiff.toFixed(2)}`
      });
    }

    return {
      ok: true,
      kind: "PAYMENT_BATCH",
      formatCode: isCbiWrapper ? "CBI_PAIN_001" : "PAIN_001",
      formatLabel: isCbiWrapper ? "CBI / SEPA Bonifici XML (pain.001)" : `SEPA Credit Transfer (${schemaVersion})`,
      fileName,
      messageId: msgId,
      createdAt,
      currency: mainCurrency,
      accountName: mainDebtorName || initiatingParty,
      accountIban: mainDebtorIban,
      accountBic: mainDebtorBic,
      creditorSchemeId: "",
      txCount: transactions.length,
      declaredTxCount: declaredTxCount || transactions.length,
      totalAmount: computedTotal,
      declaredCtrlSum: hasHeaderCtrlSum ? declaredCtrlSum : computedTotal,
      ctrlSumMatches: !hasHeaderCtrlSum || Math.abs(ctrlSumDiff) < 0.005,
      txCountMatches: !declaredTxCount || declaredTxCount === transactions.length,
      openingBalance: null,
      closingBalance: null,
      totalCredits: 0,
      totalDebits: computedTotal,
      balanceReconciled: null,
      batches,
      transactions,
      errors,
      warnings
    };
  }

  // =========================================================================
  // 2. ISO 20022 `pain.008` SEPA Direct Debit (Lastschrift / SDD / Norma 19)
  // =========================================================================
  function parsePain008(tree, rawXml, fileName) {
    const rootInit = findFirst(tree, "CstmrDrctDbtInitn") || findFirst(tree, "CBISDDReqLogMsg");
    const nsMatch = String(rawXml || "").match(/pain\.008\.001\.(\d{2})/i);
    const schemaVersion = nsMatch ? "pain.008.001." + nsMatch[1] : "pain.008";

    const grpHdr = findFirst(rootInit, "GrpHdr");
    const msgId = pathText(grpHdr, ["MsgId"]) || fileName;
    const createdAt = pathText(grpHdr, ["CreDtTm"]);
    const declaredTxCount = parseInt(pathText(grpHdr, ["NbOfTxs"]) || "0", 10) || 0;
    const hasHeaderCtrlSum = Boolean(pathText(grpHdr, ["CtrlSum"]));
    const declaredCtrlSum = parseAmount(pathText(grpHdr, ["CtrlSum"]));
    const initiatingParty = pathText(grpHdr, ["InitgPty", "Nm"]) || "—";

    const pmtInfNodes = findAll(rootInit, "PmtInf");
    const transactions = [];
    const batches = [];
    const warnings = [];
    const errors = [];

    let computedTotal = 0;
    let mainCreditorName = "";
    let mainCreditorIban = "";
    let mainCreditorBic = "";
    let mainSchemeId = "";
    let mainCurrency = "EUR";

    pmtInfNodes.forEach((pmt, bIdx) => {
      const pmtInfId = pathText(pmt, ["PmtInfId"]) || "SDD-" + (bIdx + 1);
      const collDate = pathText(pmt, ["ReqdColltnDt"]) || "";
      const creditorName = pathText(pmt, ["Cdtr", "Nm"]) || initiatingParty;
      const creditorIban = extractAccountId(child(pmt, "CdtrAcct"));
      const creditorBic = extractBicFromAgent(child(pmt, "CdtrAgt"));
      const localInstrm = pathText(pmt, ["PmtTpInf", "LclInstrm", "Cd"]) || "CORE";
      const batchSeqTp = pathText(pmt, ["PmtTpInf", "SeqTp"]) || "RCUR";
      const schemeId =
        pathText(pmt, ["CdtrSchmeId", "Id", "PrvtId", "Othr", "Id"]) ||
        pathText(findFirst(pmt, "CdtrSchmeId"), ["Id", "PrvtId", "Othr", "Id"]) ||
        "";

      if (!mainCreditorName && creditorName) mainCreditorName = creditorName;
      if (!mainCreditorIban && creditorIban) mainCreditorIban = creditorIban;
      if (!mainCreditorBic && creditorBic) mainCreditorBic = creditorBic;
      if (!mainSchemeId && schemeId) mainSchemeId = schemeId;

      if (validator && creditorIban && !validator.validateIban(creditorIban).valid) {
        errors.push({
          code: "CREDITOR_IBAN_INVALID",
          message: `Batch ${pmtInfId}: Invalid Creditor IBAN "${creditorIban}"`
        });
      }
      if (validator && schemeId) {
        const sc = validator.validateCreditorSchemeId(schemeId);
        if (!sc.valid) {
          errors.push({
            code: "CREDITOR_SCHEME_ID_INVALID",
            message: `Batch ${pmtInfId}: Invalid SEPA Creditor Identifier (Gläubiger-ID / AT-02) "${schemeId}"`
          });
        }
      } else if (!schemeId) {
        warnings.push({
          code: "MISSING_CREDITOR_SCHEME_ID",
          message: `Batch ${pmtInfId}: Missing <CdtrSchmeId> SEPA Direct Debit Creditor Identifier`
        });
      }

      const txNodes = children(pmt, "DrctDbtTxInf");
      let batchSum = 0;

      txNodes.forEach((tx) => {
        const idx = transactions.length + 1;
        const endToEndId = pathText(tx, ["PmtId", "EndToEndId"]) || "SDD-TX-" + idx;
        const instdNode = child(tx, "InstdAmt");
        const amount = parseAmount(nodeText(instdNode));
        const currency = (instdNode && instdNode.attrs && instdNode.attrs.Ccy) || "EUR";
        if (idx === 1 && currency) mainCurrency = currency;

        const mndtId = pathText(tx, ["DrctDbtTx", "MndtRltdInf", "MndtId"]);
        const mndtDate = pathText(tx, ["DrctDbtTx", "MndtRltdInf", "DtOfSgntr"]);
        const txSeqTp = pathText(tx, ["PmtTpInf", "SeqTp"]) || batchSeqTp;
        const debtorName = pathText(tx, ["Dbtr", "Nm"]) || "—";
        const debtorIban = extractAccountId(child(tx, "DbtrAcct"));
        const debtorBic = extractBicFromAgent(child(tx, "DbtrAgt"));
        const addr = extractPartyAddress(child(tx, "Dbtr"));
        const rmt = extractRemittance(child(tx, "RmtInf"));

        batchSum = roundCents(batchSum + amount);
        computedTotal = roundCents(computedTotal + amount);

        const rowIssues = [];
        let ibanValid = true;
        if (validator) {
          const dIb = validator.validateIban(debtorIban);
          ibanValid = dIb.valid;
          if (!dIb.valid) {
            rowIssues.push(`IBAN ${dIb.code}`);
            errors.push({
              code: "DEBTOR_IBAN_INVALID",
              row: idx,
              message: `Row #${idx} (${endToEndId} — ${debtorName}): Invalid Debtor IBAN "${debtorIban}" (${dIb.code})`
            });
          }
        }
        if (!mndtId || !mndtDate) {
          rowIssues.push("MANDATE_MISSING");
          errors.push({
            code: "MANDATE_INCOMPLETE",
            row: idx,
            message: `Row #${idx} (${endToEndId}): Missing SEPA Direct Debit Mandate ID or Signature Date`
          });
        }
        if (addr.mode === "unstructured_legacy") {
          rowIssues.push("LEGACY_ADRLINE_2027");
          warnings.push({
            code: "UNSTRUCTURED_ADDRESS_2027",
            row: idx,
            message: `Row #${idx} (${endToEndId}): Legacy unstructured <AdrLine> address detected`
          });
        }

        transactions.push({
          index: idx,
          batchId: pmtInfId,
          date: collDate,
          valueDate: collDate,
          direction: "IN",
          dcIndicator: "CRDT",
          amount,
          signedAmount: amount,
          currency,
          counterpartyName: debtorName,
          counterpartyIban: debtorIban,
          counterpartyBic: debtorBic,
          ownName: creditorName,
          ownIban: creditorIban,
          endToEndId,
          mandateId: mndtId ? `${mndtId} (${mndtDate || "—"})` : "",
          sequenceType: `${localInstrm} • ${txSeqTp}`,
          purpose: "",
          addressMode: addr.mode,
          remittance: rmt.text,
          ibanValid,
          issues: rowIssues
        });
      });

      batches.push({
        batchId: pmtInfId,
        executionDate: collDate,
        serviceLevel: `${localInstrm} (${batchSeqTp})`,
        partyName: creditorName,
        partyIban: creditorIban,
        partyBic: creditorBic,
        txCount: txNodes.length,
        totalAmount: batchSum
      });
    });

    if (declaredTxCount && declaredTxCount !== transactions.length) {
      errors.push({
        code: "HEADER_TX_COUNT_MISMATCH",
        message: `GrpHdr NbOfTxs (${declaredTxCount}) != actual (${transactions.length})`
      });
    }
    const ctrlSumDiff = hasHeaderCtrlSum ? roundCents(declaredCtrlSum - computedTotal) : 0;
    if (hasHeaderCtrlSum && Math.abs(ctrlSumDiff) >= 0.005) {
      errors.push({
        code: "HEADER_CTRLSUM_MISMATCH",
        message: `GrpHdr CtrlSum (${declaredCtrlSum.toFixed(2)}) != actual (${computedTotal.toFixed(2)})`
      });
    }

    return {
      ok: true,
      kind: "DIRECT_DEBIT_BATCH",
      formatCode: "PAIN_008",
      formatLabel: `SEPA Direct Debit (${schemaVersion})`,
      fileName,
      messageId: msgId,
      createdAt,
      currency: mainCurrency,
      accountName: mainCreditorName || initiatingParty,
      accountIban: mainCreditorIban,
      accountBic: mainCreditorBic,
      creditorSchemeId: mainSchemeId,
      txCount: transactions.length,
      declaredTxCount: declaredTxCount || transactions.length,
      totalAmount: computedTotal,
      declaredCtrlSum: hasHeaderCtrlSum ? declaredCtrlSum : computedTotal,
      ctrlSumMatches: !hasHeaderCtrlSum || Math.abs(ctrlSumDiff) < 0.005,
      txCountMatches: !declaredTxCount || declaredTxCount === transactions.length,
      openingBalance: null,
      closingBalance: null,
      totalCredits: computedTotal,
      totalDebits: 0,
      balanceReconciled: null,
      batches,
      transactions,
      errors,
      warnings
    };
  }

  // =========================================================================
  // 3. ISO 20022 `camt.053` / `camt.052` / `camt.054` Bank Statement Parser
  // =========================================================================
  function parseCamt(tree, rawXml, fileName) {
    const stmtRoot =
      findFirst(tree, "BkToCstmrStmt") ||
      findFirst(tree, "BkToCstmrAcctRpt") ||
      findFirst(tree, "BkToCstmrDbtCdtNtfctn");

    const camtMatch = String(rawXml || "").match(/camt\.(052|053|054)\.001\.(\d{2})/i);
    const camtType = camtMatch ? "camt." + camtMatch[1] : stmtRoot.name === "BkToCstmrAcctRpt" ? "camt.052" : stmtRoot.name === "BkToCstmrDbtCdtNtfctn" ? "camt.054" : "camt.053";
    const schemaVersion = camtMatch ? `${camtType}.001.${camtMatch[2]}` : camtType;

    const grpHdr = child(stmtRoot, "GrpHdr");
    const msgId = pathText(grpHdr, ["MsgId"]) || fileName;
    const createdAt = pathText(grpHdr, ["CreDtTm"]);

    const stmtNodes = []
      .concat(children(stmtRoot, "Stmt"))
      .concat(children(stmtRoot, "Rpt"))
      .concat(children(stmtRoot, "Ntfctn"));

    const transactions = [];
    const batches = [];
    const errors = [];
    const warnings = [];

    let accountIban = "";
    let accountBic = "";
    let accountName = "";
    let mainCurrency = "EUR";
    let openingBalance = null;
    let closingBalance = null;
    let totalCredits = 0;
    let totalDebits = 0;

    stmtNodes.forEach((stmt, sIdx) => {
      const stmtId = pathText(stmt, ["Id"]) || "STMT-" + (sIdx + 1);
      const acct = child(stmt, "Acct");
      const iban = extractAccountId(acct);
      const ccy = pathText(acct, ["Ccy"]) || "EUR";
      const owner = pathText(acct, ["Ownr", "Nm"]) || pathText(acct, ["Nm"]) || "";
      const svcrBic = extractBicFromAgent(child(acct, "Svcr"));

      if (!accountIban && iban) accountIban = iban;
      if (!accountBic && svcrBic) accountBic = svcrBic;
      if (!accountName && owner) accountName = owner;
      if (sIdx === 0 && ccy) mainCurrency = ccy;

      // Balances (`OPBD` / `PRCD` opening, `CLBD` / `CLAV` closing)
      children(stmt, "Bal").forEach((bal) => {
        const code = pathText(bal, ["Tp", "CdOrPrtry", "Cd"]) || pathText(bal, ["Tp", "Cd"]);
        const amtNode = child(bal, "Amt");
        const rawAmt = parseAmount(nodeText(amtNode));
        const ind = pathText(bal, ["CdtDbtInd"]).toUpperCase();
        const signed = ind === "DBIT" ? -rawAmt : rawAmt;
        if ((code === "OPBD" || (code === "PRCD" && openingBalance === null)) && sIdx === 0) {
          openingBalance = signed;
        }
        if (code === "CLBD" || (code === "CLAV" && closingBalance === null)) {
          closingBalance = signed;
        }
      });

      const entries = children(stmt, "Ntry");
      let stmtNet = 0;

      entries.forEach((ntry) => {
        const ntryAmtNode = child(ntry, "Amt");
        const ntryAmt = parseAmount(nodeText(ntryAmtNode));
        const ntryCcy = (ntryAmtNode && ntryAmtNode.attrs && ntryAmtNode.attrs.Ccy) || ccy || "EUR";
        const ntryInd = (pathText(ntry, ["CdtDbtInd"]) || "CRDT").toUpperCase();
        const bookDate = pathText(ntry, ["BookgDt", "Dt"]) || pathText(ntry, ["BookgDt", "DtTm"]).slice(0, 10) || "";
        const valDate = pathText(ntry, ["ValDt", "Dt"]) || pathText(ntry, ["ValDt", "DtTm"]).slice(0, 10) || bookDate;
        const addtlNtryInf = pathText(ntry, ["AddtlNtryInf"]);
        const bkTxCd =
          [
            pathText(ntry, ["BkTxCd", "Domn", "Cd"]),
            pathText(ntry, ["BkTxCd", "Domn", "Fmly", "Cd"]),
            pathText(ntry, ["BkTxCd", "Domn", "Fmly", "SubFmlyCd"])
          ]
            .filter(Boolean)
            .join("-") || pathText(ntry, ["BkTxCd", "Prtry", "Cd"]);

        // Expand nested `<NtryDtls><TxDtls>` if present (Sammelbuchung / batch detail breakdown)
        const txDtlsList = [];
        children(ntry, "NtryDtls").forEach((nd) => {
          children(nd, "TxDtls").forEach((td) => txDtlsList.push(td));
        });

        if (txDtlsList.length === 0) {
          const idx = transactions.length + 1;
          const isCredit = ntryInd !== "DBIT";
          if (isCredit) totalCredits = roundCents(totalCredits + ntryAmt);
          else totalDebits = roundCents(totalDebits + ntryAmt);
          stmtNet = roundCents(stmtNet + (isCredit ? ntryAmt : -ntryAmt));

          transactions.push({
            index: idx,
            batchId: stmtId,
            date: bookDate,
            valueDate: valDate,
            direction: isCredit ? "IN" : "OUT",
            dcIndicator: isCredit ? "CRDT" : "DBIT",
            amount: ntryAmt,
            signedAmount: isCredit ? ntryAmt : -ntryAmt,
            currency: ntryCcy,
            counterpartyName: "—",
            counterpartyIban: "",
            counterpartyBic: "",
            ownName: accountName,
            ownIban: accountIban,
            endToEndId: pathText(ntry, ["AcctSvcrRef"]) || "NTRY-" + idx,
            mandateId: "",
            sequenceType: bkTxCd || "CAMT",
            purpose: "",
            addressMode: "n/a",
            remittance: addtlNtryInf || "—",
            ibanValid: true,
            issues: []
          });
        } else {
          txDtlsList.forEach((td) => {
            const idx = transactions.length + 1;
            const tdAmtNode = child(td, "Amt") || pathNode(td, ["AmtDtls", "TxAmt", "Amt"]);
            const amt = tdAmtNode ? parseAmount(nodeText(tdAmtNode)) : roundCents(ntryAmt / txDtlsList.length);
            const tdInd = (pathText(td, ["CdtDbtInd"]) || ntryInd).toUpperCase();
            const isCredit = tdInd !== "DBIT";

            const rltdPties = child(td, "RltdPties");
            const rltdAgts = child(td, "RltdAgts");
            // On an incoming credit (`CRDT`), the counterparty is the Debtor (`Dbtr`); on a debit (`DBIT`), the Creditor (`Cdtr`)!
            const cpName = isCredit
              ? pathText(rltdPties, ["Dbtr", "Pty", "Nm"]) || pathText(rltdPties, ["Dbtr", "Nm"]) || pathText(rltdPties, ["Cdtr", "Nm"])
              : pathText(rltdPties, ["Cdtr", "Pty", "Nm"]) || pathText(rltdPties, ["Cdtr", "Nm"]) || pathText(rltdPties, ["Dbtr", "Nm"]);
            const cpIban = isCredit
              ? extractAccountId(child(rltdPties, "DbtrAcct")) || extractAccountId(child(rltdPties, "CdtrAcct"))
              : extractAccountId(child(rltdPties, "CdtrAcct")) || extractAccountId(child(rltdPties, "DbtrAcct"));
            const cpBic = isCredit
              ? extractBicFromAgent(child(rltdAgts, "DbtrAgt")) || extractBicFromAgent(child(rltdAgts, "CdtrAgt"))
              : extractBicFromAgent(child(rltdAgts, "CdtrAgt")) || extractBicFromAgent(child(rltdAgts, "DbtrAgt"));

            const e2e =
              pathText(td, ["Refs", "EndToEndId"]) ||
              pathText(td, ["Refs", "TxId"]) ||
              pathText(td, ["Refs", "AcctSvcrRef"]) ||
              "CAMT-TX-" + idx;
            const mndt = pathText(td, ["Refs", "MndtId"]);
            const rmt = extractRemittance(child(td, "RmtInf"));
            const remTxt = rmt.text || pathText(td, ["AddtlTxInf"]) || addtlNtryInf || "—";

            if (isCredit) totalCredits = roundCents(totalCredits + amt);
            else totalDebits = roundCents(totalDebits + amt);
            stmtNet = roundCents(stmtNet + (isCredit ? amt : -amt));

            let ibanValid = true;
            const issues = [];
            if (validator && cpIban && /^[A-Z]{2}\d{2}/.test(cpIban)) {
              const v = validator.validateIban(cpIban);
              ibanValid = v.valid;
              if (!v.valid) issues.push(`IBAN ${v.code}`);
            }

            transactions.push({
              index: idx,
              batchId: stmtId,
              date: bookDate,
              valueDate: valDate,
              direction: isCredit ? "IN" : "OUT",
              dcIndicator: isCredit ? "CRDT" : "DBIT",
              amount: amt,
              signedAmount: isCredit ? amt : -amt,
              currency: ntryCcy,
              counterpartyName: cpName || "—",
              counterpartyIban: cpIban || "",
              counterpartyBic: cpBic || "",
              ownName: accountName,
              ownIban: accountIban,
              endToEndId: e2e,
              mandateId: mndt,
              sequenceType: bkTxCd || "CAMT",
              purpose: pathText(td, ["Purp", "Cd"]),
              addressMode: "n/a",
              remittance: remTxt,
              ibanValid,
              issues
            });
          });
        }
      });

      batches.push({
        batchId: stmtId,
        executionDate: createdAt ? createdAt.slice(0, 10) : "",
        serviceLevel: schemaVersion,
        partyName: accountName || "Account",
        partyIban: accountIban,
        partyBic: accountBic,
        txCount: entries.length,
        totalAmount: stmtNet
      });
    });

    let balanceReconciled = null;
    if (openingBalance !== null && closingBalance !== null) {
      const expectedClosing = roundCents(openingBalance + totalCredits - totalDebits);
      const diff = roundCents(closingBalance - expectedClosing);
      balanceReconciled = Math.abs(diff) < 0.01;
      if (!balanceReconciled) {
        errors.push({
          code: "STATEMENT_BALANCE_MISMATCH",
          message: `Opening (${openingBalance.toFixed(2)}) + Credits (${totalCredits.toFixed(2)}) - Debits (${totalDebits.toFixed(2)}) = ${expectedClosing.toFixed(2)}, but Closing Balance is ${closingBalance.toFixed(2)}`
        });
      }
    }

    return {
      ok: true,
      kind: "BANK_STATEMENT",
      formatCode: "CAMT_053",
      formatLabel: `ISO 20022 Bank Statement (${schemaVersion})`,
      fileName,
      messageId: msgId,
      createdAt,
      currency: mainCurrency,
      accountName: accountName || "—",
      accountIban,
      accountBic,
      creditorSchemeId: "",
      txCount: transactions.length,
      declaredTxCount: transactions.length,
      totalAmount: roundCents(totalCredits + totalDebits),
      declaredCtrlSum: roundCents(totalCredits + totalDebits),
      ctrlSumMatches: true,
      txCountMatches: true,
      openingBalance,
      closingBalance,
      totalCredits,
      totalDebits,
      balanceReconciled,
      batches,
      transactions,
      errors,
      warnings
    };
  }

  // =========================================================================
  // 4. SWIFT `MT940` / `MT942` Bank Statement Parser (`.sta`, `.mt940`)
  // =========================================================================
  function parseMt940Date(yyMMdd, fallbackYearPrefix) {
    if (!yyMMdd || yyMMdd.length < 4) return "";
    if (yyMMdd.length === 6) {
      const yy = parseInt(yyMMdd.slice(0, 2), 10);
      const yyyy = (yy >= 70 ? 1900 : 2000) + yy;
      return `${yyyy}-${yyMMdd.slice(2, 4)}-${yyMMdd.slice(4, 6)}`;
    }
    if (yyMMdd.length === 4) {
      return `${fallbackYearPrefix || "2026"}-${yyMMdd.slice(0, 2)}-${yyMMdd.slice(2, 4)}`;
    }
    return yyMMdd;
  }

  function parseStructured86(raw86) {
    const clean = String(raw86 || "").replace(/\r?\n/g, "");
    if (!clean) return { name: "—", iban: "", bic: "", e2e: "", mndt: "", purpose: "" };

    let nameParts = [];
    let purposeParts = [];
    let iban = "";
    let bic = "";
    let e2e = "";
    let mndt = "";

    if (clean.includes("?20") || clean.includes("?31") || clean.includes("?32")) {
      const subRe = /\?(\d{2})([^?]*)/g;
      let sm;
      while ((sm = subRe.exec(clean)) !== null) {
        const code = parseInt(sm[1], 10);
        const val = sm[2].trim();
        if (!val) continue;
        if (code >= 20 && code <= 29) purposeParts.push(val);
        else if (code === 30) bic = val;
        else if (code === 31) iban = val.replace(/\s+/g, "");
        else if (code === 32 || code === 33) nameParts.push(val);
      }
    } else {
      purposeParts.push(clean);
    }

    const combinedPurpose = purposeParts.join(" ");
    const erefM = combinedPurpose.match(/EREF\+([^+\s?]+)/);
    const mrefM = combinedPurpose.match(/MREF\+([^+\s?]+)/);
    const svwzM = combinedPurpose.match(/SVWZ\+(.+?)(?=(?:EREF|MREF|CRED|IBAN|BIC)\+|$)/);
    if (erefM) e2e = erefM[1];
    if (mrefM) mndt = mrefM[1];

    if (!iban) {
      const ibM = clean.match(/\b([A-Z]{2}\d{2}[A-Z0-9]{11,28})\b/);
      if (ibM && (!validator || validator.validateIban(ibM[1]).valid)) iban = ibM[1];
    }

    return {
      name: nameParts.join(" ").trim() || "—",
      iban,
      bic,
      e2e,
      mndt,
      purpose: (svwzM ? svwzM[1].trim() : combinedPurpose).trim() || clean
    };
  }

  function parseMt940(rawText, fileName) {
    const text = String(rawText || "").replace(/\r\n/g, "\n");
    const tagRe = /:(\d{2}[A-Z]?):([\s\S]*?)(?=\n:\d{2}[A-Z]?:|\n-\}|\n-\s*$|$)/g;

    let msgId = fileName;
    let accountIban = "";
    let stmtNo = "1";
    let mainCurrency = "EUR";
    let openingBalance = null;
    let closingBalance = null;
    let totalCredits = 0;
    let totalDebits = 0;
    const transactions = [];
    const errors = [];
    const warnings = [];

    let pendingTx = null;
    const flushPending = () => {
      if (!pendingTx) return;
      transactions.push(pendingTx);
      pendingTx = null;
    };

    let m;
    while ((m = tagRe.exec(text)) !== null) {
      const tag = m[1].toUpperCase();
      const body = m[2].trim();

      if (tag === "20") {
        msgId = body.split("\n")[0].trim();
      } else if (tag === "25") {
        const rawAcct = body.split("\n")[0].trim().replace(/\s+/g, "");
        const parts = rawAcct.split("/");
        accountIban = parts[parts.length - 1] || rawAcct;
      } else if (tag === "28C" || tag === "28") {
        stmtNo = body.split("\n")[0].trim();
      } else if (tag === "60F" || tag === "60M") {
        const bm = body.match(/^([CD])(\d{6})([A-Z]{3})([0-9,.]+)/i);
        if (bm) {
          const sign = bm[1].toUpperCase() === "D" ? -1 : 1;
          mainCurrency = bm[3].toUpperCase();
          const amt = parseAmount(bm[4]);
          if (openingBalance === null) openingBalance = sign * amt;
        }
      } else if (tag === "61") {
        flushPending();
        const lm = body.match(/^(\d{6})(\d{4})?(R?[CD])([A-Z]?)([0-9]+,[0-9]{0,2}|[0-9]+\.[0-9]{0,2})([A-Z0-9]{4})([^\n]*)/i);
        if (lm) {
          const valDate = parseMt940Date(lm[1]);
          const bookDate = lm[2] ? parseMt940Date(lm[2], valDate.slice(0, 4)) : valDate;
          const dcRaw = lm[3].toUpperCase();
          // Note: RC = Reversal of Credit (debit impact), RD = Reversal of Debit (credit impact)
          const isCredit = dcRaw === "C" || dcRaw === "RD";
          const amt = parseAmount(lm[5]);
          const txCode = lm[6] || "NTRF";
          const refRest = (lm[7] || "").trim();

          if (isCredit) totalCredits = roundCents(totalCredits + amt);
          else totalDebits = roundCents(totalDebits + amt);

          const idx = transactions.length + 1;
          pendingTx = {
            index: idx,
            batchId: "MT940-" + stmtNo,
            date: bookDate,
            valueDate: valDate,
            direction: isCredit ? "IN" : "OUT",
            dcIndicator: isCredit ? "CRDT" : "DBIT",
            amount: amt,
            signedAmount: isCredit ? amt : -amt,
            currency: mainCurrency,
            counterpartyName: "—",
            counterpartyIban: "",
            counterpartyBic: "",
            ownName: "—",
            ownIban: accountIban,
            endToEndId: refRest.split("//")[0] || "MT940-" + idx,
            mandateId: "",
            sequenceType: txCode,
            purpose: "",
            addressMode: "n/a",
            remittance: refRest || txCode,
            ibanValid: true,
            issues: []
          };
        }
      } else if (tag === "86" && pendingTx) {
        const info = parseStructured86(body);
        if (info.name && info.name !== "—") pendingTx.counterpartyName = info.name;
        if (info.iban) {
          pendingTx.counterpartyIban = info.iban;
          if (validator && /^[A-Z]{2}\d{2}/.test(info.iban)) {
            const v = validator.validateIban(info.iban);
            pendingTx.ibanValid = v.valid;
            if (!v.valid) pendingTx.issues.push(`IBAN ${v.code}`);
          }
        }
        if (info.bic) pendingTx.counterpartyBic = info.bic;
        if (info.e2e) pendingTx.endToEndId = info.e2e;
        if (info.mndt) pendingTx.mandateId = info.mndt;
        if (info.purpose) pendingTx.remittance = info.purpose;
        flushPending();
      } else if (tag === "62F" || tag === "62M") {
        flushPending();
        const bm = body.match(/^([CD])(\d{6})([A-Z]{3})([0-9,.]+)/i);
        if (bm) {
          const sign = bm[1].toUpperCase() === "D" ? -1 : 1;
          closingBalance = sign * parseAmount(bm[4]);
        }
      }
    }
    flushPending();

    let balanceReconciled = null;
    if (openingBalance !== null && closingBalance !== null) {
      const exp = roundCents(openingBalance + totalCredits - totalDebits);
      balanceReconciled = Math.abs(closingBalance - exp) < 0.01;
      if (!balanceReconciled) {
        errors.push({
          code: "MT940_BALANCE_MISMATCH",
          message: `MT940 Closing Balance (${closingBalance.toFixed(2)}) != Expected (${exp.toFixed(2)})`
        });
      }
    }

    return {
      ok: true,
      kind: "BANK_STATEMENT",
      formatCode: "MT940",
      formatLabel: "SWIFT MT940 Electronic Bank Statement",
      fileName,
      messageId: msgId,
      createdAt: transactions[0] ? transactions[0].date : "",
      currency: mainCurrency,
      accountName: "Account " + accountIban,
      accountIban,
      accountBic: "",
      creditorSchemeId: "",
      txCount: transactions.length,
      declaredTxCount: transactions.length,
      totalAmount: roundCents(totalCredits + totalDebits),
      declaredCtrlSum: roundCents(totalCredits + totalDebits),
      ctrlSumMatches: true,
      txCountMatches: true,
      openingBalance,
      closingBalance,
      totalCredits,
      totalDebits,
      balanceReconciled,
      batches: [
        {
          batchId: "MT940-" + stmtNo,
          executionDate: transactions[0] ? transactions[0].date : "",
          serviceLevel: "SWIFT MT940",
          partyName: accountIban,
          partyIban: accountIban,
          partyBic: "",
          txCount: transactions.length,
          totalAmount: roundCents(totalCredits - totalDebits)
        }
      ],
      transactions,
      errors,
      warnings
    };
  }

  // =========================================================================
  // 5. Spanish `AEB Norma 43` / `Cuaderno 43` Bank Statement Parser (80-byte)
  // =========================================================================
  function parseNorma43(rawText, fileName) {
    const lines = String(rawText || "").split(/\r?\n/).filter((l) => l.length >= 40);
    let accountCode = "";
    let accountName = "";
    let mainCurrency = "EUR";
    let openingBalance = null;
    let closingBalance = null;
    let totalCredits = 0;
    let totalDebits = 0;
    const transactions = [];
    const errors = [];
    let currentTx = null;

    const ccyMap = { "978": "EUR", "840": "USD", "826": "GBP", "756": "CHF" };

    for (const line of lines) {
      const rec = line.slice(0, 2);
      if (rec === "11") {
        const bank = line.slice(2, 6);
        const branch = line.slice(6, 10);
        const acct = line.slice(10, 20);
        accountCode = `ES-CCC ${bank}-${branch}-${acct}`;
        const sign = line.slice(32, 33); // 1=Debit(-), 2=Credit(+)
        const rawBal = parseInt(line.slice(33, 47), 10) / 100;
        openingBalance = (sign === "1" ? -1 : 1) * roundCents(rawBal);
        mainCurrency = ccyMap[line.slice(47, 50)] || "EUR";
        accountName = line.slice(51, 77).trim() || accountCode;
      } else if (rec === "22") {
        if (currentTx) transactions.push(currentTx);
        const opDate = parseMt940Date(line.slice(10, 16));
        const valDate = parseMt940Date(line.slice(16, 22));
        const commonConcept = line.slice(22, 24);
        const ownConcept = line.slice(24, 27);
        const sign = line.slice(27, 28); // 1=Debit(OUT), 2=Credit(IN)
        const isCredit = sign === "2";
        const amt = roundCents((parseInt(line.slice(28, 42), 10) || 0) / 100);
        const docNum = line.slice(42, 52).trim();
        const ref1 = line.slice(52, 64).trim();
        const ref2 = line.slice(64, 80).trim();

        if (isCredit) totalCredits = roundCents(totalCredits + amt);
        else totalDebits = roundCents(totalDebits + amt);

        const idx = transactions.length + 1;
        currentTx = {
          index: idx,
          batchId: "N43-1",
          date: opDate,
          valueDate: valDate,
          direction: isCredit ? "IN" : "OUT",
          dcIndicator: isCredit ? "CRDT" : "DBIT",
          amount: amt,
          signedAmount: isCredit ? amt : -amt,
          currency: mainCurrency,
          counterpartyName: ref2 || "—",
          counterpartyIban: "",
          counterpartyBic: "",
          ownName: accountName,
          ownIban: accountCode,
          endToEndId: ref1 || docNum || "N43-" + idx,
          mandateId: "",
          sequenceType: `C${commonConcept}/${ownConcept}`,
          purpose: "",
          addressMode: "n/a",
          remittance: [ref2, docNum].filter(Boolean).join(" • ") || "Movimiento Norma 43",
          ibanValid: true,
          issues: []
        };
      } else if (rec === "23" && currentTx) {
        const c1 = line.slice(4, 42).trim();
        const c2 = line.slice(42, 80).trim();
        const extra = [c1, c2].filter(Boolean).join(" ");
        if (extra) {
          currentTx.remittance = (currentTx.remittance === "Movimiento Norma 43" ? "" : currentTx.remittance + " | ") + extra;
          if (currentTx.counterpartyName === "—" && c1) currentTx.counterpartyName = c1.slice(0, 40);
        }
      } else if (rec === "33") {
        if (currentTx) {
          transactions.push(currentTx);
          currentTx = null;
        }
        const sign = line.slice(58, 59);
        const rawClose = (parseInt(line.slice(59, 73), 10) || 0) / 100;
        closingBalance = (sign === "1" ? -1 : 1) * roundCents(rawClose);
      }
    }
    if (currentTx) transactions.push(currentTx);

    let balanceReconciled = null;
    if (openingBalance !== null && closingBalance !== null) {
      const exp = roundCents(openingBalance + totalCredits - totalDebits);
      balanceReconciled = Math.abs(closingBalance - exp) < 0.01;
      if (!balanceReconciled) {
        errors.push({
          code: "NORMA43_BALANCE_MISMATCH",
          message: `Norma 43 Closing Balance (${closingBalance.toFixed(2)}) != Expected (${exp.toFixed(2)})`
        });
      }
    }

    return {
      ok: true,
      kind: "BANK_STATEMENT",
      formatCode: "NORMA_43",
      formatLabel: "AEB Norma 43 / Cuaderno 43 (Extracto Bancario)",
      fileName,
      messageId: fileName,
      createdAt: transactions[0] ? transactions[0].date : "",
      currency: mainCurrency,
      accountName: accountName || accountCode,
      accountIban: accountCode,
      accountBic: "",
      creditorSchemeId: "",
      txCount: transactions.length,
      declaredTxCount: transactions.length,
      totalAmount: roundCents(totalCredits + totalDebits),
      declaredCtrlSum: roundCents(totalCredits + totalDebits),
      ctrlSumMatches: true,
      txCountMatches: true,
      openingBalance,
      closingBalance,
      totalCredits,
      totalDebits,
      balanceReconciled,
      batches: [],
      transactions,
      errors,
      warnings: []
    };
  }

  // =========================================================================
  // 6. French `CFONB 120` Bank Statement Parser (120-char records 01/04/05/07)
  // =========================================================================
  function decodeCfonbAmount(raw14, decimalsChar) {
    const dec = parseInt(decimalsChar, 10);
    const scale = Math.pow(10, Number.isFinite(dec) ? dec : 2);
    const s = String(raw14 || "").trim();
    if (!s) return 0;
    const last = s[s.length - 1];
    const posMap = { "{": 0, A: 1, B: 2, C: 3, D: 4, E: 5, F: 6, G: 7, H: 8, I: 9 };
    const negMap = { "}": 0, J: 1, K: 2, L: 3, M: 4, N: 5, O: 6, P: 7, Q: 8, R: 9 };

    let sign = 1;
    let digits = s;
    if (posMap[last] !== undefined) {
      sign = 1;
      digits = s.slice(0, -1) + String(posMap[last]);
    } else if (negMap[last] !== undefined) {
      sign = -1;
      digits = s.slice(0, -1) + String(negMap[last]);
    }
    const val = (parseInt(digits.replace(/\D/g, "") || "0", 10) || 0) / scale;
    return sign * roundCents(val);
  }

  function parseCfonbDate(ddMMyy) {
    if (!ddMMyy || ddMMyy.length !== 6) return "";
    const dd = ddMMyy.slice(0, 2);
    const mm = ddMMyy.slice(2, 4);
    const yy = parseInt(ddMMyy.slice(4, 6), 10);
    const yyyy = (yy >= 70 ? 1900 : 2000) + yy;
    return `${yyyy}-${mm}-${dd}`;
  }

  function parseCfonb120(rawText, fileName) {
    const lines = String(rawText || "").split(/\r?\n/).filter((l) => l.length >= 104);
    let accountRib = "";
    let mainCurrency = "EUR";
    let openingBalance = null;
    let closingBalance = null;
    let totalCredits = 0;
    let totalDebits = 0;
    const transactions = [];
    const errors = [];
    let currentTx = null;

    for (const line of lines) {
      const rec = line.slice(0, 2);
      const bank = line.slice(2, 7).trim();
      const guichet = line.slice(11, 16).trim();
      const ccy = line.slice(16, 19).trim() || "EUR";
      const nbDec = line.slice(19, 20);
      const compte = line.slice(21, 32).trim();
      if (!accountRib && bank && compte) accountRib = `FR-RIB ${bank}-${guichet}-${compte}`;
      if (ccy) mainCurrency = ccy;

      if (rec === "01") {
        openingBalance = decodeCfonbAmount(line.slice(90, 104), nbDec);
      } else if (rec === "04") {
        if (currentTx) transactions.push(currentTx);
        const opCode = line.slice(32, 34).trim();
        const opDate = parseCfonbDate(line.slice(34, 40));
        const valDate = parseCfonbDate(line.slice(42, 48)) || opDate;
        const label = line.slice(48, 79).trim();
        const piece = line.slice(81, 88).trim();
        const signed = decodeCfonbAmount(line.slice(90, 104), nbDec);
        const isCredit = signed >= 0;
        const amt = Math.abs(signed);

        if (isCredit) totalCredits = roundCents(totalCredits + amt);
        else totalDebits = roundCents(totalDebits + amt);

        const idx = transactions.length + 1;
        currentTx = {
          index: idx,
          batchId: "CFONB-1",
          date: opDate,
          valueDate: valDate,
          direction: isCredit ? "IN" : "OUT",
          dcIndicator: isCredit ? "CRDT" : "DBIT",
          amount: amt,
          signedAmount: signed,
          currency: mainCurrency,
          counterpartyName: label || "—",
          counterpartyIban: "",
          counterpartyBic: "",
          ownName: accountRib,
          ownIban: accountRib,
          endToEndId: piece || "CFONB-" + idx,
          mandateId: "",
          sequenceType: "OP-" + opCode,
          purpose: "",
          addressMode: "n/a",
          remittance: label || "Mouvement CFONB 120",
          ibanValid: true,
          issues: []
        };
      } else if (rec === "05" && currentTx) {
        const comp = line.slice(48, 118).trim();
        if (comp) currentTx.remittance += " | " + comp;
      } else if (rec === "07") {
        if (currentTx) {
          transactions.push(currentTx);
          currentTx = null;
        }
        closingBalance = decodeCfonbAmount(line.slice(90, 104), nbDec);
      }
    }
    if (currentTx) transactions.push(currentTx);

    let balanceReconciled = null;
    if (openingBalance !== null && closingBalance !== null) {
      const exp = roundCents(openingBalance + totalCredits - totalDebits);
      balanceReconciled = Math.abs(closingBalance - exp) < 0.01;
      if (!balanceReconciled) {
        errors.push({
          code: "CFONB_BALANCE_MISMATCH",
          message: `CFONB Nouveau Solde (${closingBalance.toFixed(2)}) != Attendu (${exp.toFixed(2)})`
        });
      }
    }

    return {
      ok: true,
      kind: "BANK_STATEMENT",
      formatCode: "CFONB_120",
      formatLabel: "Relevé Bancaire CFONB 120 (France)",
      fileName,
      messageId: fileName,
      createdAt: transactions[0] ? transactions[0].date : "",
      currency: mainCurrency,
      accountName: accountRib,
      accountIban: accountRib,
      accountBic: "",
      creditorSchemeId: "",
      txCount: transactions.length,
      declaredTxCount: transactions.length,
      totalAmount: roundCents(totalCredits + totalDebits),
      declaredCtrlSum: roundCents(totalCredits + totalDebits),
      ctrlSumMatches: true,
      txCountMatches: true,
      openingBalance,
      closingBalance,
      totalCredits,
      totalDebits,
      balanceReconciled,
      batches: [],
      transactions,
      errors,
      warnings: []
    };
  }

  // =========================================================================
  // Master Format Auto-Detector & Dispatcher
  // =========================================================================
  function parseBankDocument(rawContent, fileName) {
    const name = String(fileName || "sepa-file.xml");
    const text = String(rawContent || "").trim();
    if (!text) {
      return { ok: false, fileName: name, error: "EMPTY_FILE" };
    }

    // 1. XML Formats (`pain.001`, `CBI`, `pain.008`, `camt.052/053/054`)
    if (text.startsWith("<") || text.includes("<Document") || text.includes("<CBIBdyPaymentRequest") || text.includes("<CBIPaymentRequest")) {
      const tree = parseXmlTree(text);
      const isCbiCredit = Boolean(findFirst(tree, "CBIPaymentRequest") || findFirst(tree, "CBIBdyPaymentRequest"));
      if (isCbiCredit || findFirst(tree, "CstmrCdtTrfInitn")) {
        return parsePain001(tree, text, name, isCbiCredit);
      }
      if (findFirst(tree, "CstmrDrctDbtInitn") || findFirst(tree, "CBISDDReqLogMsg")) {
        return parsePain008(tree, text, name);
      }
      if (findFirst(tree, "BkToCstmrStmt") || findFirst(tree, "BkToCstmrAcctRpt") || findFirst(tree, "BkToCstmrDbtCdtNtfctn")) {
        return parseCamt(tree, text, name);
      }
      return { ok: false, fileName: name, error: "UNRECOGNIZED_XML_SCHEMA" };
    }

    // 2. SWIFT MT940 / MT942
    if (/:20:/.test(text) && /:25:/.test(text) && (/:60[FM]:/.test(text) || /:61:/.test(text))) {
      return parseMt940(text, name);
    }

    // 3. Spanish AEB Norma 43 (80-byte lines starting with `11` header + `22`/`33`)
    const firstLine = text.split(/\r?\n/)[0] || "";
    if (/^11\d{18}/.test(firstLine) && /\n(?:22|33)\d{4}/.test("\n" + text)) {
      return parseNorma43(text, name);
    }

    // 4. French CFONB 120 (120-char lines starting with `01` + `04` + `07`)
    if (/^01\d{5}/.test(firstLine) && firstLine.length >= 104 && /\n07\d{5}/.test("\n" + text)) {
      return parseCfonb120(text, name);
    }

    return { ok: false, fileName: name, error: "UNSUPPORTED_FORMAT" };
  }

  // =========================================================================
  // UTF-8 BOM Excel CSV & DATEV Buchungsstapel CSV Exporters
  // =========================================================================
  function csvCell(val, sep) {
    const s = String(val === null || val === undefined ? "" : val).replace(/\r?\n/g, " ");
    if (s.includes('"') || s.includes(sep)) {
      return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
  }

  function exportTransactionsCsv(docs, sep) {
    const delimiter = sep || ";";
    const list = Array.isArray(docs) ? docs : [docs];
    const headers = [
      "File",
      "Format",
      "Batch_Or_Statement",
      "Row",
      "Booking_Date",
      "Value_Date",
      "Direction",
      "Signed_Amount",
      "Amount",
      "Currency",
      "Counterparty_Name",
      "Counterparty_IBAN",
      "Counterparty_BIC",
      "Own_Account_IBAN",
      "EndToEnd_Ref",
      "Mandate_Ref",
      "Type_Or_GVC",
      "Remittance_Purpose",
      "IBAN_Valid",
      "Validation_Notes"
    ];
    const lines = [headers.join(delimiter)];
    for (const doc of list) {
      if (!doc || !doc.ok) continue;
      for (const tx of doc.transactions || []) {
        lines.push(
          [
            doc.fileName,
            doc.formatCode,
            tx.batchId,
            tx.index,
            tx.date,
            tx.valueDate,
            tx.dcIndicator,
            tx.signedAmount.toFixed(2).replace(".", delimiter === ";" ? "," : "."),
            tx.amount.toFixed(2).replace(".", delimiter === ";" ? "," : "."),
            tx.currency,
            tx.counterpartyName,
            tx.counterpartyIban,
            tx.counterpartyBic,
            tx.ownIban,
            tx.endToEndId,
            tx.mandateId,
            tx.sequenceType,
            tx.remittance,
            tx.ibanValid ? "OK" : "ERROR",
            (tx.issues || []).join(" | ")
          ]
            .map((c) => csvCell(c, delimiter))
            .join(delimiter)
        );
      }
    }
    return "\uFEFF" + lines.join("\r\n");
  }

  function exportDatevCsv(docs) {
    const delimiter = ";";
    const list = Array.isArray(docs) ? docs : [docs];
    const headers = [
      "Umsatz (ohne Soll/Haben-Kz)",
      "Soll/Haben-Kennzeichen",
      "WKZ Umsatz",
      "Konto",
      "Gegenkonto (ohne BU-Schlüssel)",
      "Belegdatum",
      "Belegfeld 1",
      "Buchungstext",
      "Gegenkonto-IBAN",
      "Gegenkonto-Name"
    ];
    const lines = [headers.join(delimiter)];
    for (const doc of list) {
      if (!doc || !doc.ok) continue;
      for (const tx of doc.transactions || []) {
        // DATEV Belegdatum DDMM
        const dmMatch = String(tx.date || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
        const belegDatum = dmMatch ? dmMatch[3] + dmMatch[2] : tx.date;
        const sh = tx.dcIndicator === "CRDT" ? "S" : "H"; // Bankkonto: Eingang = Soll (S), Ausgang = Haben (H)
        lines.push(
          [
            tx.amount.toFixed(2).replace(".", ","),
            sh,
            tx.currency || "EUR",
            "1200",
            "",
            belegDatum,
            String(tx.endToEndId || "").slice(0, 36),
            String((tx.counterpartyName !== "—" ? tx.counterpartyName + " - " : "") + tx.remittance).slice(0, 60),
            tx.counterpartyIban,
            tx.counterpartyName
          ]
            .map((c) => csvCell(c, delimiter))
            .join(delimiter)
        );
      }
    }
    return "\uFEFF" + lines.join("\r\n");
  }

  // =========================================================================
  // Built-in Realistic Sample Bank Files (100% Valid Mod-97 IBANs & Sums)
  // =========================================================================
  const SAMPLE_FILES = {
    pain001_de: {
      name: "SEPA_pain.001.001.09_Lieferantenlauf_2027.xml",
      content: `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.001.001.09">
  <CstmrCdtTrfInitn>
    <GrpHdr>
      <MsgId>MSG-2027-0102-8841</MsgId>
      <CreDtTm>2027-01-02T09:15:00Z</CreDtTm>
      <NbOfTxs>3</NbOfTxs>
      <CtrlSum>14850.40</CtrlSum>
      <InitgPty><Nm>RHEINWERK MASCHINENBAU GMBH</Nm></InitgPty>
    </GrpHdr>
    <PmtInf>
      <PmtInfId>PMT-2027-Q1-001</PmtInfId>
      <PmtMtd>TRF</PmtMtd>
      <BtchBookg>true</BtchBookg>
      <NbOfTxs>3</NbOfTxs>
      <CtrlSum>14850.40</CtrlSum>
      <PmtTpInf><SvcLvl><Cd>SEPA</Cd></SvcLvl></PmtTpInf>
      <ReqdExctnDt><Dt>2027-01-04</Dt></ReqdExctnDt>
      <Dbtr><Nm>RHEINWERK MASCHINENBAU GMBH</Nm></Dbtr>
      <DbtrAcct><Id><IBAN>DE89370400440532013000</IBAN></Id></DbtrAcct>
      <DbtrAgt><FinInstnId><BICFI>COBADEFFXXX</BICFI></FinInstnId></DbtrAgt>
      <CdtTrfTxInf>
        <PmtId><EndToEndId>RE-2026-99412</EndToEndId></PmtId>
        <Amt><InstdAmt Ccy="EUR">8400.00</InstdAmt></Amt>
        <CdtrAgt><FinInstnId><BICFI>DEUTDEFFXXX</BICFI></FinInstnId></CdtrAgt>
        <Cdtr>
          <Nm>ALPINA PRÄZISIONSTECHNIK AG</Nm>
          <PstlAdr><StrtNm>Industriestrasse</StrtNm><BldgNb>42</BldgNb><PstCd>80331</PstCd><TwnNm>München</TwnNm><Ctry>DE</Ctry></PstlAdr>
        </Cdtr>
        <CdtrAcct><Id><IBAN>DE44500105175407324931</IBAN></Id></CdtrAcct>
        <RmtInf><Ustrd>Rechnung RE-2026-99412 CNC-Bauteile</Ustrd></RmtInf>
      </CdtTrfTxInf>
      <CdtTrfTxInf>
        <PmtId><EndToEndId>FATT-IT-418</EndToEndId></PmtId>
        <Amt><InstdAmt Ccy="EUR">4250.40</InstdAmt></Amt>
        <CdtrAgt><FinInstnId><BICFI>BCITITMMXXX</BICFI></FinInstnId></CdtrAgt>
        <Cdtr>
          <Nm>MILANO AUTOMAZIONE SRL</Nm>
          <PstlAdr><StrtNm>Via Tortona</StrtNm><BldgNb>15</BldgNb><PstCd>20144</PstCd><TwnNm>Milano</TwnNm><Ctry>IT</Ctry></PstlAdr>
        </Cdtr>
        <CdtrAcct><Id><IBAN>IT60X0542811101000000123456</IBAN></Id></CdtrAcct>
        <RmtInf><Strd><CdtrRefInf><Ref>RF18539007547034</Ref></CdtrRefInf></Strd></RmtInf>
      </CdtTrfTxInf>
      <CdtTrfTxInf>
        <PmtId><EndToEndId>FAC-FR-2026-77</EndToEndId></PmtId>
        <Amt><InstdAmt Ccy="EUR">2200.00</InstdAmt></Amt>
        <CdtrAgt><FinInstnId><BICFI>BNPAFRPPXXX</BICFI></FinInstnId></CdtrAgt>
        <Cdtr>
          <Nm>LYON LOGISTIQUE SAS</Nm>
          <PstlAdr><AdrLine>14 Rue de la Republique 69002 Lyon</AdrLine></PstlAdr>
        </Cdtr>
        <CdtrAcct><Id><IBAN>FR7630006000011234567890189</IBAN></Id></CdtrAcct>
        <RmtInf><Ustrd>Facture FAC-FR-2026-77 Transport</Ustrd></RmtInf>
      </CdtTrfTxInf>
    </PmtInf>
  </CstmrCdtTrfInitn>
</Document>`
    },
    camt053_de: {
      name: "CAMT.053.001.08_Kontoauszug_2026-12-30.xml",
      content: `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08">
  <BkToCstmrStmt>
    <GrpHdr>
      <MsgId>CAMT053-20261230-001</MsgId>
      <CreDtTm>2026-12-30T21:00:00Z</CreDtTm>
    </GrpHdr>
    <Stmt>
      <Id>2026-254</Id>
      <Acct>
        <Id><IBAN>DE89370400440532013000</IBAN></Id>
        <Ccy>EUR</Ccy>
        <Ownr><Nm>RHEINWERK MASCHINENBAU GMBH</Nm></Ownr>
        <Svcr><FinInstnId><BICFI>COBADEFFXXX</BICFI></FinInstnId></Svcr>
      </Acct>
      <Bal>
        <Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp>
        <Amt Ccy="EUR">42500.00</Amt>
        <CdtDbtInd>CRDT</CdtDbtInd>
        <Dt><Dt>2026-12-30</Dt></Dt>
      </Bal>
      <Bal>
        <Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp>
        <Amt Ccy="EUR">51320.50</Amt>
        <CdtDbtInd>CRDT</CdtDbtInd>
        <Dt><Dt>2026-12-30</Dt></Dt>
      </Bal>
      <Ntry>
        <Amt Ccy="EUR">12400.50</Amt>
        <CdtDbtInd>CRDT</CdtDbtInd>
        <Sts><Cd>BOOK</Cd></Sts>
        <BookgDt><Dt>2026-12-30</Dt></BookgDt>
        <ValDt><Dt>2026-12-30</Dt></ValDt>
        <BkTxCd><Domn><Cd>PMNT</Cd><Fmly><Cd>RCDT</Cd><SubFmlyCd>ESCT</SubFmlyCd></Fmly></Domn></BkTxCd>
        <NtryDtls>
          <TxDtls>
            <Refs><EndToEndId>KD-INV-2026-881</EndToEndId></Refs>
            <Amt Ccy="EUR">12400.50</Amt>
            <CdtDbtInd>CRDT</CdtDbtInd>
            <RltdPties>
              <Dbtr><Pty><Nm>NORDSTAHL HANDELS GMBH</Nm></Pty></Dbtr>
              <DbtrAcct><Id><IBAN>NL91ABNA0417164300</IBAN></Id></DbtrAcct>
            </RltdPties>
            <RmtInf><Ustrd>Ausgleich Rechnung 2026-881 Projekt Nord</Ustrd></RmtInf>
          </TxDtls>
        </NtryDtls>
      </Ntry>
      <Ntry>
        <Amt Ccy="EUR">3580.00</Amt>
        <CdtDbtInd>DBIT</CdtDbtInd>
        <Sts><Cd>BOOK</Cd></Sts>
        <BookgDt><Dt>2026-12-30</Dt></BookgDt>
        <ValDt><Dt>2026-12-30</Dt></ValDt>
        <BkTxCd><Domn><Cd>PMNT</Cd><Fmly><Cd>ICDT</Cd><SubFmlyCd>ESCT</SubFmlyCd></Fmly></Domn></BkTxCd>
        <NtryDtls>
          <TxDtls>
            <Refs><EndToEndId>MIETE-01-2027</EndToEndId></Refs>
            <Amt Ccy="EUR">3580.00</Amt>
            <CdtDbtInd>DBIT</CdtDbtInd>
            <RltdPties>
              <Cdtr><Pty><Nm>IMMOBILIEN PARK KÖLN KG</Nm></Pty></Cdtr>
              <CdtrAcct><Id><IBAN>DE44500105175407324931</IBAN></Id></CdtrAcct>
            </RltdPties>
            <RmtInf><Ustrd>Gewerbemiete Werkhalle Januar 2027</Ustrd></RmtInf>
          </TxDtls>
        </NtryDtls>
      </Ntry>
    </Stmt>
  </BkToCstmrStmt>
</Document>`
    }
  };

  const api = {
    parseXmlTree,
    parseBankDocument,
    exportTransactionsCsv,
    exportDatevCsv,
    SAMPLE_FILES
  };

  root.SepaRadarParser = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
