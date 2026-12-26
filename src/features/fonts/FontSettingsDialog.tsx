import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Modal } from '../../components/ui/Modal';
import { Icon } from '../../components/ui/Icon';
import { toast } from '../../components/ui/toastBus';
import { vaBridge } from '../../api/bridge';
import { DEFAULT_FONT_PREFS, buildFontStacks } from '../../fonts/fontLogic';
import { loadCustomFontFace, measureIsMonospace } from '../../fonts/fontRuntime';
import { useTheme } from '../../theme/ThemeContext';
import type { CustomFont, FontPreferences, FontSlotChoice } from '../../types/media';
import { formatCoreError } from '../../types/media';

type SlotKey = 'ui' | 'cjk' | 'mono';

const PRESETS: Record<SlotKey, Array<{ label: string; family: string; source?: 'preset' | 'default' }>> = {
  ui: [
    { label: 'Token 默认（Segoe UI Variable + 雅黑）', family: '', source: 'default' },
    { label: 'Segoe UI Variable Text', family: 'Segoe UI Variable Text' },
    { label: 'Segoe UI', family: 'Segoe UI' },
    { label: 'Microsoft YaHei UI（微软雅黑）', family: 'Microsoft YaHei UI' },
    { label: 'DengXian（等线）', family: 'DengXian' },
    { label: 'Arial', family: 'Arial' },
    { label: 'Verdana', family: 'Verdana' },
    { label: 'Tahoma', family: 'Tahoma' },
  ],
  cjk: [
    { label: '默认中文回退（Microsoft YaHei UI）', family: '', source: 'default' },
    { label: 'Microsoft YaHei UI（微软雅黑）', family: 'Microsoft YaHei UI' },
    { label: 'DengXian（等线）', family: 'DengXian' },
    { label: 'SimHei（黑体）', family: 'SimHei' },
    { label: 'SimSun（宋体）', family: 'SimSun' },
    { label: 'KaiTi（楷体）', family: 'KaiTi' },
    { label: 'FangSong（仿宋）', family: 'FangSong' },
  ],
  mono: [
    { label: 'Token 默认（Cascadia Mono）', family: '', source: 'default' },
    { label: 'Cascadia Mono', family: 'Cascadia Mono' },
    { label: 'Consolas', family: 'Consolas' },
    { label: 'JetBrains Mono（需本机已安装）', family: 'JetBrains Mono' },
    { label: 'Fira Code（需本机已安装）', family: 'Fira Code' },
    { label: 'Courier New', family: 'Courier New' },
    { label: 'Consolas + 等宽回退', family: 'Consolas' },
  ],
};

function clonePrefs(p: FontPreferences): FontPreferences {
  return JSON.parse(JSON.stringify(p)) as FontPreferences;
}

