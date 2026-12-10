/**
 * 总部/值班一体化服务器（零依赖 Node http）：
 *   /                 -> site/            公开静态发布（R1/R2 全部居民入口，不含源码与 map）
 *   /duty/            -> duty-dist/        值班台界面（登录页本身公开，数据 API 需登录）
 *   /maintenance/     -> maintenance/      两版调试维护资料（必须登录，匿名 401）
 *   /packs/           -> packs/            可领走的单版离线包（必须登录）
 *   /api/login|logout|session|state|sample-errors|lookup|accept
 *
 * 测试账号由环境变量 DUTY_USER/DUTY_PASS 覆盖，默认 duty / duty123（README 已列明）。
 */
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, normalize, extname, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { spawn } from "node:child_process";
import { evaluateAtHeadquarters, resolveAgainstHeadquarters } from "./pack-io.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const HOST = process.env.HOST || "127.0.0.1";
const PORT = Number(process.env.PORT || 8080);
const DUTY_USER = process.env.DUTY_USER || "duty";
const DUTY_PASS = process.env.DUTY_PASS || "duty123";

const SITE_DIR = join(repoRoot, "site");
const DUTY_DIR = join(repoRoot, "duty-dist");
const MAINT_DIR = join(repoRoot, "maintenance");
const PACKS_DIR = join(repoRoot, "packs");
const REPORTS_DIR = join(repoRoot, "reports");

const sessions = new Map(); // token -> { user, createdAt }

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".tar": "application/x-tar",
  ".gz": "application/gzip",
  ".ico": "image/x-icon",
};

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "SAMEORIGIN",
  "Referrer-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'",
};

function sendJson(res, status, body, headers = {}) {
  const data = JSON.stringify(body);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", ...SECURITY_HEADERS, ...headers });
  res.end(data);
}

