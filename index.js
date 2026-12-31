"use strict";

const validator = require("./iban_validator");
const parser = require("./sepa_parser");

module.exports = Object.assign({}, validator, parser);