export function FontSettingsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { settings, previewFonts, persistFonts, customFonts, reloadCustomFonts } = useTheme();
  const [draft, setDraft] = useState<FontPreferences>(() => clonePrefs(settings.fonts));
  const originalRef = React.useRef<FontPreferences>(clonePrefs(settings.fonts));
  const [livePreview, setLivePreview] = useState(true);
  const [activeSlot, setActiveSlot] = useState<SlotKey>('ui');
  const [systemFonts, setSystemFonts] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [isMono, setIsMono] = useState<boolean | null>(null);

  useEffect(() => {
    if (!open) return;
    const orig = clonePrefs(settings.fonts);
    originalRef.current = orig;
    setDraft(orig);
    setSearch('');
    setActiveSlot('ui');
    void reloadCustomFonts().catch(() => {});
    if (systemFonts.length === 0) {
      void vaBridge.listSystemFonts().then(setSystemFonts).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const applyDraft = useCallback((next: FontPreferences) => {
    setDraft(next);
    if (livePreview) void previewFonts(next);
  }, [livePreview, previewFonts]);

  const updateSlot = (key: SlotKey, choice: FontSlotChoice) => {
    const next = clonePrefs(draft);
    next[key] = choice;
    applyDraft(next);
  };

  const handleImport = async () => {
    setBusy(true);
    try {
      const added = await vaBridge.importFontsInteractive();
      if (!added.length) return;
      // Ensure FontFaces are immediately usable for live preview and selection.
      await Promise.all(added.map((cf) => loadCustomFontFace(cf, (id) => vaBridge.readCustomFontBase64(id))));
      await reloadCustomFonts();
      const first = added[0];
      updateSlot(activeSlot, { source: 'custom', family: first.cssFamily, customFontId: first.id });
      toast(`已导入 ${added.length} 个字体文件到软件私有字体库（未安装进系统）`);
    } catch (e) {
      toast(formatCoreError(e));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteCustom = async (cf: CustomFont) => {
    try {
      await vaBridge.deleteCustomFont(cf.id);
      const fresh = await reloadCustomFonts();
      void fresh;
      // Theme settings may have reset default for this font — sync draft from fresh settings.
      const s = await vaBridge.getSettings();
      setDraft(clonePrefs(s.fonts));
      if (livePreview) await previewFonts(s.fonts);
      toast(`已从软件字体库移除 ${cf.family}（原始字体文件不受影响）`);
    } catch (e) { toast(formatCoreError(e)); }
  };

  const handleCancel = useCallback(() => {
    void previewFonts(originalRef.current).then(() => onClose());
  }, [onClose, previewFonts]);

  const handleSave = async () => {
    setBusy(true);
    try {
      await persistFonts(draft);
      toast('字体设置已保存到 settings.json，重启后保持');
      onClose();
    } catch (e) {
      toast(formatCoreError(e));
    } finally {
      setBusy(false);
    }
  };

  const handleResetDefaults = () => {
    const def = clonePrefs(DEFAULT_FONT_PREFS);
    applyDraft(def);
  };

  const currentChoice = draft[activeSlot];
  const previewStacks = useMemo(() => buildFontStacks(draft), [draft]);
  const installedSet = useMemo(() => new Set(systemFonts.map((s) => s.toLowerCase())), [systemFonts]);

  useEffect(() => {
    if (!open || activeSlot !== 'mono') { setIsMono(null); return; }
    const t = window.setTimeout(() => setIsMono(measureIsMonospace(previewStacks.mono)), 180);
    return () => window.clearTimeout(t);
  }, [open, activeSlot, previewStacks.mono]);

  const filteredSystem = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q ? systemFonts.filter((f) => f.toLowerCase().includes(q)) : systemFonts;
    return list.slice(0, 150);
  }, [systemFonts, search]);

  return (
    <Modal
      open={open}
      title="字体替换 — 界面、中文回退与数据等宽字体"
      onClose={handleCancel}
      large
      badge={<span className="va-badge va-badge--accent">Design Tokens 覆盖层</span>}
      initialFocusSelector=".font-cancel-btn"
      footer={
        <>
          <button className="va-btn modal-left-btn" type="button" onClick={handleResetDefaults}>恢复默认</button>
          <label className="va-check modal-left-second" title="开启后修改立即作用于主界面和图表，取消可撤销">
            <input type="checkbox" checked={livePreview} onChange={(e) => {
              const on = e.target.checked;
              setLivePreview(on);
              if (!on) void previewFonts(originalRef.current);
              else void previewFonts(draft);
            }} />
            <span>实时预览</span>
          </label>
          <button className="va-btn font-cancel-btn" type="button" data-autofocus onClick={handleCancel}>取消</button>
          <button className="va-btn va-btn-primary" type="button" onClick={() => void handleSave()} disabled={busy}>应用并保存</button>
        </>
      }
    >
      <div className="font-slot-tabs">
        <div className="va-segmented" style={{ width: '100%' }}>
          {([['ui', '界面主字体'], ['cjk', '中文回退字体'], ['mono', '数据 / 等宽字体']] as Array<[SlotKey, string]>).map(([k, label]) => (
            <button key={k} type="button" className="va-segmented__item font-slot-tab" aria-pressed={activeSlot === k} onClick={() => { setActiveSlot(k); setSearch(''); }}>{label}</button>
          ))}
        </div>
      </div>
      <p className="modal-note" style={{ marginTop: 8 }}>
        {activeSlot === 'ui' && '作用于菜单、按钮、列表与正文。西文字体通常不含汉字，汉字会自动走下方“中文回退字体”。'}
        {activeSlot === 'cjk' && '当界面或数据主字体不含某个汉字时使用的回退字体，避免中文变成方框（豆腐块）或风格突兀。'}
        {activeSlot === 'mono' && '作用于码率、时间戳、PTS/DTS、包大小、文件路径与 ECharts 坐标轴刻度。数值列始终保持 tabular-nums。'}
      </p>

      <div className="insp-group-head"><span>内置推荐预设</span><span className="insp-group-hint">点击即应用到预览</span></div>
      <div className="preset-grid">
        {PRESETS[activeSlot].map((p, idx) => {
          const selected = (p.source === 'default' && currentChoice.source === 'default')
            || (p.source !== 'default' && currentChoice.source === 'preset' && currentChoice.family.toLowerCase() === p.family.toLowerCase());
          const familyKey = p.family.toLowerCase();
          const likelyInstalled = !p.family || installedSet.size === 0 || installedSet.has(familyKey)
            || (p.family === 'JetBrains Mono' || p.family === 'Fira Code' ? installedSet.has(familyKey) : true);
          return (
            <button
              key={`${p.label}-${idx}`}
              type="button"
              className={`preset-font-btn${selected ? ' is-selected' : ''}`}
              onClick={() => {
                if (p.source === 'default') updateSlot(activeSlot, { ...DEFAULT_FONT_PREFS[activeSlot] });
                else {
                  updateSlot(activeSlot, { source: 'preset', family: p.family });
                  if (!likelyInstalled && (p.family === 'JetBrains Mono' || p.family === 'Fira Code')) {
                    toast(`${p.family} 未在本机字体注册表检测到，预览将回退到默认字体；可导入字体文件后使用`);
                  }
                }
              }}
            >
              <span>{p.label}</span>
              {selected && <Icon name="check" size={14} />}
            </button>
          );
        })}
      </div>

      <div className="insp-group-head"><span>导入的自定义字体</span><span className="insp-group-hint">存于软件 data/fonts，不装系统</span></div>
      <div className="custom-font-row">
        <button className="va-btn" type="button" onClick={() => void handleImport()} disabled={busy}>
          <Icon name="folder-open" size={14} />导入字体文件…
        </button>
        <span className="va-subtle font-note-inline">支持 .ttf / .otf / .ttc / .woff / .woff2（≤32MB），自动校验文件头与内部字族名</span>
      </div>
      {customFonts.length > 0 && (
        <div className="custom-font-list">
          {customFonts.map((cf) => {
            const sel = currentChoice.source === 'custom' && currentChoice.customFontId === cf.id;
            return (
              <div className={`custom-font-item${sel ? ' is-selected' : ''}`} key={cf.id}>
                <button type="button" className="custom-font-pick" onClick={() => void (async () => {
                  await loadCustomFontFace(cf, (id) => vaBridge.readCustomFontBase64(id));
                  updateSlot(activeSlot, { source: 'custom', family: cf.cssFamily, customFontId: cf.id });
                })()}>
                  <span className="custom-font-name">{cf.family}</span>
                  <span className="custom-font-meta">{cf.fileName} · {(cf.sizeBytes / 1024).toFixed(0)} KB · <code className="va-mono">{cf.cssFamily}</code></span>
                </button>
                {sel && <span className="va-badge va-badge--accent">当前使用</span>}
                <button type="button" className="va-btn va-btn-sm va-btn-ghost" title="从软件字体库删除（不影响原文件）" onClick={() => void handleDeleteCustom(cf)}>删除</button>
              </div>
            );
          })}
        </div>
      )}

      <div className="insp-group-head"><span>系统已安装字体</span><span className="insp-group-hint">{systemFonts.length} 个字族（只读枚举）</span></div>
      <div className="font-search-wrap">
        <input className="va-input" placeholder="搜索字体名称，如 Consolas、Segoe、YaHei…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="搜索系统字体" />
      </div>
      <div className="system-font-list va-scroll">
        {filteredSystem.map((fam) => {
          const sel = (currentChoice.source === 'system' || currentChoice.source === 'preset') && currentChoice.family.toLowerCase() === fam.toLowerCase();
          return (
            <button key={fam} type="button" className={`system-font-row${sel ? ' is-selected' : ''}`} onClick={() => updateSlot(activeSlot, { source: 'system', family: fam })}>
              <span>{fam}</span>
              {sel && <span className="va-badge va-badge--accent">已选</span>}
            </button>
          );
        })}
        {filteredSystem.length === 0 && <div className="va-subtle font-empty">没有匹配的系统字体，可手动在下方输入字体名。</div>}
      </div>
      <div className="manual-family-row">
        <span className="va-muted font-note-inline">手动输入字族名：</span>
        <input
          className="va-input" placeholder="例如 Inter、Fira Code、LXGW WenKai…"
          defaultValue={currentChoice.source !== 'custom' && currentChoice.source !== 'default' ? currentChoice.family : ''}
          key={`manual-${activeSlot}-${currentChoice.family}`}
          onBlur={(e) => {
            const v = e.target.value.trim();
            if (v) updateSlot(activeSlot, { source: 'system', family: v });
          }}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
        />
      </div>

      <div className="insp-group-head">
        <span>实时字形与数值预览</span>
        {activeSlot === 'mono' && isMono !== null && (
          isMono ? <span className="va-badge va-badge--ok">等宽字体</span> : <span className="va-badge va-badge--caution">非等宽字体（保留 tabular-nums）</span>
        )}
      </div>
      <div className="font-preview-well">
        <div className="preview-ui-line" style={{ fontFamily: previewStacks.ui }}>视频码率分析 · 关键帧与 GOP 分布（中文字形回退测试）</div>
        <div className="preview-mono-line" style={{ fontFamily: previewStacks.mono }}>平均码率  12.480 Mbps   峰值  38.204 Mbps   PTS 01:24.532   size=1048576</div>
        <div className="preview-mono-sub" style={{ fontFamily: previewStacks.mono }}>Cascadia / Custom / Consolas  ABCXYZ 0123456789  iIlL1 O0</div>
      </div>
      <p className="va-subtle font-license-hint">版权提示：导入字体仅保存在本机软件数据目录供本机显示使用，不会打包进安装包分发。若更换为非等宽字体用于数据列，软件会保留 tabular-nums 并如实提示。</p>
    </Modal>
  );
}
