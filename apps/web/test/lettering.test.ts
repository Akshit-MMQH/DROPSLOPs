import assert from "node:assert/strict";
import { test } from "node:test";
import { noiseFor, parseLine, widthOf } from "../src/lettering.ts";

test("reads the key words of a headline", () => {
  assert.deepEqual(parseLine("Drop a *repo*"), [
    { text: "Drop a ", bold: false },
    { text: "repo", bold: true },
  ]);
  assert.deepEqual(parseLine("*Yours.*"), [{ text: "Yours.", bold: true }]);
  assert.deepEqual(parseLine("plain"), [{ text: "plain", bold: false }]);
});

test("knows how wide a headline is", () => {
  // Measured in Chrome: 1478 pixels at a font size of 160.
  const measured = 1478 / 160;
  const width = widthOf(parseLine("Get a *live site.*"));
  assert.ok(width >= measured && width < measured * 1.03, `${width} for ${measured}`);
  assert.equal(widthOf(parseLine("abc")), widthOf(parseLine("ABC")));
  assert.ok(widthOf(parseLine("*W*")) > widthOf(parseLine("*I*")) * 3);
  assert.equal(widthOf([]), 0);
});

test("scrambles a letter with others of about the same width", () => {
  for (const letter of "abcdefghijklmnopqrstuvwxyz0123456789.-") {
    for (const bold of [true, false]) {
      const width = widthOf([{ text: letter, bold }]);
      for (let seed = 0; seed < 7; seed++) {
        const noise = noiseFor(letter, bold, seed);
        assert.notEqual(noise, letter.toUpperCase());
        assert.notEqual(noise, noiseFor(letter, bold, seed + 1));
        assert.ok(Math.abs(widthOf([{ text: noise, bold: false }]) - width) < 0.3, `${noise} for ${letter}`);
      }
    }
  }
});
