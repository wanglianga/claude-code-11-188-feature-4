#!/usr/bin/env node
/**
 * 单版维护包离线静态服务器（零依赖）。
 * 用法：node serve-pack.mjs [包目录，默认当前目录] [端口，默认 8811]
 * 柜台把领走的某一版资料解压后运行本脚本，浏览器打开提示地址即可离线查错。
 */
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, normalize, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(process.argv[2] || process.cwd());
const port = Number(process.argv[3] || process.env.PACK_PORT || 8811);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".gz": "application/gzip",
  ".tar": "application/tar",
};

function safePath(urlPath) {
  const decoded = decodeURIComponent(urlPath.split("?")[0]);
  const target = normalize(join(root, decoded));
  if (!target.startsWith(root)) return null;
  return target;
}

const server = createServer(async (req, res) => {
  try {
    let target = safePath(req.url || "/");
    if (!target) {
      res.writeHead(403);
      return res.end("Forbidden");
    }
    const st = existsSync(target) ? await stat(target) : null;
    if (st?.isDirectory()) target = join(target, "index.html");
    if (!existsSync(target)) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end("404 Not Found");
    }
    const data = await readFile(target);
    res.writeHead(200, {
      "Content-Type": MIME[extname(target)] || "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    });
    res.end(data);
  } catch (error) {
    res.writeHead(500);
    res.end(String(error?.message ?? error));
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`[serve-pack] 离线维护包目录: ${root}`);
  console.log(`[serve-pack] 请用浏览器打开: http://127.0.0.1:${port}/`);
});
