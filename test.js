"use strict";

const assert = require("assert");
const sepa = require("./index");

assert.strictEqual(sepa.validateIban("DE89370400440532013000").valid, true);
assert.strictEqual(sepa.validateCreditorSchemeId("DE98ZZZ09999999999").valid, true);
assert.strictEqual(sepa.validateRfReference("RF18539007547034").valid, true);

const pain = sepa.parseBankDocument(sepa.SAMPLE_FILES.pain001_de.content, "pain.xml");
assert.strictEqual(pain.ok, true);
assert.strictEqual(pain.totalAmount, 14850.4);

const camt = sepa.parseBankDocument(sepa.SAMPLE_FILES.camt053_de.content, "camt.xml");
assert.strictEqual(camt.ok, true);
assert.strictEqual(camt.balanceReconciled, true);

console.log("[PASS] sepa-iso20022-camt053-pain001-validator tests passed!");
