#!/usr/bin/env node
// Minimal zero-dependency static HTTP server for `grout/tess-out/web-host/`.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "../../tess-out/web-host");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

const portArgIdx = process.argv.indexOf("--port");
const port = portArgIdx >= 0 && process.argv[portArgIdx + 1]
  ? Number(process.argv[portArgIdx + 1])
  : Number(process.env.PORT || 8080);

if (!fs.existsSync(path.join(rootDir, "demo_mod.wasm"))) {
  console.error(`Missing ${path.join(rootDir, "demo_mod.wasm")}.`);
  console.error("Build first with: (cd grout && ../tess/tess-out/bin/tess build web-host --stdlib-root ../tess/std)");
  process.exit(1);
}

const server = http.createServer((req, res) => {
  const urlPath = (req.url || "/").split("?")[0];
  const rel = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
  const abs = path.resolve(rootDir, rel);
  if (!abs.startsWith(rootDir)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  fs.readFile(abs, (err, data) => {
    if (err) {
      res.writeHead(404);
      res.end(`Not found: ${rel}`);
      return;
    }
    const ext = path.extname(abs);
    res.writeHead(200, {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Cache-Control": "no-cache",
    });
    res.end(data);
  });
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Tess Grout WebGPU Host serving ${rootDir}`);
  console.log(`Open http://127.0.0.1:${port}/ in a WebGPU-capable browser`);
});
