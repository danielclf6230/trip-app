import assert from "node:assert/strict";
import test from "node:test";
import { paidTotals, receiptDetailsFromText } from "./receiptDetails.js";

test("suggests the actual total, including Japanese and European receipt formats", () => {
  assert.deepEqual(receiptDetailsFromText("Cafe\nSubtotal $190.12\nTotal $212.38\nCash tendered $250.00"),
    { title: "Cafe", amount: "212.38", currency: "" });
  assert.deepEqual(receiptDetailsFromText("ラーメン店\n小計 1,800円\n合計 1,980円"),
    { title: "ラーメン店", amount: "1980", currency: "JPY" });
  assert.equal(receiptDetailsFromText("Café\nGrand total\n1.234,56 EUR").amount, "1234.56");
  assert.equal(receiptDetailsFromText("Receipt\nInvoice 1995\n2027-01-22").amount, "");
});

test("groups amounts by payer and currency", () => {
  const values = [{ payerId: 1, payerName: "Lee", currency: "CAD", amount: 0.1 },
    { payerId: 1, payerName: "Lee", currency: "CAD", amount: 0.2 },
    { payerId: 1, payerName: "Lee", currency: "JPY", amount: 200 },
    { payerId: 2, payerName: "Sam", currency: "CAD", amount: 8 }];
  assert.deepEqual(paidTotals(values), [
    { payerName: "Lee", currency: "CAD", amount: 0.3 },
    { payerName: "Lee", currency: "JPY", amount: 200 },
    { payerName: "Sam", currency: "CAD", amount: 8 },
  ]);
});
