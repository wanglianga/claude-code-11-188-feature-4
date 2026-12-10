/**
 * 验收最后一环：真实浏览器登录总部值班台，打开“授权与资料量”页，
 * 断言授权对账、三态演练与计量报告均已渲染；并在离线查错页验证总部批次评估全部可定位。
 * 用法：node scripts/check-duty-materials.mjs --base http://127.0.0.1:8137
 */
import { launchBrowser } from "./browser.mjs";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function parseBase() {
  const i = process.argv.indexOf("--base");
  return (i >= 0 ? process.argv[i + 1] : process.env.ACCEPT_BASE_URL || "http://127.0.0.1:8080").replace(/\/+$/, "");
}
const BASE = parseBase();
const DUTY_USER = process.env.DUTY_USER || "duty";
const DUTY_PASS = process.env.DUTY_PASS || "duty123";

function startPackServer(packDir, port) {
  return spawn(process.execPath, [join(repoRoot, "scripts/serve-pack.mjs"), packDir, String(port)], {
    cwd: repoRoot,
    stdio: ["ignore", "pipe", "pipe"],
  });
}
async function waitHttp(url, ms = 8000) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    try { const r = await fetch(url); if (r.ok || r.status === 404) return true; } catch { /* wait */ }
    await sleep(200);
  }
  return false;
}

const browser = await launchBrowser();
const failures = [];
try {
  const page = await browser.newPage();
  await page.goto(`${BASE}/duty/`, { waitUntil: "networkidle" });
  await page.waitForSelector("[data-testid=duty-login]", { timeout: 10_000 });
  await page.fill("[data-testid=login-user]", DUTY_USER);
  await page.fill("[data-testid=login-pass]", DUTY_PASS);
  await page.click("[data-testid=login-submit]");
  await page.waitForSelector("[data-testid=duty-app]", { timeout: 15_000 });

  // 离线查错页：填充批次 → 总部全量应全部可定位
  await page.waitForSelector("[data-testid=fill-batch]", { timeout: 10_000 });
  await page.click("[data-testid=fill-batch]");
  await page.click("[data-testid=lookup-run]");
  await page.waitForSelector("[data-testid=verdict-row]", { timeout: 15_000 });
  const summary = await page.textContent("[data-testid=verdict-summary]");
  const locatable = await page.locator("[data-state=locatable]").count();
  console.log(`[duty-materials] 总部批次评估：${summary?.trim()}`);
  if (locatable !== 7) failures.push(`总部全量模式应 7 条全部可定位，实际 ${locatable}`);

  // 授权与资料量页
  await page.click("[data-testid=tab-materials]");
  await page.waitForSelector(".materials-report", { timeout: 15_000 });
  const text = await page.textContent(".materials-report");
  const assertions = [
    ["两班两机授权包对账", text.includes("两班两机授权包对账") && text.includes("counter-A-shift1") && text.includes("counter-B-shift2")],
    ["分版母包计量", text.includes("分版母包 · R1") && text.includes("分版母包 · R2")],
    ["R1 更正补领沿用", text.includes("旧版 R1 单网点更正") && text.includes("青石桥")],
    ["两机一致性演练", text.includes("两机同批回执结论一致性演练")],
  ];
  for (const [name, ok] of assertions) {
    console.log(`[duty-materials] ${ok ? "PASS" : "FAIL"} ${name}`);
    if (!ok) failures.push(name);
  }
  await page.close();

  // 柜台次班授权包（电脑 A）：断网页面三态必须齐全
  const packDir = join(repoRoot, "packs/counter-A-shift2");
  if (existsSync(packDir)) {
    const server = startPackServer(packDir, 8822);
    if (await waitHttp("http://127.0.0.1:8822/")) {
      const p2 = await browser.newPage();
      await p2.goto("http://127.0.0.1:8822/", { waitUntil: "networkidle", timeout: 20_000 });
      await p2.waitForSelector("[data-testid=duty-app]", { timeout: 10_000 });
      const mode = await p2.textContent("[data-testid=duty-mode]");
      await p2.waitForSelector("[data-testid=fill-batch]", { timeout: 10_000 });
      await p2.click("[data-testid=fill-batch]");
      await p2.click("[data-testid=lookup-run]");
      await p2.waitForSelector("[data-testid=verdict-row]", { timeout: 15_000 });
      const unauth = await p2.locator("[data-state=unauthorized]").count();
      const missing = await p2.locator("[data-state=missing-materials]").count();
      const located = await p2.locator("[data-state=locatable]").count();
      const ok = unauth >= 2 && missing >= 1 && located >= 3 && mode.includes("离线授权包");
      console.log(`[duty-materials] 柜台 A 次班三态：可定位 ${located} / 缺资料 ${missing} / 未授权 ${unauth}（${ok ? "PASS" : "FAIL"}）`);
      if (!ok) failures.push("柜台 A 次班三态不齐全或模式识别失败");
      await p2.close();
      server.kill("SIGTERM");
    } else {
      failures.push("柜台授权包离线服务器未启动");
      server.kill("SIGKILL");
    }
  } else {
    failures.push("缺少 packs/counter-A-shift2（issue-packs 未执行？）");
  }
} catch (error) {
  failures.push(`异常：${error.stack ?? error}`);
  console.error(error);
} finally {
  await browser.close();
}
if (failures.length) {
  console.error("[duty-materials] 失败：", failures);
  process.exit(1);
}
console.log("[duty-materials] 全部通过");
