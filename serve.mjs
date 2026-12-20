// Petit serveur local pour tester l'appli sur le PC : node serve.mjs puis http://localhost:8090
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
const port = Number(process.env.PORT) || 8090;
const root = join(import.meta.dirname, "app");
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json" };
createServer(async (req, res) => {
  const p = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^[/\\]+/, "");
  const file = join(root, p || "index.html");
  if (!file.startsWith(root)) { res.writeHead(403).end(); return; }
  try { const b = await readFile(file); res.writeHead(200, { "content-type": (types[extname(file)] || "application/octet-stream") + "; charset=utf-8" }).end(b); }
  catch { res.writeHead(404).end("introuvable"); }
}).listen(port, () => console.log(`http://localhost:${port}`));
