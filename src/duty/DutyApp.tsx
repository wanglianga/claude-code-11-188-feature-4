import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  createMapIndex,
  evaluateBatch,
  detectReleaseInText,
  type MapEntry,
} from "./lookup-bridge";

/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyRecord = Record<string, any>;

interface PackManifest extends AnyRecord {
  pack: string;
  release?: "R1" | "R2";
  machine?: string;
  shiftId?: string;
  chunks?: Array<{ kind: string; module?: string; mapFile: string; jsChunk?: string }>;
  mapFiles?: string[];
  ticketFiles?: string[];
}

type Mode =
  | { kind: "detecting" }
  | { kind: "hq"; authenticated: boolean; user: string | null }
  | { kind: "pack"; manifest: PackManifest };

type Tab = "lookup" | "acceptance" | "materials";

interface Verdict {
  state: "locatable" | "missing-materials" | "unauthorized" | "invalid-receipt";
  receipt: AnyRecord | null;
  scope: string | null;
  authorized: boolean;
  reason: string;
  lookup?: AnyRecord | null;
}

async function fetchJson(url: string, init?: RequestInit): Promise<{ ok: boolean; status: number; data: any }> {
  try {
    const res = await fetch(url, { credentials: "same-origin", ...init });
    let data: any = null;
    const text = await res.text();
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { raw: text };
      }
    }
    return { ok: res.ok, status: res.status, data };
  } catch (error) {
    return { ok: false, status: 0, data: { error: String((error as Error)?.message ?? error) } };
  }
}

function formatBytes(bytes: number | undefined | null): string {
  if (bytes == null || Number.isNaN(bytes)) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

/** 把粘贴内容拆成若干条回执文本（支持单条、JSONL、{receipts:[{text}]} 三种形态）。 */
function splitReceiptTexts(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed?.receipts)) {
      return parsed.receipts.map((r: any) => (typeof r === "string" ? r : r.text ?? JSON.stringify(r))).filter(Boolean);
    }
    if (Array.isArray(parsed)) return parsed.map((r: any) => (typeof r === "string" ? r : JSON.stringify(r)));
    return [trimmed];
  } catch {
    // JSONL：每行一个回执
    return trimmed.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith("{"));
  }
}