function readBody(req, limit = 2_000_000) {
  return new Promise((resolveBody, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) return resolveBody({});
      try {
        resolveBody(JSON.parse(raw));
      } catch {
        reject(new Error("invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function parseCookies(req) {
  const header = req.headers.cookie || "";
  const cookies = {};
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) cookies[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return cookies;
}

function currentUser(req) {
  const token = parseCookies(req).duty_session;
  if (!token) return null;
  const session = sessions.get(token);
  return session ? session.user : null;
}

function timingSafeEqualStr(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function safeJoin(rootDir, urlPath) {
  const decoded = decodeURIComponent(urlPath.split("?")[0]);
  const target = normalize(join(rootDir, decoded));
  const root = normalize(rootDir);
  if (target !== root && !target.startsWith(root + "/")) return null;
  return target;
}

async function serveStatic(req, res, rootDir, urlPath, { indexFallback = true } = {}) {
  let target = safeJoin(rootDir, urlPath);
  if (!target) {
    res.writeHead(403, SECURITY_HEADERS);
    return res.end("Forbidden");
  }
  let st;
  try {
    st = await stat(target);
  } catch {
    st = null;
  }
  if (st?.isDirectory()) {
    target = join(target, "index.html");
  } else if (!st && indexFallback) {
    // 目录型入口（如 /duty）回退到 index.html
    const idx = join(target, "index.html");
    if (existsSync(idx)) target = idx;
  }
  if (!existsSync(target)) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8", ...SECURITY_HEADERS });
    return res.end("404 Not Found");
  }
  const data = await readFile(target);
  res.writeHead(200, {
    "Content-Type": MIME[extname(target)] || "application/octet-stream",
    "Cache-Control": target.endsWith(".html") ? "no-cache" : "public, max-age=3600",
    ...SECURITY_HEADERS,
  });
  res.end(data);
}

function readReportJson(name) {
  const p = join(REPORTS_DIR, name);
  if (!existsSync(p)) return null;
  return JSON.parse(readFileSync(p, "utf8"));
}

function runAcceptance() {
  return new Promise((resolvePromise) => {
    const baseUrl = `http://127.0.0.1:${PORT}`;
    const child = spawn(process.execPath, [join(repoRoot, "scripts/acceptance.mjs"), "--base", baseUrl], {
      cwd: repoRoot,
      env: { ...process.env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let log = "";
    const append = (chunk) => {
      log += chunk.toString();
      if (log.length > 200_000) log = log.slice(-200_000);
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolvePromise({ code: null, log: log + "\n[server] 验收超时（300s）" });
    }, 300_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolvePromise({ code, log });
    });
  });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const pathname = url.pathname;
  const method = req.method || "GET";

  try {
    if (pathname === "/healthz") {
      return sendJson(res, 200, { ok: true, service: "repair-directory-duty-server", time: new Date().toISOString() });
    }

    // ---- 认证 API ----
    if (pathname === "/api/login" && method === "POST") {
      const body = await readBody(req);
      if (timingSafeEqualStr(body.username ?? "", DUTY_USER) && timingSafeEqualStr(body.password ?? "", DUTY_PASS)) {
        const token = randomBytes(24).toString("hex");
        sessions.set(token, { user: body.username, createdAt: Date.now() });
        return sendJson(res, 200, { ok: true, user: body.username }, {
          "Set-Cookie": `duty_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=43200`,
        });
      }
      return sendJson(res, 401, { ok: false, error: "账号或密码错误（测试账号 duty / duty123）" });
    }

    if (pathname === "/api/logout" && method === "POST") {
      const token = parseCookies(req).duty_session;
      if (token) sessions.delete(token);
      return sendJson(res, 200, { ok: true }, { "Set-Cookie": "duty_session=; Path=/; Max-Age=0" });
    }

    if (pathname === "/api/session") {
      const user = currentUser(req);
      return sendJson(res, 200, { authenticated: Boolean(user), user });
    }

    // 以下 API 与维护资料需要值班登录
    const protectedApi = pathname.startsWith("/api/") && pathname !== "/api/login" && pathname !== "/api/session";
    const protectedStatic = pathname.startsWith("/maintenance/") || pathname.startsWith("/packs/");
    if ((protectedApi || protectedStatic) && !currentUser(req)) {
      return sendJson(res, 401, { ok: false, error: "需要值班员登录（duty / duty123）" });
    }

    if (pathname === "/api/state" && method === "GET") {
      return sendJson(res, 200, {
        report: readReportJson("acceptance-report.json"),
        materials: readReportJson("material-bytes.json"),
        shift: readReportJson("shift-drill.json"),
        correction: readReportJson("correction-r1.json"),
        finalPack: readReportJson("final-pack-artifacts.json"),
        packBuild: readReportJson("pack-build.json"),
        shiftAccounting: readReportJson("shift-pack-accounting.json"),
      });
    }

    if (pathname === "/api/public-receipts" && method === "GET") {
      const path = join(REPORTS_DIR, "errors/public-receipts.json");
      if (!existsSync(path)) return sendJson(res, 200, { receipts: [] });
      return sendJson(res, 200, JSON.parse(readFileSync(path, "utf8")));
    }

    if (pathname === "/api/lookup-batch" && method === "POST") {
      const body = await readBody(req);
      if (!Array.isArray(body.texts) || !body.texts.every((t) => typeof t === "string")) {
        return sendJson(res, 400, { ok: false, error: "缺少 texts 数组" });
      }
      const verdicts = await evaluateAtHeadquarters(MAINT_DIR, body.texts);
      return sendJson(res, 200, { ok: true, verdicts });
    }

    if (pathname === "/api/lookup" && method === "POST") {
      const body = await readBody(req);
      if (!body.text || typeof body.text !== "string") return sendJson(res, 400, { ok: false, error: "缺少 text" });
      // 私有堆栈回查通道（维护员输入私有工单文本；公开回执请走 /api/lookup-batch）。
      const result = await resolveAgainstHeadquarters(MAINT_DIR, body.text);
      return sendJson(res, 200, { ok: true, result });
    }

    if (pathname === "/api/accept" && method === "POST") {
      const { code, log } = await runAcceptance();
      const report = readReportJson("acceptance-report.json");
      return sendJson(res, code === 0 ? 200 : 500, { ok: code === 0, code, log, report });
    }

    // ---- 受保护静态资料 ----
    if (pathname.startsWith("/maintenance/")) {
      return serveStatic(req, res, MAINT_DIR, pathname.slice("/maintenance".length) || "/");
    }
    if (pathname.startsWith("/packs/")) {
      return serveStatic(req, res, PACKS_DIR, pathname.slice("/packs".length) || "/");
    }

    // ---- 值班台界面（界面本身不含密钥/映射；数据走鉴权 API）----
    if (pathname === "/duty" || pathname.startsWith("/duty/")) {
      const sub = pathname === "/duty" ? "/index.html" : pathname.slice("/duty".length);
      return serveStatic(req, res, DUTY_DIR, sub);
    }

    // ---- 公开站点（根路径与所有版次/前缀入口）----
    // 目录无尾斜杠时补斜杠，保证相对资源路径解析正确
    const dirRedirects = ["/directory", "/R1", "/R2"];
    if (dirRedirects.includes(pathname)) {
      res.writeHead(301, { Location: `${pathname}/`, ...SECURITY_HEADERS });
      return res.end();
    }
    return serveStatic(req, res, SITE_DIR, pathname);
  } catch (error) {
    return sendJson(res, 500, { ok: false, error: String(error?.stack ?? error) });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[server] 维修网点目录服务器已启动: http://${HOST}:${PORT}/`);
  console.log(`[server] 居民入口: / （R2 当前版）  /directory/ （前缀入口）  /R1/ （旧二维码）  /R2/ （当前版次）`);
  console.log(`[server] 值班台: http://127.0.0.1:${PORT}/duty/  测试账号 ${DUTY_USER} / ${DUTY_PASS}`);
  console.log(`[server] 维护资料 /maintenance/ 与 /packs/ 需登录；公开站点根目录 ${relative(repoRoot, SITE_DIR)}`);
});
