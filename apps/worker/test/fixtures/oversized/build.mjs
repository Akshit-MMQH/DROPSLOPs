import { mkdirSync, writeFileSync } from "node:fs";

mkdirSync("dist");
writeFileSync("dist/index.html", "<h1>Big</h1>");
for (let i = 0; i < 4; i++) writeFileSync(`dist/${i}.bin`, Buffer.alloc(4 * 1024 * 1024));