export function DutyApp() {
  const [mode, setMode] = useState<Mode>({ kind: "detecting" });
  const [tab, setTab] = useState<Tab>("lookup");

  const [input, setInput] = useState("");
  const [verdicts, setVerdicts] = useState<Verdict[]>([]);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [looking, setLooking] = useState(false);
  const [authDoc, setAuthDoc] = useState<AnyRecord | null>(null);

  const [loginUser, setLoginUser] = useState("duty");
  const [loginPass, setLoginPass] = useState("");
  const [loginError, setLoginError] = useState<string | null>(null);
  const [loggingIn, setLoggingIn] = useState(false);

  const [state, setState] = useState<{
    report?: AnyRecord;
    materials?: AnyRecord;
    shift?: AnyRecord;
    correction?: AnyRecord;
    finalPack?: AnyRecord;
    shiftAccounting?: AnyRecord;
  }>({});
  const [runningAccept, setRunningAccept] = useState(false);
  const [acceptLog, setAcceptLog] = useState<string>("");

  useEffect(() => {
    (async () => {
      const probe = await fetchJson("./pack-manifest.json");
      if (probe.ok && probe.data?.pack) {
        setMode({ kind: "pack", manifest: probe.data as PackManifest });
        const auth = await fetchJson("./authorization/current.json");
        if (auth.ok) setAuthDoc(auth.data);
      } else {
        const session = await fetchJson("/api/session");
        setMode({
          kind: "hq",
          authenticated: Boolean(session.data?.authenticated),
          user: session.data?.user ?? null,
        });
      }
    })();
  }, []);

  const isPack = mode.kind === "pack";

  const loadState = useCallback(async () => {
    if (mode.kind === "hq" && mode.authenticated) {
      const res = await fetchJson("/api/state");
      if (res.ok) setState(res.data ?? {});
      if (res.status === 401) setMode({ kind: "hq", authenticated: false, user: null });
    } else if (mode.kind === "pack") {
      const [report, materials, shift, correction, finalPack, accounting] = await Promise.all([
        fetchJson("./acceptance-report.json"),
        fetchJson("./material-bytes.json"),
        fetchJson("./shift-drill.json"),
        fetchJson("./correction-r1.json"),
        fetchJson("./final-pack-artifacts.json"),
        fetchJson("./shift-pack-accounting.json"),
      ]);
      setState({
        report: report.ok ? report.data : undefined,
        materials: materials.ok ? materials.data : undefined,
        shift: shift.ok ? shift.data : undefined,
        correction: correction.ok ? correction.data : undefined,
        finalPack: finalPack.ok ? finalPack.data : undefined,
        shiftAccounting: accounting.ok ? accounting.data : undefined,
      });
    }
  }, [mode]);

  useEffect(() => {
    if (tab === "acceptance" || tab === "materials") void loadState();
  }, [tab, loadState]);

  async function doLogin(event: FormEvent) {
    event.preventDefault();
    setLoginError(null);
    setLoggingIn(true);
    const res = await fetchJson("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: loginUser, password: loginPass }),
    });
    setLoggingIn(false);
    if (res.ok && res.data?.ok) {
      setMode({ kind: "hq", authenticated: true, user: res.data.user ?? loginUser });
    } else {
      setLoginError(res.data?.error ?? "登录失败，请检查值班账号");
    }
  }

  async function doLogout() {
    await fetchJson("/api/logout", { method: "POST" });
    setMode({ kind: "hq", authenticated: false, user: null });
  }

  async function fillBatch() {
    if (mode.kind === "pack") {
      const res = await fetchJson("./receipts/public-receipts.json");
      if (res.ok && Array.isArray(res.data?.receipts)) {
        setInput(JSON.stringify(res.data, null, 2));
      }
    } else if (mode.kind === "hq") {
      const res = await fetchJson("/api/public-receipts");
      if (res.ok && Array.isArray(res.data?.receipts)) {
        setInput(JSON.stringify(res.data, null, 2));
      }
    }
    setVerdicts([]);
    setLookupError(null);
  }

  async function runLookup() {
    setLooking(true);
    setLookupError(null);
    setVerdicts([]);
    try {
      const texts = splitReceiptTexts(input);
      if (!texts.length) {
        setLookupError("请粘贴一条或多条公开故障回执（单条 JSON、JSONL 或批次文档均可）。");
        setLooking(false);
        return;
      }
      if (mode.kind === "hq") {
        const res = await fetchJson("/api/lookup-batch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ texts }),
        });
        if (res.status === 401) {
          setMode({ kind: "hq", authenticated: false, user: null });
          setLookupError("登录已过期，请重新登录");
          return;
        }
        if (!res.ok) {
          setLookupError(res.data?.error ?? "服务端查错失败");
          return;
        }
        setVerdicts(res.data.verdicts as Verdict[]);
      } else if (mode.kind === "pack") {
        const manifest = mode.manifest;
        // 1) 授权清单（唯一闸门）
        const auth = authDoc ?? { grants: [], revoked: [] };
        // 2) 私有工单索引
        const ticketIndex = new Map<string, AnyRecord>();
        const indexRes = await fetchJson("./tickets/index.json");
        const ticketIds: string[] = indexRes.ok ? indexRes.data : [];
        for (const id of ticketIds) {
          const r = await fetchJson(`./tickets/${id}.json`);
          if (r.ok && r.data?.ticket) ticketIndex.set(r.data.ticket, r.data);
        }
        // 3) sourcemap 索引（兼容柜台包 mapFiles 与母包 chunks[].mapFile）
        const mapFiles: string[] = manifest.mapFiles ?? manifest.chunks?.map((c) => c.mapFile) ?? [];
        const entries: MapEntry[] = [];
        for (const mapFile of mapFiles) {
          const mapRes = await fetchJson(`./${mapFile}`);
          if (mapRes.ok && mapRes.data) {
            const name = mapFile.split("/").pop() ?? mapFile;
            entries.push({ mapFileName: name, chunkFile: mapRes.data.file ?? name.replace(/\.map$/, ""), map: mapRes.data });
          }
        }
        const mapIndex = await createMapIndex(entries);
        const result = evaluateBatch(texts, {
          authDoc: auth,
          ticketIndex,
          mapIndex,
          packReleases: manifest.release ? [manifest.release] : [],
        });
        setVerdicts(result as Verdict[]);
      }
    } catch (error) {
      setLookupError(String((error as Error)?.stack ?? error));
    } finally {
      setLooking(false);
    }
  }

  const detectedReleases = useMemo(() => {
    const set = new Set<string>();
    for (const text of splitReceiptTexts(input)) {
      const rel = detectReleaseInText(text);
      if (rel) set.add(rel);
    }
    return [...set];
  }, [input]);

  if (mode.kind === "detecting") {
    return <div className="duty-loading">正在识别值班台运行模式…</div>;
  }

  if (mode.kind === "hq" && !mode.authenticated) {
    return (
      <main className="duty-page login-page">
        <form className="login-card" data-testid="duty-login" onSubmit={doLogin}>
          <h1>维修网点值班台</h1>
          <p className="login-sub">发布验收 · 回执三态离线查错（总部入口）</p>
          <label>
            值班账号
            <input data-testid="login-user" value={loginUser} onChange={(e) => setLoginUser(e.target.value)} autoComplete="username" />
          </label>
          <label>
            密码
            <input data-testid="login-pass" type="password" value={loginPass} onChange={(e) => setLoginPass(e.target.value)} autoComplete="current-password" />
          </label>
          {loginError && <p className="login-error" data-testid="login-error">{loginError}</p>}
          <button className="duty-btn duty-btn-primary" data-testid="login-submit" type="submit" disabled={loggingIn}>
            {loggingIn ? "登录中…" : "登录"}
          </button>
          <p className="login-hint">演示测试账号：duty / duty123（由 Docker 或服务器环境变量覆盖）</p>
        </form>
      </main>
    );
  }

  const report = state.report;
  const materials = state.materials;
  const modeLabel = isPack
    ? `离线授权包 · ${(mode as { manifest: PackManifest }).manifest.machine ?? (mode as { manifest: PackManifest }).manifest.release} · ${(mode as { manifest: PackManifest }).manifest.shiftId ?? authDoc?.shiftId ?? "未知班次"}`
    : `总部在线 · ${(mode as { kind: "hq"; user: string | null }).user}`;

  const stateCount = (s: string) => verdicts.filter((v) => v.state === s).length;

  return (
    <main className="duty-page" data-testid="duty-app">
      <header className="duty-header">
        <div>
          <h1>维修网点值班台</h1>
          <p className="duty-sub">公开故障回执三态判定 · 授权闸门 · 私有资料离线定位</p>
        </div>
        <div className="duty-header-right">
          <span className={`mode-badge ${isPack ? "mode-pack" : "mode-hq"}`} data-testid="duty-mode">
            {modeLabel}
          </span>
          {mode.kind === "hq" && (
            <button className="duty-btn duty-btn-ghost" onClick={doLogout}>退出</button>
          )}
        </div>
      </header>

      <nav className="duty-tabs">
        <button className={tab === "lookup" ? "tab active" : "tab"} data-testid="tab-lookup" onClick={() => setTab("lookup")}>
          离线查错
        </button>
        <button className={tab === "acceptance" ? "tab active" : "tab"} data-testid="tab-acceptance" onClick={() => setTab("acceptance")}>
          发布验收记录
        </button>
        <button className={tab === "materials" ? "tab active" : "tab"} data-testid="tab-materials" onClick={() => setTab("materials")}>
          授权与资料量
        </button>
      </nav>

      {tab === "lookup" && (
        <section className="duty-panel">
          <div className="lookup-toolbar">
            <div className="sample-buttons">
              <button type="button" className="duty-btn duty-btn-ghost" data-testid="fill-batch" onClick={() => void fillBatch()}>
                填充本批次公开回执（7 条）
              </button>
              {detectedReleases.length > 0 && (
                <span className="detected">识别到版次：<strong>{detectedReleases.join("、")}</strong></span>
              )}
            </div>
            {isPack && authDoc && (
              <div className="auth-box" data-testid="auth-box">
                当前班次 <strong>{authDoc.shiftId}</strong>（{authDoc.label}）：
                授权 {(authDoc.grants ?? []).length} 项、撤权 {(authDoc.revoked ?? []).length} 项
              </div>
            )}
          </div>

          <textarea
            className="lookup-input"
            data-testid="lookup-input"
            placeholder={"粘贴公开故障回执（≤512 字节，零私有字段）；支持单条、JSONL 或 {\"receipts\":[...]} 批次文档"}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            rows={10}
          />
          <div className="lookup-actions">
            <button className="duty-btn duty-btn-primary" data-testid="lookup-run" onClick={() => void runLookup()} disabled={looking || !input.trim()}>
              {looking ? "正在评估…" : "逐条评估（可定位 / 缺资料 / 未授权）"}
            </button>
          </div>

          {lookupError && (
            <div className="result-card result-error" data-testid="lookup-error">
              <pre>{lookupError}</pre>
            </div>
          )}

          {verdicts.length > 0 && (
            <div className="verdict-summary" data-testid="verdict-summary">
              可定位 {stateCount("locatable")} · 缺资料 {stateCount("missing-materials")} · 未授权 {stateCount("unauthorized")} · 无效 {stateCount("invalid-receipt")}
            </div>
          )}

          <ul className="verdict-list" data-testid="verdict-list">
            {verdicts.map((v, i) => {
              const r = v.receipt;
              const primary = v.lookup?.primary;
              return (
                <li
                  key={`${r?.ticket ?? "x"}-${i}`}
                  className={`verdict-row verdict-${v.state}`}
                  data-testid="verdict-row"
                  data-state={v.state}
                >
                  <p className="verdict-head">
                    <span className="verdict-state">{
                      { locatable: "可定位", "missing-materials": "缺资料", unauthorized: "未授权", "invalid-receipt": "回执无效" }[v.state]
                    }</span>
                    <span className="verdict-ticket">{r ? `${r.rel}/${r.ent}/${r.area} #${r.n} · ${r.ticket}` : "无法解析的文本"}</span>
                  </p>
                  <p className="verdict-reason">{v.reason}</p>
                  {v.state === "locatable" && primary && (
                    <p className="verdict-location" data-testid="lookup-location">
                      {primary.source}:{primary.line}
                      {primary.column ? `:${primary.column}` : ""}（产物帧 {v.lookup?.primaryChunk}）
                    </p>
                  )}
                </li>
              );
            })}
          </ul>

          <p className="panel-note">
            授权清单（authorization/current.json）是唯一闸门：撤权后即使本机留有旧 map 与旧工单，相关工单仍判“未授权”；
            {isPack ? "所有解析均在浏览器本地完成，不发起任何外部请求。" : "总部模式由服务器读取 maintenance/ 两版私有资料，维护资料不对匿名访客开放。"}
          </p>
        </section>
      )}

      {tab === "acceptance" && (
        <section className="duty-panel">
          {mode.kind === "hq" && (
            <div className="accept-actions">
              <button className="duty-btn duty-btn-primary" data-testid="run-accept" onClick={async () => {
                setRunningAccept(true);
                setAcceptLog("验收已启动（Chromium 将交错打开入口、捕获 7 条故障并核对真实剪贴板）……");
                const res = await fetchJson("/api/accept", { method: "POST" });
                setRunningAccept(false);
                if (res.ok && res.data?.report) {
                  setState((s) => ({ ...s, report: res.data.report }));
                  setAcceptLog(res.data.log ? String(res.data.log).slice(-4000) : "验收完成。");
                  setTab("acceptance");
                } else {
                  setAcceptLog(`验收执行失败：${res.data?.error ?? res.status}\n${res.data?.log ?? ""}`.slice(-4000));
                }
              }} disabled={runningAccept}>
                {runningAccept ? "验收运行中…" : "重新运行发布验收"}
              </button>
            </div>
          )}
          {acceptLog && <pre className="accept-log" data-testid="accept-log">{acceptLog}</pre>}
          {!report && <p className="empty">尚无验收记录。</p>}
          {report && <AcceptanceReport report={report} />}
        </section>
      )}

      {tab === "materials" && (
        <section className="duty-panel">
          <MaterialsReport
            materials={materials}
            correction={state.correction}
            shift={state.shift}
            finalPack={state.finalPack}
            shiftAccounting={state.shiftAccounting}
            authDoc={isPack ? authDoc : null}
          />
        </section>
      )}

      <footer className="duty-footer">
        维修网点值班台 · 公开回执零私有字段 · 授权按版次×区域×入口发放与收回 · 断网三态结论确定
      </footer>
    </main>
  );
}

