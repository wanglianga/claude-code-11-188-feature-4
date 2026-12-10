import { useEffect, useMemo, useRef, useState } from "react";
import {
  OUTLETS,
  RELEASE_IDS,
  buildFaultReceipt,
  buildQrUrl,
  byteLengthUtf8,
  detectEntryKind,
  getOutlet,
  parseHashRoute,
  serializeFaultReceipt,
  storeHash,
  type EntryKind,
  type FaultArea,
  type FaultReceipt,
  type PrivateFaultDetail,
  type ReleaseId,
} from "./catalog/query";
import { QR_BY_KEY } from "@qr-codes";

const RELEASE = (import.meta.env.VITE_RELEASE as ReleaseId | undefined) ?? "R2";
const DIAG_HOURS = new URLSearchParams(location.search).has("hoursError");
const DIAG_PRINT = new URLSearchParams(location.search).has("printError");

/**
 * 私有故障登记（仅当前浏览器内存）：
 * 维护员可通过 window.__REPAIR_PRIVATE_FAULTS__ 采集完整堆栈与入口路径做私有回查；
 * 它不会被复制进剪贴板、不会渲染到页面、更不会进入公开回执。
 * 门牌号不在采集范围内。
 */
const privateFaultRegistry: PrivateFaultDetail[] = [];
declare global {
  interface Window {
    __REPAIR_PRIVATE_FAULTS__?: PrivateFaultDetail[];
  }
}

interface FaultState {
  receipt: FaultReceipt;
  detail: PrivateFaultDetail;
  copied: boolean;
}

