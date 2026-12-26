import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { maintInvoke, pickPayloadZip } from './maintBridge';
import type { PayloadInspection, PayloadSidecars } from './types';
import { formatBytes } from './components';

export function usePayloadInspector(initialZip: string, initialSha: string | null, initialPubKey: string | null) {
  const [payloadZip, setPayloadZip] = useState(initialZip);
  const [inspection, setInspection] = useState<PayloadInspection | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [shaOverride, setShaOverride] = useState<string | null>(null);
  const [signatureText, setSignatureText] = useState<string>('');
  const [publicKeyText, setPublicKeyText] = useState<string>(initialPubKey || '');
  const [sigSourceFound, setSigSourceFound] = useState(false);
  const seqRef = useRef(0);

  useEffect(() => { setShaOverride(null); }, [payloadZip]);

  useEffect(() => {
    const zip = payloadZip.trim();
    const seq = ++seqRef.current;
    if (!zip) { setInspection(null); setSignatureText(''); setSigSourceFound(false); return; }
    setInspecting(true);
    const timer = window.setTimeout(async () => {
      try {
        const insp = await maintInvoke<PayloadInspection>('inspect_payload_file', { zipPath: zip });
        if (seq !== seqRef.current) return;
        setInspection(insp);
        const sc = await maintInvoke<PayloadSidecars>('read_payload_sidecars', { zipPath: zip });
        if (seq !== seqRef.current) return;
        setSignatureText(sc.signatureText || '');
        setSigSourceFound(Boolean(sc.signatureText));
        if (sc.publicKeyText) setPublicKeyText(sc.publicKeyText);
      } catch {
        if (seq === seqRef.current) setInspection(null);
      } finally {
        if (seq === seqRef.current) setInspecting(false);
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [payloadZip]);

  useEffect(() => {
    if (initialSha) setShaOverride(initialSha);
  }, [initialSha]);

  const effectiveSha256 = useMemo(() => {
    if (shaOverride && shaOverride.trim().length === 64) return shaOverride.trim().toLowerCase();
    if (inspection?.sidecarSha256) return inspection.sidecarSha256;
    return inspection?.sha256 || '';
  }, [shaOverride, inspection]);

  const sidecarConflict = Boolean(inspection?.sidecarSha256 && !inspection?.sidecarMatches);

  const pick = useCallback(async () => {
    const p = await pickPayloadZip(payloadZip);
    if (p) setPayloadZip(p);
  }, [payloadZip]);

  return {
    payloadZip, setPayloadZip, inspection, inspecting, effectiveSha256, setShaOverride,
    signatureText, setSignatureText, publicKeyText, setPublicKeyText, sigSourceFound,
    sidecarConflict, pick,
  };
}

export type PayloadInspectorState = ReturnType<typeof usePayloadInspector>;

export function PayloadPickerView(props: {
  p: PayloadInspectorState;
  allowUnsignedTest?: boolean;
  allowUnsigned: boolean;
  setAllowUnsigned: (v: boolean) => void;
  disabled?: boolean;
}) {
  const { p, disabled } = props;
  const insp = p.inspection;
  return (
    <div className="va-field" style={{ marginTop: 'var(--va-space-3)' }}>
      <label className="va-field__label">程序负载包（含 manifest.json 的 ZIP，需通过 SHA256 与 minisign 验证）</label>
      <div className="path-row">
        <input
          className="va-input va-mono"
          value={p.payloadZip}
          disabled={disabled}
          onChange={(e) => p.setPayloadZip(e.target.value)}
          placeholder="选择 VideoAnalyzer-x.y.z-payload.zip"
          data-testid="payload-zip-input"
        />
        <button className="va-btn" type="button" disabled={disabled} onClick={() => void p.pick()}>选择负载包…</button>
      </div>
      {insp && (
        <div className="maint-payload-facts">
          <div className="ledger-row">
            <span className="lk">包内目标版本</span>
            <span className="lv va-mono">{insp.manifestVersion ? `v${insp.manifestVersion}` : '无法读取'}</span>
          </div>
          <div className="ledger-row">
            <span className="lk">负载文件数 / 大小</span>
            <span className="lv va-mono">{insp.fileCount} 个文件 · {formatBytes(insp.sizeBytes)}</span>
          </div>
          <div className="ledger-row">
            <span className="lk">ZIP SHA256</span>
            <span className="lv maint-hash-line">
              <code className="va-mono">{insp.sha256.slice(0, 20)}…</code>
              {insp.sidecarSha256
                ? <span className={`va-badge ${insp.sidecarMatches ? 'va-badge--ok' : 'va-badge--alert'}`}>{insp.sidecarMatches ? '与 .sha256 匹配' : '与 .sha256 不符'}</span>
                : <span className="va-badge">未附带 .sha256</span>}
            </span>
          </div>
          <div className="ledger-row">
            <span className="lk">minisign 签名</span>
            <span className="lv">
              {p.signatureText
                ? <span className="va-badge va-badge--ok">{p.sigSourceFound ? '已读取 .minisig 签名' : '已填写签名文本'}</span>
                : <span className="va-badge va-badge--caution">未找到签名（发布构建将拒绝）</span>}
              {p.publicKeyText ? <span className="va-badge va-badge--ok maint-inline-badge">公钥就绪</span> : <span className="va-badge va-badge--caution maint-inline-badge">缺公钥</span>}
            </span>
          </div>
          {insp.error && <div className="inline-error">{insp.error}</div>}
          {p.sidecarConflict && <div className="inline-error">旁车 .sha256 与负载 ZIP 实际哈希不一致，已安全拦截，不会开始写入。</div>}
        </div>
      )}
      <details className="maint-advanced">
        <summary>高级校验参数（公钥 / 签名文本 / SHA256 覆盖）</summary>
        <div className="maint-advanced-body">
          <label className="va-field__label">minisign 公钥（Base64）</label>
          <input className="va-input va-mono" value={p.publicKeyText} disabled={disabled} onChange={(e) => p.setPublicKeyText(e.target.value)} placeholder="RW…" />
          <label className="va-field__label">签名文本（.minisig 内容）</label>
          <textarea className="va-input va-mono maint-sig-textarea" rows={3} value={p.signatureText} disabled={disabled} onChange={(e) => p.setSignatureText(e.target.value)} />
          <label className="va-field__label">期望 ZIP SHA256（默认取 .sha256 或实测值）</label>
          <input className="va-input va-mono" value={p.effectiveSha256} disabled={disabled} onChange={(e) => p.setShaOverride(e.target.value)} />
        </div>
      </details>
      {props.allowUnsignedTest && (
        <label className="va-check" style={{ marginTop: 'var(--va-space-2)' }}>
          <input type="checkbox" checked={props.allowUnsigned} onChange={(e) => props.setAllowUnsigned(e.target.checked)} />
          <span>仅 debug 沙箱：允许未签名负载（仍需 SHA256 匹配）</span>
        </label>
      )}
    </div>
  );
}