function AcceptanceReport({ report }: { report: AnyRecord }) {
  const overallPass = report.overallPass === true || report.verdict === "PASS";
  const batch = report.faultBatch;
  return (
    <div className="report">
      <div className={`verdict-banner ${overallPass ? "verdict-pass" : "verdict-fail"}`} data-testid="acceptance-verdict">
        {overallPass ? "ACCEPTANCE_PASS" : "ACCEPTANCE_FAIL"}
      </div>
      <p className="report-meta">生成时间：{report.finishedAt ?? "—"} · 基准：{report.baseUrl ?? "—"}</p>

      {batch && (
        <>
          <h3>故障回执批次（{batch.size} 条，实际剪贴板核对）</h3>
          <ul className="check-list">
            {[...new Map<string, boolean>((batch.checks ?? []).map((c: AnyRecord) => [String(c.name), Boolean(c.pass)])).entries()].map(([name, pass]) => (
              <li key={name} className={pass ? "" : "row-fail"}>{pass ? "✅" : "❌"} {name}</li>
            ))}
          </ul>
        </>
      )}

      {Array.isArray(report.releases) || typeof report.releases === "object" ? (
        Object.values(report.releases ?? {}).map((rel: any) => (
          <div className="report-release" key={rel.release ?? Math.random()} data-testid={`release-report-${rel.release}`}>
            <h3>发行版 {rel.release} <span className={`mini-verdict ${rel.pass ? "pass" : "fail"}`}>{rel.pass ? "PASS" : "FAIL"}</span></h3>
            <h4>私有回查定位</h4>
            <table className="entry-table">
              <thead><tr><th>工单</th><th>定位</th><th>结果</th></tr></thead>
              <tbody>
                {(rel.lookups ?? []).map((l: AnyRecord, i: number) => (
                  <tr key={i} className={l.pass ? "" : "row-fail"}>
                    <td className="mono">{l.ticket}</td>
                    <td className="mono">{l.location ?? "—"}</td>
                    <td>{l.pass ? "✅" : "❌"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))
      ) : null}

      {report.leakChecks && (
        <>
          <h3>访客可取得内容检查</h3>
          <table className="entry-table">
            <thead><tr><th>探测路径</th><th>状态</th><th>结论</th></tr></thead>
            <tbody>
              {(report.leakChecks as AnyRecord[]).map((c, i) => (
                <tr key={i} className={c.expected ? "" : "row-fail"}>
                  <td className="mono">{c.path}</td>
                  <td>{c.status}</td>
                  <td>{c.verdict}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}

function MaterialsReport({
  materials,
  correction,
  shift,
  finalPack,
  shiftAccounting,
  authDoc,
}: {
  materials?: AnyRecord;
  correction?: AnyRecord;
  shift?: AnyRecord;
  finalPack?: AnyRecord;
  shiftAccounting?: AnyRecord;
  authDoc: AnyRecord | null;
}) {
  return (
    <div className="report materials-report">
      {authDoc && (
        <div className="material-card">
          <h3>本机当前班次授权（唯一闸门）</h3>
          <p className="muted">{authDoc.shiftId} · {authDoc.label}</p>
          <table className="entry-table">
            <thead><tr><th>类型</th><th>版次</th><th>区域</th><th>入口</th></tr></thead>
            <tbody>
              {(authDoc.grants ?? []).map((g: AnyRecord, i: number) => (
                <tr key={`g${i}`}><td>授权</td><td>{g.release}</td><td>{g.area}</td><td className="mono">{(g.entries ?? []).join(", ")}</td></tr>
              ))}
              {(authDoc.revoked ?? []).map((g: AnyRecord, i: number) => (
                <tr key={`r${i}`} className="row-fail"><td>撤权</td><td>{g.release}</td><td>{g.area}</td><td className="mono">{(g.entries ?? []).join(", ")}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {shiftAccounting && (
        <div className="material-card">
          <h3>两班两机授权包对账</h3>
          <table className="entry-table">
            <thead><tr><th>授权包</th><th>电脑</th><th>班次</th><th>文件</th><th>字节</th><th>已发工单</th><th>待发(缺资料)</th></tr></thead>
            <tbody>
              {(shiftAccounting.packs ?? []).map((p: AnyRecord) => (
                <tr key={p.name}>
                  <td className="mono">{p.name}</td>
                  <td>{p.machine}</td>
                  <td>{p.shiftId}</td>
                  <td>{p.fileCount}</td>
                  <td>{formatBytes(p.totalBytes)}</td>
                  <td>{(p.issuedTickets ?? []).length}</td>
                  <td>{(p.pendingTickets ?? []).length}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {materials && Array.isArray(materials.packs) && (
        <div className="material-cards">
          {materials.packs.map((p: AnyRecord) => (
            <div className="material-card" key={p.release}>
              <h3>分版母包 · {p.release}</h3>
              <p className="material-big">{formatBytes(p.packDirBytes)}</p>
              <p className="muted">{p.fileCount} 个文件</p>
            </div>
          ))}
        </div>
      )}

      {correction && (
        <div className="correction-box">
          <h3>旧版 R1 单网点更正 · 补领沿用</h3>
          <p>工单 {correction.ticket}：{correction.outletName}（{correction.outletId}）{correction.field}：{correction.from} → {correction.to}</p>
          <p>补领内容 <strong>{formatBytes(correction.refetchTotalBytes)}</strong>（{correction.refetchFiles?.length ?? 0} 个文件）；已发出的回执在补齐资料后直接沿用，无需居民重新复制。</p>
          <p className={correction.r2Unaffected?.pass ? "check-ok" : "check-bad"}>
            R2 隔离：{correction.r2Unaffected?.pass ? "通过（R2 资料指纹不变）" : "失败"}
          </p>
        </div>
      )}

      {shift && (
        <div className="shift-box">
          <h3>两机同批回执结论一致性演练</h3>
          <table className="entry-table">
            <thead><tr><th>演练</th><th>结论</th></tr></thead>
            <tbody>
              {(shift.schedules ?? []).map((s: AnyRecord, i: number) => (
                <tr key={i}><td>{s.name}</td><td>{s.pass ? "✅ 两机一致" : "❌"}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {finalPack && (
        <p className="muted">最终交付件见 final-pack-artifacts.json（含 SHA-256 与 tar.gz 字节）。</p>
      )}
    </div>
  );
}