export function App() {
  const [hash, setHash] = useState(() => location.hash);
  const [doorplate, setDoorplate] = useState("");
  const [hoursText, setHoursText] = useState<string>();
  const [weekendText, setWeekendText] = useState<string>();
  const [printCaption, setPrintCaption] = useState<string>();
  // 同一会话的独立故障逐条保留，绝不合并；每条有独立 ticket 与序号。
  const [faults, setFaults] = useState<FaultState[]>([]);
  const sequenceRef = useRef(0);

  useEffect(() => {
    const onHashChange = () => setHash(location.hash);
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  useEffect(() => {
    window.__REPAIR_PRIVATE_FAULTS__ = privateFaultRegistry;
    return () => {
      delete window.__REPAIR_PRIVATE_FAULTS__;
    };
  }, []);

  const route = useMemo(() => parseHashRoute(hash), [hash]);
  const entryKind: EntryKind = detectEntryKind(location.pathname);
  const outlet = route.name === "store" ? getOutlet(route.outletId) : null;

  // 切换网点或返回目录时清空上一个网点的营业表/报错状态（历史故障仍留在会话登记里）。
  useEffect(() => {
    setHoursText(undefined);
    setWeekendText(undefined);
    setPrintCaption(undefined);
    setFaults([]);
  }, [hash]);

  function goCatalog() {
    location.hash = "";
  }

  /** 重开原网点：清掉故障面板，保留在当前网点页，居民可重新点开营业表/打印。 */
  function reopenOutlet() {
    setFaults([]);
    setHoursText(undefined);
    setWeekendText(undefined);
    setPrintCaption(undefined);
  }

  function reportFault(area: FaultArea, outletId: string, error: unknown) {
    const stack = error instanceof Error ? error.stack ?? error.message : String(error);
    const sequence = ++sequenceRef.current;
    // 公开回执：构造函数不接收门牌号、URL、堆栈，类型层面杜绝混入。
    const receipt = buildFaultReceipt({ release: RELEASE, entryKind, area, outletId, sequence });
    // 私有详情：仅内存登记，供维护员回查，不进入页面/剪贴板。
    const detail: PrivateFaultDetail = {
      ticket: receipt.ticket,
      release: RELEASE,
      entryKind,
      area,
      outletId,
      sequence,
      entryPath: location.pathname,
      reproFlag: area === "hours" ? "hoursError" : "printError",
      stack,
      capturedAt: receipt.at,
    };
    privateFaultRegistry.push(detail);
    setFaults((prev) => [{ receipt, detail, copied: false }, ...prev]);
    console.error(`[${RELEASE}] ${area} fault ticket=${receipt.ticket}`, stack);
  }

  async function openHours() {
    if (!outlet) return;
    try {
      const { weekdayHours, weekendHours } = await import("@release/hours");
      const text = weekdayHours(outlet.id, DIAG_HOURS);
      setHoursText(text);
      setWeekendText(weekendHours(outlet.id));
      setPrintCaption(undefined);
    } catch (error) {
      reportFault("hours", outlet.id, error);
    }
  }

  async function openPrint() {
    if (!outlet) return;
    try {
      const { printCaption: getCaption } = await import("./print/hours");
      const caption = getCaption(outlet.name, DIAG_PRINT);
      setPrintCaption(caption);
      setHoursText(undefined);
      setWeekendText(undefined);
    } catch (error) {
      reportFault("print", outlet.id, error);
    }
  }

  /** 复制单条回执；剪贴板权限受限时用临时 textarea 兜底，保证回执总能被复制。 */
  async function copyReceipt(ticket: string) {
    const target = privateFaultRegistry.find((d) => d.ticket === ticket);
    const state = faults.find((f) => f.receipt.ticket === ticket);
    if (!state) return;
    const value = serializeFaultReceipt(state.receipt);
    let ok = false;
    try {
      await navigator.clipboard.writeText(value);
      ok = true;
    } catch {
      try {
        const textarea = document.createElement("textarea");
        textarea.value = value;
        textarea.setAttribute("readonly", "");
        textarea.style.position = "fixed";
        textarea.style.opacity = "0";
        document.body.appendChild(textarea);
        textarea.select();
        ok = document.execCommand("copy");
        document.body.removeChild(textarea);
      } catch {
        ok = false;
      }
    }
    if (ok) {
      setFaults((prev) => prev.map((f) => (f.receipt.ticket === ticket ? { ...f, copied: true } : f)));
    }
    return target ? value : null;
  }

  const qrKey = outlet ? `${RELEASE}:${entryKind}:${outlet.id}` : null;
  const qr = qrKey ? QR_BY_KEY[qrKey] : undefined;
  const canonicalQrPath =
    entryKind === "directory" ? "/directory/" : entryKind === "R1" ? "/R1/" : entryKind === "R2" ? "/R2/" : "/";

  return (
    <main className="page" data-release-build={RELEASE}>
      <header className="site-header">
        <div className="brand">
          <p className="eyebrow">维修网点目录 · 柜台扫码查询接单时间</p>
          <h1>
            {outlet ? outlet.name : `${RELEASE === "R1" ? "旧版" : "当前版"}维修网点目录`}
          </h1>
        </div>
        <div className="badges">
          <span data-testid="release" className={`badge badge-release badge-${RELEASE.toLowerCase()}`}>
            发行版 {RELEASE}
          </span>
          <span data-testid="entry-kind" className="badge badge-entry">
            入口：{entryKind === "root" ? "根路径 /" : entryKind === "directory" ? "目录前缀 /directory/" : `版次入口 /${entryKind}/`}
          </span>
        </div>
      </header>

      {route.name === "catalog" && (
        <section data-testid="catalog" className="catalog">
          <p className="intro">
            本目录共 {OUTLETS.length} 个维修网点。选择网点查看地址与营业（接单）时间；
            旧柜台二维码对应 <strong>R1 印出版</strong>，根路径与 /directory/ 前缀服务 <strong>R2 当前版</strong>。
          </p>
          <ul className="outlet-list">
            {OUTLETS.map((item) => (
              <li key={item.id}>
                <a
                  className="outlet-card"
                  data-testid={`outlet-card-${item.id}`}
                  href={storeHash(item.id)}
                >
                  <span className="outlet-name">{item.name}</span>
                  <span className="outlet-address">{item.address}</span>
                  <span className="outlet-phone">{item.phone}</span>
                  <span className="outlet-go">查看地址与营业表 →</span>
                </a>
              </li>
            ))}
          </ul>
          <p className="edition-note" data-testid="edition-note">
            {RELEASE_IDS.map((id) => (
              <span key={id} className={`edition-chip edition-chip-${id.toLowerCase()}`}>
                {id}：{id === "R1" ? "印出时版次，时间冻结服务旧二维码" : "当前最新营业时间"}
              </span>
            ))}
          </p>
        </section>
      )}

      {route.name === "store" && outlet && (
        <section data-testid="store-detail" className="store-detail">
          <button type="button" className="btn btn-ghost" data-testid="back-catalog" onClick={goCatalog}>
            ← 返回目录
          </button>

          <div className="store-head">
            <div>
              <h2 data-testid="store-name">{outlet.name}</h2>
              <p className="address-line">
                地址：<span data-testid="address">{outlet.address}</span>
              </p>
              <p className="phone-line">电话：{outlet.phone}</p>
              <p className="counter-line">柜台：{outlet.counter}</p>
              <label className="doorplate">
                附近门牌（合成复验用，仅留在本页、不进入故障回执）：
                <input
                  data-testid="doorplate"
                  value={doorplate}
                  placeholder="例如：松桥路 21 号"
                  onChange={(event) => setDoorplate(event.target.value)}
                />
              </label>
            </div>
            <div className="qr-box">
              {qr ? (
                <>
                  <img data-testid="qr-img" className="qr-img" src={qr.svgDataUrl} alt={`${outlet.name}二维码`} width={148} height={148} />
                  <p className="qr-caption">柜台二维码（{RELEASE} 版）</p>
                  <p data-testid="qr-url" className="qr-url">{qr.payload}</p>
                </>
              ) : (
                <p className="qr-caption">二维码载荷：{buildQrUrl(location.origin, canonicalQrPath, outlet.id)}</p>
              )}
            </div>
          </div>

          <div className="actions">
            <button type="button" className="btn btn-primary" data-testid="open-hours" onClick={() => void openHours()}>
              查看营业时间（接单时间）
            </button>
            <button type="button" className="btn" data-testid="open-print" onClick={() => void openPrint()}>
              打开柜台打印
            </button>
          </div>

          {hoursText && (
            <div className="result result-hours" aria-live="polite">
              <p role="status" data-testid="hours-status" className="hours-text">
                {outlet.name} · 工作日接单时间：{hoursText}
              </p>
              {weekendText && <p className="weekend-text">周末：{weekendText}</p>}
              <p className="hours-edition">本表来自发行版 {RELEASE} 的专属营业表。</p>
            </div>
          )}
          {printCaption && (
            <p role="status" data-testid="print-status" className="result result-print">
              可打印：{printCaption}
            </p>
          )}

          {faults.length > 0 && (
            <div className="fault-panel" data-testid="fault-panel" role="alert">
              <p className="fault-title">资料暂时无法打开（发行版 {faults[0].receipt.rel}）。</p>
              <p className="fault-hint">
                下列每条故障回执都可预览、复制后交柜台或转发社区群；回执只含版次、入口种类、网点与工单编号，
                不含门牌号、查询地址与内部源码信息，每条不超过 512 字节。连续发生的故障逐条分列、不会合并。
              </p>
              <div className="fault-actions">
                <button type="button" className="btn btn-ghost" data-testid="fault-back-list" onClick={goCatalog}>
                  返回营业列表
                </button>
                <button type="button" className="btn btn-ghost" data-testid="fault-reopen" onClick={reopenOutlet}>
                  重开原网点
                </button>
              </div>
              <ul className="fault-list">
                {faults.map((fault) => {
                  const text = serializeFaultReceipt(fault.receipt);
                  return (
                    <li key={fault.receipt.ticket} className="fault-item" data-testid="fault-item">
                      <div className="fault-item-head">
                        <span className="fault-ticket" data-testid="fault-ticket">工单号 {fault.receipt.ticket}（第 {fault.receipt.n} 条）</span>
                        <span className="fault-meta">
                          {fault.receipt.rel} · 入口 {fault.receipt.ent} · {fault.receipt.area === "hours" ? "营业表" : "柜台打印"} ·{" "}
                          {byteLengthUtf8(text)} B
                        </span>
                      </div>
                      <output aria-label="故障回执" data-testid="fault-receipt" className="receipt-output">
                        {text}
                      </output>
                      <div className="fault-item-actions">
                        <button
                          type="button"
                          className="btn btn-danger"
                          data-testid="copy-receipt"
                          data-ticket={fault.receipt.ticket}
                          onClick={() => void copyReceipt(fault.receipt.ticket)}
                        >
                          复制故障回执
                        </button>
                        {fault.copied && (
                          <span className="copied-tip" data-testid="copied-tip" data-ticket={fault.receipt.ticket}>
                            已复制到剪贴板
                          </span>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          <p className="diag-hint">
            值班演练入口：在本页网址后附加 <code>?hoursError=1</code> 可生成带 {RELEASE} 标识的营业表报错；
            附加 <code>?printError=1</code> 可生成共享打印模块报错（模拟一次文件加载失败）。
          </p>
        </section>
      )}

      <footer className="site-footer">
        <span>维修网点目录 · 静态发布可重建 · 两版资料分版维护 · 公开回执零私有字段</span>
      </footer>
    </main>
  );
}
