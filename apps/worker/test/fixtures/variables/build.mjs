// Puts one variable into a public file, like Vite does with VITE_ variables, and prints another.
import { mkdirSync, writeFileSync } from "node:fs";

mkdirSync("dist");
writeFileSync("dist/index.html", `<p>${process.env.VITE_ADDRESS}</p>`);
console.log(`token=${process.env.API_TOKEN}`);
console.log(`lines=${process.env.MULTILINE.split("\n").length}`);
