/**
 * 生成柜台二维码材料：
 *  1. src/generated/qr-codes.ts —— 目录页面内嵌的二维码（SVG data URL）与载荷；
 *  2. dispatch/<R1|R2>/ —— 服务车/柜台打印发行包（index.html + badge.png + legend.svg）；
 *  3. reports/qr-manifest.json —— 全部二维码载荷、入口路径与产物字节（验收据此逐入口走流程）。
 *
 * 二维码编码的是“版次入口 + 网点哈希深链”，例如
 *   R1 旧印出版：https://directory.example/R1/#/store/songqiao
 *   R2 根路径  ：https://directory.example/#/store/songqiao
 *   R2 前缀入口：https://directory.example/directory/#/store/songqiao
 */
import { mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import QRCode from "qrcode";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const origin = (process.env.QR_ORIGIN || "https://directory.example").replace(/\/+$/, "");

const outlets = JSON.parse(readFileSync(join(repoRoot, "data/outlets.json"), "utf8"));
const hoursTables = JSON.parse(readFileSync(join(repoRoot, "data/edition-hours.json"), "utf8"));

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const bytes = (buf) => (Buffer.isBuffer(buf) ? buf.length : Buffer.byteLength(buf));

/** 入口变体：key 与 App 运行时 detectEntryKind 的结果一致。 */
const ENTRY_VARIANTS = [
  { release: "R1", entryKind: "R1", entryPath: "/R1/" },
  { release: "R2", entryKind: "root", entryPath: "/" },
  { release: "R2", entryKind: "directory", entryPath: "/directory/" },
  { release: "R2", entryKind: "R2", entryPath: "/R2/" },
];

function payloadFor(variant, outletId) {
  const hash = outletId ? `#/store/${outletId}` : "";
  return `${origin}${variant.entryPath}${hash}`;
}

function pathFor(variant, outletId) {
  const hash = outletId ? `#/store/${outletId}` : "";
  return `${variant.entryPath}${hash}`;
}

async function qrSvgDataUrl(text) {
  const svg = await QRCode.toString(text, {
    type: "svg",
    errorCorrectionLevel: "M",
    margin: 1,
    width: 320,
    color: { dark: "#0f4d3c", light: "#ffffff" },
  });
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

async function qrPngBuffer(text, width = 320) {
  return QRCode.toBuffer(text, { type: "png", errorCorrectionLevel: "M", margin: 1, width });
}

const artifacts = [];
const codes = [];
const entries = { R1: [], R2: [] };
const files = [];

function trackFile(relPath, content) {
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
  const abs = join(repoRoot, relPath);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, buf);
  const record = { path: relPath, bytes: buf.length, sha256: sha256(buf) };
  files.push(record);
  return record;
}

// 1) 每个入口变体 × 每个网点的二维码（App 内嵌 SVG data URL）
for (const variant of ENTRY_VARIANTS) {
  for (const outlet of outlets) {
    const payload = payloadFor(variant, outlet.id);
    const key = `${variant.release}:${variant.entryKind}:${outlet.id}`;
    const svgDataUrl = await qrSvgDataUrl(payload);
    codes.push({ key, release: variant.release, entryKind: variant.entryKind, outletId: outlet.id, payload, svgDataUrl });
    artifacts.push({ key, payload, svgDataUrl });
    entries[variant.release].push({
      id: `${variant.release.toLowerCase()}-${variant.entryKind}-${outlet.id}`,
      release: variant.release,
      entryKind: variant.entryKind,
      outletId: outlet.id,
      path: pathFor(variant, outlet.id),
      payload,
      kind: "qr-deep",
    });
  }
  // 版次入口根二维码（无网点深链），对应柜台统一二维码
  const rootPayload = payloadFor(variant, null);
  const rootKey = `${variant.release}:${variant.entryKind}:root`;
  codes.push({ key: rootKey, release: variant.release, entryKind: variant.entryKind, outletId: null, payload: rootPayload, svgDataUrl: await qrSvgDataUrl(rootPayload) });
  entries[variant.release].push({
    id: `${variant.release.toLowerCase()}-${variant.entryKind}-root`,
    release: variant.release,
    entryKind: variant.entryKind,
    outletId: null,
    path: pathFor(variant, null),
    payload: rootPayload,
    kind: variant.entryKind === "R1" ? "old-qr-entry" : "public-entry",
  });
}

// 2) 按发行版生成 src/generated/qr-codes-r<x>.ts（每版构建只打包本版二维码）
mkdirSync(join(repoRoot, "src/generated"), { recursive: true });

function renderQrModule(release, releaseCodes) {
  return `// 本文件由 scripts/qr.mjs 自动生成，请勿手工编辑（${release} 专属二维码）。
// 二维码载荷与 reports/qr-manifest.json 一致；SVG 为内联 data URL，离线可用。

export interface QrCodeArtifact {
  key: string;
  release: "${release}";
  entryKind: "root" | "directory" | "R1" | "R2";
  outletId: string | null;
  payload: string;
  svgDataUrl: string;
}

export const QR_CODES: QrCodeArtifact[] = ${JSON.stringify(releaseCodes, null, 2)};

export const QR_BY_KEY: Record<string, QrCodeArtifact> = Object.fromEntries(
  QR_CODES.map((code) => [code.key, code]),
);
`;
}

for (const release of ["R1", "R2"]) {
  const releaseCodes = codes.filter((c) => c.release === release);
  trackFile(`src/generated/qr-codes-${release.toLowerCase()}.ts`, renderQrModule(release, releaseCodes));
}

// 3) 可打印发行包 dispatch/<release>/（服务车/柜台拿到的印刷包）
const legendSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120" role="img" aria-label="报到标记">
  <path fill="#176c54" d="M60 8 115 105H5z"/>
  <path fill="#fff" d="M54 42h12v26H54zm0 34h12v12H54z"/>
</svg>
`;

for (const release of ["R1", "R2"]) {
  const variant = ENTRY_VARIANTS.find((v) => v.release === release && v.entryKind === release);
  const songqiao = outlets.find((o) => o.id === "songqiao");
  const hours = hoursTables[release].stores.songqiao;
  const badgePayload = payloadFor(variant, null);
  const badgePng = await qrPngBuffer(badgePayload, 360);
  trackFile(`dispatch/${release}/badge.png`, badgePng);
  trackFile(`dispatch/${release}/legend.svg`, legendSvg);

  // 每个网点另出一张可打印二维码 SVG/PNG，供柜台自行张贴
  for (const outlet of outlets) {
    const payload = payloadFor(variant, outlet.id);
    const svg = await QRCode.toString(payload, { type: "svg", errorCorrectionLevel: "M", margin: 1, width: 320, color: { dark: "#0f4d3c" } });
    trackFile(`dispatch/${release}/qr-${outlet.id}.svg`, svg);
    trackFile(`dispatch/${release}/qr-${outlet.id}.png`, await qrPngBuffer(payload, 320));
  }

  const indexHtml = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>维修服务车交接包 · ${release}</title>
<style>
  body { font-family: "PingFang SC", "Microsoft YaHei", sans-serif; color: #1f2a2e; max-width: 720px; margin: 0 auto; padding: 24px; }
  @media print { .no-print { display: none; } }
  h1 { color: #0f4d3c; margin-bottom: 4px; }
  .hours { font-size: 22px; font-weight: 700; color: #176c54; }
  .meta { color: #5d6b70; }
  .badge { width: 180px; height: 180px; }
  .row { display: flex; flex-wrap: wrap; gap: 24px; align-items: center; margin-top: 16px; }
  .legend { width: 96px; height: 96px; }
  a { color: #0f4d3c; }
</style>
</head>
<body>
  <h1>${songqiao.name}（${release} 印刷版次）</h1>
  <p class="hours">接单时间：${hours.weekday}</p>
  <p class="meta">${songqiao.address} · 电话 ${songqiao.phone} · 版次 ${release}（${hoursTables[release].printedBatch}）</p>
  <div class="row">
    <a href="${badgePayload}"><img class="badge" alt="${release} 目录二维码" src="./badge.png" /></a>
    <div>
      <img class="legend" alt="维修报到图例" src="./legend.svg" />
      <p>扫码进入 ${release} 版网点目录<br />载荷：<code>${badgePayload}</code></p>
      <p class="no-print"><a href="../..">返回交付根目录说明</a></p>
    </div>
  </div>
  <p class="meta">本印刷包只含公开网点信息与二维码，不含源码与调试映射；值班维护资料按版次单独领用。</p>
</body>
</html>
`;
  trackFile(`dispatch/${release}/index.html`, indexHtml);
  trackFile(
    `dispatch/${release}/打印说明.txt`,
    [
      `维修网点打印发行包 ${release}`,
      `网点：${songqiao.name}`,
      `地址：${songqiao.address}`,
      `接单时间（印出版次）：${hours.weekday}`,
      `二维码入口：${badgePayload}`,
      "本包为公开印刷材料；报错查错所需的维护资料（sourcemap/源码/查错工具）不在本包内，由值班员按版次单独领用。",
      "",
    ].join("\n"),
  );
}

// 4) QR 清单（验收脚本用 path 拼本地 BASE 走真实浏览器流程）
mkdirSync(join(repoRoot, "reports"), { recursive: true });
const manifest = {
  origin,
  generatedAt: new Date().toISOString(),
  note: "path 为站点内路径（含哈希路由）；本地验收时与 ACCEPT_BASE_URL 拼接。",
  codes: codes.map(({ key, release, entryKind, outletId, payload }) => ({ key, release, entryKind, outletId, payload })),
  entries,
  files,
};
trackFile("reports/qr-manifest.json", JSON.stringify(manifest, null, 2));

// 清理可能残留的旧生成目录（qr-dist 等历史命名）
rmSync(join(repoRoot, "qr-dist"), { recursive: true, force: true });

const totalQrBytes = files.filter((f) => f.path.startsWith("dispatch/")).reduce((sum, f) => sum + f.bytes, 0);
console.log(`[qr] 生成 ${codes.length} 个二维码载荷、${entries.R1.length + entries.R2.length} 个验收入口；dispatch 材料 ${files.filter((f) => f.path.startsWith("dispatch/")).length} 个文件 / ${totalQrBytes} 字节`);
