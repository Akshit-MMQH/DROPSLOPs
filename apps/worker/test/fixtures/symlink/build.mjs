import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";

mkdirSync("dist");
writeFileSync("dist/index.html", "<h1>Links</h1>");
symlinkSync("/etc/passwd", "dist/passwd.txt");
