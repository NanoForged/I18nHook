import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { setTheme } from 'mdui/functions/setTheme.js';
import { setColorScheme } from 'mdui/functions/setColorScheme.js';
import {
  History, coverage, effective, emptyEntry, entriesByKey, entryFor, emptyTranslation, equal, setValue, valueText, stableJson,
  migrate, confirmMigration, paratranzExport, paratranzImport, readParatranz, resolveImport,
  type SourceClass, type SourceEntry, type Translation, type Value, type Status, type MigrationPlan,
  type ProjectData, type ImportConflict, type ExchangeSnapshot,
} from '@i18nhook/data';
import { Workspace, download, upload, type ExternalConflict } from './workspace';
import { demoWorkspace } from './demo';
import { Icon, type IconName } from './Icon';

const categories: { id: Status; label: string; icon: IconName }[] = [
  { id: 'original', label: '原始', icon: 'original' }, { id: 'modified', label: '修改', icon: 'modified' },
  { id: 'complete', label: '完成', icon: 'complete' },
];
const shortName = (name: string) => name.split('/').pop()!;
function Button({ children, icon, onClick, variant = 'tonal', disabled = false, title }: {
  children?: ReactNode; icon?: IconName; onClick?: () => void; variant?: string; disabled?: boolean; title?: string;
}) {
  return <mdui-button variant={variant} disabled={disabled || undefined} onClick={onClick} title={title}>
    <span className="button-content">{icon && <Icon name={icon} size={18}/>} {children}</span>
  </mdui-button>;
}
function IconButton({ icon, label, onClick, disabled }: { icon: IconName; label: string; onClick: () => void; disabled?: boolean }) {
  return <button className="icon-button" aria-label={label} title={label} onClick={onClick} disabled={disabled}><Icon name={icon}/></button>;
}
function Modal({ title, children, onClose, wide }: { title: string; children: ReactNode; onClose?: () => void; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const dialog = ref.current!; dialog.showModal(); return () => dialog.close(); }, []);
  return <dialog ref={ref} className={wide ? 'modal wide' : 'modal'} onCancel={e => { e.preventDefault(); onClose?.(); }}>
    <div className="modal-heading"><h2>{title}</h2>{onClose && <IconButton icon="close" label="关闭对话框" onClick={onClose}/>}</div>{children}
  </dialog>;
}
function Field({ value, original, label, onCommit, onFocus }: {
  value: Value | null; original: string; label: string; onCommit: (value: Value | null) => void; onFocus: () => void;
}) {
  const [draft, setDraft] = useState(valueText(value, original) ?? '');
  const [dirty, setDirty] = useState(false);
  useEffect(() => { setDraft(valueText(value, original) ?? ''); setDirty(false); }, [value?.kind, value?.kind === 'text' ? value.text : '', original]);
  const commit = () => { if (dirty) { onCommit({ kind: 'text', text: draft }); setDirty(false); } };
  return <div className={'translation-field' + (value !== null ? ' filled' : '')}>
    <textarea aria-label={label} value={draft} placeholder="填写译文…" rows={Math.min(5, Math.max(2, draft.split('\n').length))}
      onChange={e => { setDraft(e.target.value); setDirty(true); }} onFocus={onFocus} onBlur={commit}
      onKeyDown={e => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); commit(); } }}/>
    <div className="field-actions">
      <span className={value === null ? 'muted' : 'value-kind'}>{value === null ? '未填写' : value.kind === 'keep' ? '保留原文' : value.text === '' ? '空译文' : '已填写'}</span>
      <div>
        <button title="显式保留原文" onClick={() => onCommit({ kind: 'keep' })}>保留原文</button>
        <button title="将空字符串作为有效译文" onClick={() => onCommit({ kind: 'text', text: '' })}>空译文</button>
        <button title="清除该项，恢复继承或原文" onClick={() => onCommit(null)}>清除</button>
      </div>
    </div>
  </div>;
}
function ClassTree({ workspace, selected, onSelect, query, revision }: {
  workspace: Workspace; selected: string; onSelect: (id: string) => void; query: string; revision: number;
}) {
  const [collapsed, setCollapsed] = useState<Set<Status>>(new Set());
  const parent = useRef<HTMLDivElement>(null);
  const groups = useMemo(() => {
    const byStatus: Record<Status, typeof workspace.manifest.classes> = { original: [], modified: [], complete: [] };
    const search = query.toLowerCase();
    for (const ref of workspace.manifest.classes) {
      if (search && !ref.className.toLowerCase().includes(search) &&
          !workspace.summaries.get(ref.id)?.entries.some(e => e.key.toLowerCase().includes(search))) continue;
      byStatus[workspace.status(ref.id)].push(ref);
    }
    return categories.map(category => ({ ...category, classes: byStatus[category.id] }));
  }, [workspace, query, revision]);
  type Row = { type: 'category'; group: typeof groups[number] } | { type: 'class'; ref: typeof workspace.manifest.classes[number] };
  const rows: Row[] = groups.flatMap(group => [
    { type: 'category' as const, group }, ...collapsed.has(group.id) ? [] : group.classes.map(ref => ({ type: 'class' as const, ref })),
  ]);
  const virtual = useVirtualizer({ count: rows.length, getScrollElement: () => parent.current, estimateSize: i => rows[i].type === 'category' ? 34 : 42, overscan: 8 });
  return <nav className="class-navigation" aria-label="翻译表分类">
    <div className="navigation-heading"><span>翻译表</span><span>{workspace.manifest.classes.length}</span></div>
    <div className="tree-scroll" ref={parent}>
      <div style={{ height: virtual.getTotalSize(), position: 'relative' }}>
        {virtual.getVirtualItems().map(item => {
          const row = rows[item.index];
          return <div key={item.key} style={{ position: 'absolute', top: 0, transform: `translateY(${item.start}px)`, width: '100%', height: item.size }}>
            {row.type === 'category' ? <button className={'category ' + row.group.id} aria-expanded={!collapsed.has(row.group.id)}
              onClick={() => setCollapsed(previous => { const next = new Set(previous); if (next.has(row.group.id)) next.delete(row.group.id); else next.add(row.group.id); return next; })}>
              <Icon name={collapsed.has(row.group.id) ? 'chevron' : 'down'} size={16}/><Icon name={row.group.icon} size={18}/>
              <span>{row.group.label}</span><span className="count">{row.group.classes.length}</span>
            </button> : <button className={'class-item' + (row.ref.id === selected ? ' selected' : '')}
              title={row.ref.className} aria-current={row.ref.id === selected ? 'page' : undefined} onClick={() => onSelect(row.ref.id)}>
              <span className={'class-dot ' + workspace.status(row.ref.id)}/><span className="class-label"><strong>{shortName(row.ref.className)}</strong>
                <small>{row.ref.className.includes('/') ? row.ref.className.slice(0, row.ref.className.lastIndexOf('/')) : '默认包'}</small></span>
              <span className="key-count">{row.ref.keyCount}</span>
            </button>}
          </div>;
        })}
      </div>
    </div>
    <div className="navigation-footer"><span className="dot saved"/>原文与译文分开保存</div>
  </nav>;
}
function TranslationTable({ source, translation, query, selectedKey, onSelect, onEdit, tableRef }: {
  source: SourceClass; translation: Translation; query: string; selectedKey: string;
  onSelect: (key: string, ordinal?: number) => void; onEdit: (key: string, slot: 'default' | number, value: Value | null) => void;
  tableRef: React.MutableRefObject<{ next: () => void } | null>;
}) {
  const parent = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(new Set<string>());
  useEffect(() => setExpanded(new Set()), [source.id]);
  const byKey = useMemo(() => entriesByKey(translation.entries), [translation.entries]);
  const entries = useMemo(() => {
    if (!query) return source.entries;
    const search = query.toLowerCase();
    return source.entries.filter(e => e.key.toLowerCase().includes(search) ||
      (valueText(byKey.get(e.key)?.default ?? null, e.key) ?? '').toLowerCase().includes(search));
  }, [source, query, byKey]);
  const virtual = useVirtualizer({ count: entries.length, getScrollElement: () => parent.current, estimateSize: () => 146,
    overscan: 5, getItemKey: i => entries[i].key });
  tableRef.current = { next: () => {
    const current = entries.findIndex(e => e.key === selectedKey);
    for (let d = 1; d <= entries.length; d++) {
      const index = (current + d) % entries.length, entry = entries[index];
      const translated = byKey.get(entry.key);
      if (!translated || entry.occurrences.some(o => effective(entry, translated, o.ordinal) === null)) {
        onSelect(entry.key); virtual.scrollToIndex(index, { align: 'center' }); return;
      }
    }
  } };
  return <>
    <div className="column-heading"><span>原文 <small>{entries.length} 项</small></span><span>默认译文 <small>{translation.locale}</small></span></div>
    <div className="table-scroll" ref={parent} aria-label="翻译表">
      {!entries.length && <div className="empty-inline">没有匹配的原文。试试其他关键词。</div>}
      <div style={{ height: virtual.getTotalSize(), position: 'relative' }}>
        {virtual.getVirtualItems().map(item => {
          const original = entries[item.index], entry = byKey.get(original.key) ?? emptyEntry(original.key);
          return <div key={item.key} ref={virtual.measureElement} data-index={item.index}
            className={'translation-row' + (selectedKey === original.key ? ' active' : '')}
            style={{ position: 'absolute', top: 0, width: '100%', transform: `translateY(${item.start}px)` }}>
            <div className="default-row">
              <div className="source-cell" onClick={() => onSelect(original.key)}>
                <button className="source-text" onClick={() => onSelect(original.key)}>{original.key === '' ? <span className="empty-string">空字符串</span> : original.key}</button>
                <div className="source-meta"><span className={'kind-tag ' + original.occurrences[0].kind}>{original.occurrences[0].kind === 'concat' ? '拼接片段' : '字符串常量'}</span>
                  <button aria-expanded={expanded.has(original.key)} onClick={e => { e.stopPropagation(); setExpanded(previous => {
                    const next = new Set(previous); if (next.has(original.key)) next.delete(original.key); else next.add(original.key); return next;
                  }); onSelect(original.key); }}><Icon name={expanded.has(original.key) ? 'down' : 'chevron'} size={14}/>{original.occurrences.length} 处使用</button>
                </div>
              </div>
              <Field value={entry.default} original={original.key} label={`默认译文：${original.key}`} onFocus={() => onSelect(original.key)}
                onCommit={value => onEdit(original.key, 'default', value)}/>
            </div>
            {expanded.has(original.key) && <div className="overrides">
              <div className="override-note">序号覆盖优先于默认译文。清除覆盖后恢复继承。</div>
              {original.occurrences.map(occurrence => <div className="override-row" key={occurrence.ordinal}>
                <button className="occurrence-label" onClick={() => onSelect(original.key, occurrence.ordinal)}>
                  <span>#{occurrence.ordinal}</span><strong>{occurrence.method}</strong><small>行 {occurrence.line ?? '未知'} / 指令 {occurrence.instruction}</small>
                </button>
                <Field value={entry.overrides[String(occurrence.ordinal)] ?? null} original={original.key}
                  label={`序号 ${occurrence.ordinal}：${original.key}`} onFocus={() => onSelect(original.key, occurrence.ordinal)}
                  onCommit={value => onEdit(original.key, occurrence.ordinal, value)}/>
              </div>)}
            </div>}
          </div>;
        })}
      </div>
    </div>
  </>;
}

export function App() {
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [source, setSource] = useState<SourceClass | null>(null);
  const [selected, setSelected] = useState('');
  const [selectedKey, setSelectedKey] = useState('');
  const [selectedOrdinal, setSelectedOrdinal] = useState<number | undefined>();
  const [revision, setRevision] = useState(0);
  const [query, setQuery] = useState('');
  const [locale, setLocale] = useState('zh-CN');
  const [draftLocale, setDraftLocale] = useState('zh-CN');
  const [dark, setDark] = useState(localStorage.getItem('i18nhook-theme') === 'dark');
  const [showInspector, setShowInspector] = useState(false);
  const [saveState, setSaveState] = useState<'saving' | 'saved' | 'error'>('saved');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [modal, setModal] = useState<'paratranz' | 'help' | 'language' | null>(null);
  const [directoryAction, setDirectoryAction] = useState<'open' | 'migrate' | null>(null);
  const [directoryPath, setDirectoryPath] = useState('');
  const [externalConflicts, setExternalConflicts] = useState<ExternalConflict[]>([]);
  const external = externalConflicts[0] ?? null;
  const [importConflicts, setImportConflicts] = useState<ImportConflict[]>([]);
  const [migration, setMigration] = useState<{ old: ProjectData; oldPath: string; plan: MigrationPlan } | null>(null);
  const [candidateView, setCandidateView] = useState<string | null>(null);
  const histories = useRef(new Map<string, History<Translation>>());
  const table = useRef<{ next: () => void } | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const selectedRef = useRef('');
  const announce = (text: string) => { setMessage(text); window.setTimeout(() => setMessage(''), 6000); };
  const run = useCallback(async (action: () => Promise<void>) => {
    setBusy(true);
    try { await action(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }, []);
  useEffect(() => {
    setColorScheme('#415F91');
    setTheme(dark ? 'dark' : 'light');
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    localStorage.setItem('i18nhook-theme', dark ? 'dark' : 'light');
  }, [dark]);
  const activate = useCallback((next: Workspace) => {
    next.onConflict = conflict => setExternalConflicts(previous =>
      [...previous.filter(c => c.path !== conflict.path), conflict]);
    next.onSave = setSaveState;
    setExternalConflicts([]);
    histories.current.clear(); setMigration(null); setImportConflicts([]); setQuery('');
    setWorkspace(next); setSelected(next.manifest.classes[0]?.id ?? ''); setRevision(n => n + 1);
  }, []);
  useEffect(() => {
    if (!workspace || !selected) return;
    selectedRef.current = selected;
    setSource(null);
    void run(async () => {
      const next = await workspace.source(selected);
      if (selectedRef.current !== selected) return;
      setSource(next); setSelectedKey(next.entries[0]?.key ?? ''); setSelectedOrdinal(undefined);
    });
  }, [workspace, selected, run]);
  useEffect(() => {
    if (!workspace || !selected) return;
    const timer = window.setInterval(() => void workspace.checkExternal(selected).catch(e => setError(String(e))), 2500);
    return () => clearInterval(timer);
  }, [workspace, selected]);
  const change = useCallback((next: Translation, history = true) => {
    if (!workspace) return;
    if (history) {
      let h = histories.current.get(next.classId);
      if (!h) { h = new History(workspace.translations.get(next.classId)!); histories.current.set(next.classId, h); }
      h.push(next);
    }
    workspace.translations.set(next.classId, next); setRevision(n => n + 1);
    void workspace.save(next).catch(e => setError(String(e)));
  }, [workspace]);
  const undo = useCallback((redo = false) => {
    const h = histories.current.get(selected);
    if (h) change(redo ? h.redo() : h.undo(), false);
  }, [selected, change]);
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (!(event.ctrlKey || event.metaKey)) return;
      if (event.key.toLowerCase() === 'f') { event.preventDefault(); search.current?.focus(); }
      if (event.key.toLowerCase() === 'z' && !(event.target instanceof HTMLTextAreaElement)) { event.preventDefault(); undo(event.shiftKey); }
      if (event.key.toLowerCase() === 'y' && !(event.target instanceof HTMLTextAreaElement)) { event.preventDefault(); undo(true); }
      if (event.key === 'Enter') { event.preventDefault(); table.current?.next(); }
    };
    window.addEventListener('keydown', handler); return () => window.removeEventListener('keydown', handler);
  }, [undo]);
  const translation = workspace?.translations.get(selected);
  const counts = useMemo(() => source && translation ? coverage(source, translation) : { filled: 0, total: 0 }, [source, translation]);
  const selectedEntry = source?.entries.find(e => e.key === selectedKey);
  const currentMigration = migration?.plan.items.find(i => i.targetId === selected);
  const chooseProject = () => {
    setDirectoryPath(workspace?.demo ? '' : workspace?.root ?? '');
    setDirectoryAction('open');
  };
  const startMigration = async (path: string) => {
    if (!workspace) return;
    await workspace.flush();
    const old = await (await Workspace.open(path, locale)).all();
    const result = migrate(old, await workspace.all(), locale);
    for (const item of result.translations) if (!equal(item, workspace.translations.get(item.classId))) change(item);
    const session = { old, oldPath: path, plan: result.plan };
    setMigration(session);
    await workspace.flush();
    await workspace.writeMetadata(`migration/${locale}/session.json`, { oldProjectPath: path, plan: result.plan });
    announce(`已精确迁移 ${result.plan.items.filter(i => i.automatic).length} 张表，其余候选等待确认`);
  };
  const restoreMigration = async () => {
    if (!workspace) return;
    const saved = await workspace.read(`migration/${locale}/session.json`);
    if (!saved.text) { announce('当前工程还没有迁移记录'); return; }
    const session = JSON.parse(saved.text) as { oldProjectPath: string; plan: MigrationPlan };
    const old = await (await Workspace.open(session.oldProjectPath, locale)).all();
    setMigration({ old, oldPath: session.oldProjectPath, plan: session.plan });
  };
  const acceptMigration = async (id: string | null) => {
    if (!migration || !workspace) return;
    const result = confirmMigration(migration.old, await workspace.all(), migration.plan, selected, id);
    if (result) change(result);
    setMigration({ ...migration });
    await workspace.writeMetadata(`migration/${locale}/session.json`, { oldProjectPath: migration.oldPath, plan: migration.plan });
    announce(id === null ? '已拒绝迁移候选' : '已应用确认的译文；不能定位的序号覆盖保留未填');
  };
  const exportParatranz = async () => {
    if (!workspace) return;
    await workspace.flush();
    const result = await paratranzExport(await workspace.all(), locale);
    await workspace.writeMetadata(`exchange/${locale}/snapshot.json`, result.snapshot);
    if (await download(`${workspace.manifest.namespace}-${locale}.json`, new TextEncoder().encode(stableJson(result.rows))))
      announce(`已导出 ${result.rows.length} 条词条并保存快照`);
  };
  const importParatranz = async (snapshotFile = false) => {
    if (!workspace) return;
    await workspace.flush();
    let snapshot: ExchangeSnapshot;
    if (snapshotFile) {
      const bytes = await upload(['json']); if (!bytes) return;
      snapshot = JSON.parse(new TextDecoder().decode(bytes)) as ExchangeSnapshot;
    } else {
      const document = await workspace.read(`exchange/${locale}/snapshot.json`);
      if (!document.text) throw new Error('请先导出词条，或选择对应的导出快照');
      snapshot = JSON.parse(document.text) as ExchangeSnapshot;
    }
    const bytes = await upload(['json', 'zip']);
    if (!bytes) return;
    const result = paratranzImport(await workspace.all(), snapshot, readParatranz(bytes));
    for (const t of result.translations) if (!equal(t, workspace.translations.get(t.classId))) change(t);
    setImportConflicts(result.report.conflicts);
    await workspace.writeMetadata(`exchange/${locale}/import-report.json`, result.report);
    setModal(null);
    announce(`已合并 ${result.report.applied} 项；${result.report.conflicts.length} 项冲突，${result.report.rejected.length} 项未识别。报告已保存。`);
  };
  const resolveConflict = async (conflict: ImportConflict, choice: 'local' | 'incoming') => {
    if (!workspace) return;
    change(resolveImport(workspace.translations.get(conflict.classId)!, conflict, choice));
    const remaining = importConflicts.filter(c => c.id !== conflict.id);
    setImportConflicts(remaining);
    const previous = await workspace.read(`exchange/${locale}/import-report.json`);
    const report = previous.text ? JSON.parse(previous.text) : {};
    await workspace.writeMetadata(`exchange/${locale}/import-report.json`, { ...report, conflicts: remaining });
  };
  const selectEntry = (key: string, ordinal?: number) => { setSelectedKey(key); setSelectedOrdinal(ordinal); };
  return <div className="app-shell">
    <header className="topbar">
      <div className="brand"><span className="brand-mark"><Icon name="code" size={25}/></span><div><strong>I18nHook</strong><span>翻译工作台</span></div></div>
      <div className="project-location">{workspace ? <><Icon name="folder" size={17}/><span>{workspace.manifest.namespace}</span>{workspace.demo && <span className="demo-badge">示例</span>}</> : <span>本地翻译工程</span>}</div>
      <div className="top-actions"><Button variant="text" icon="folder" onClick={chooseProject}>打开工程</Button>
        <IconButton icon={dark ? 'sun' : 'moon'} label={dark ? '切换浅色主题' : '切换深色主题'} onClick={() => setDark(!dark)}/>
        <IconButton icon="help" label="使用帮助" onClick={() => setModal('help')}/></div>
    </header>
    {workspace ? <>
      <div className="workspace-toolbar">
        <label className="search"><Icon name="search" size={19}/><input ref={search} aria-label="搜索原文或类名" placeholder="搜索原文或类名" value={query} onChange={e => setQuery(e.target.value)}/><kbd>Ctrl F</kbd></label>
        <button className="locale-button" onClick={() => { setDraftLocale(locale); setModal('language'); }}><Icon name="language" size={18}/>{locale}<Icon name="down" size={14}/></button>
        <span className="toolbar-spacer"/>
        <Button icon="migrate" variant="text" onClick={() => { setDirectoryPath(''); setDirectoryAction('migrate'); }} disabled={busy || workspace.demo}>迁移译文</Button>
        <Button icon="export" variant="text" onClick={() => setModal('paratranz')} disabled={busy}>Paratranz</Button>
        <Button icon="pack" variant="filled" disabled={busy} onClick={() => void run(async () => {
          if (await download(`${locale}.msgpack`, await workspace.pack())) announce('语言包已生成');
        })}>生成语言包</Button>
      </div>
      <div className={'workspace' + (showInspector ? ' show-inspector' : '')}>
        <ClassTree workspace={workspace} selected={selected} onSelect={setSelected} query={query} revision={revision}/>
        <main className="editor">
          {source && translation ? <>
            <div className="editor-heading"><div className="table-title"><Icon name="code" size={22}/><div><h1>{shortName(source.className)}</h1><p>{source.className.replaceAll('/', ' / ')}</p></div></div>
              <span className={'status-pill ' + workspace.status(selected)}>{categories.find(c => c.id === workspace.status(selected))!.label}{translation.manualStatus ? ' · 手动' : ''}</span>
            </div>
            <div className="table-toolbar"><span className="coverage-label"><strong>{counts.filled}</strong> / {counts.total} 处已覆盖</span>
              <mdui-linear-progress value={counts.filled} max={counts.total || 1}/>
              <div className="table-actions"><IconButton icon="undo" label="撤销 Ctrl Z" onClick={() => undo()}/><IconButton icon="redo" label="重做 Ctrl Shift Z" onClick={() => undo(true)}/>
                <Button variant="text" icon="next" onClick={() => table.current?.next()}>下一未填项</Button>
                <span className="context-toggle"><IconButton icon="code" label="展开使用上下文" onClick={() => setShowInspector(!showInspector)}/></span></div>
            </div>
            <TranslationTable source={source} translation={translation} query={query} selectedKey={selectedKey}
              onSelect={selectEntry} onEdit={(key, slot, value) => change(setValue(workspace.translations.get(selected)!, key, slot, value))} tableRef={table}/>
          </> : <div className="empty-inline">{busy ? '正在读取翻译表…' : '从左侧选择一张翻译表'}</div>}
        </main>
        <aside className="inspector" aria-label="使用上下文">
          <div className="inspector-title"><Icon name="code" size={18}/><h2>使用上下文</h2><span className="context-toggle"><IconButton icon="close" label="收起使用上下文" onClick={() => setShowInspector(false)}/></span></div>
          {source && translation && <>
            <div className="inspector-section"><label className="section-label" htmlFor="table-status">工作状态</label>
              <select id="table-status" value={translation.manualStatus ?? 'auto'} onChange={e => change({ ...workspace.translations.get(selected)!, manualStatus: e.target.value === 'auto' ? null : e.target.value as Status })}>
                <option value="auto">自动判断</option>{categories.map(c => <option value={c.id} key={c.id}>手动标记为{c.label}</option>)}
              </select><p className="caption">分类辅助整理工作，语言包按实际填写内容生成。</p>
            </div>
            {selectedEntry && <div className="inspector-section">
              <div className="section-label">原文位置 <span>{selectedEntry.occurrences.length}</span></div>
              {selectedEntry.occurrences.filter(o => selectedOrdinal === undefined || o.ordinal === selectedOrdinal).map(o =>
                <div className="context-block" key={o.ordinal}><div className="context-heading"><span className="ordinal">#{o.ordinal}</span><strong>{o.method}</strong><span>行 {o.line ?? '?'}</span></div>
                  <code className="descriptor">{o.descriptor}</code><div className="location-detail">{o.kind === 'ldc' ? '字符串常量' : '拼接片段'} / 指令 {o.instruction}</div>
                  <pre>{o.context.join('\n')}</pre>
                </div>)}
            </div>}
            <div className="inspector-section migration-section"><div className="section-label">版本迁移 <button onClick={() => void run(restoreMigration)}>读取记录</button></div>
              {currentMigration ? <>
                <p className="caption">{currentMigration.automatic ? '字符串特征精确匹配，已自动迁移。' : currentMigration.decision === 'pending' ? '候选仅供参考，确认后才会写入译文。' : currentMigration.decision === 'rejected' ? '已拒绝本次候选。' : '已确认迁移。'}</p>
                {!currentMigration.automatic && currentMigration.candidates.map(candidate => <div className="candidate" key={candidate.sourceId}>
                  <strong>{shortName(candidate.className)}</strong><span>{Math.round(candidate.score * 100)}% 相似</span><p>{candidate.reason}</p>
                  <button className="text-action" onClick={() => setCandidateView(candidate.sourceId)}>对照旧表及译文</button>
                  <Button variant="outlined" disabled={busy || currentMigration.decision !== 'pending'} onClick={() => void run(() => acceptMigration(candidate.sourceId))}>确认使用</Button>
                </div>)}
                {!currentMigration.automatic && currentMigration.decision === 'pending' && <button className="text-action" onClick={() => void run(() => acceptMigration(null))}>拒绝这些候选</button>}
              </> : <p className="caption">选择旧版工程，沿字符串指纹查找对应表。类名变化不会阻断匹配。</p>}
            </div>
            {!!source.auxiliary.length && <div className="inspector-section"><div className="section-label">只读参考 <span>{source.auxiliary.length}</span></div>
              <p className="caption">字段常量和注解不参与本版改写及完成度计算。</p>{source.auxiliary.map((a, i) => <div className="readonly-item" key={i}><small>{a.kind === 'field' ? '字段' : '注解'} / {a.owner}</small><code>{a.text}</code></div>)}
            </div>}
            <details className="fingerprint"><summary>类指纹</summary><p>主指纹</p><code>{source.primaryFingerprint}</code><p>结构摘要</p><code>{source.structuralDigest}</code></details>
          </>}
        </aside>
      </div>
      <footer className="statusbar"><span><span className={'dot ' + saveState}/>{saveState === 'saving' ? '正在保存…' : saveState === 'error' ? '保存需要处理' : '编辑已保存'}</span>
        <span className="status-path" title={workspace.root}>{workspace.root}</span><span>Ctrl Enter 下一未填项</span><span>{locale}</span></footer>
    </> : <main className="welcome"><div className="welcome-symbol"><Icon name="language" size={52}/></div><h1>让每一句，找到它的译文。</h1>
      <p>打开解出工具生成的工程，按类填表、核对上下文，<br/>将译文带到下一个版本。</p>
      <div><Button icon="folder" variant="filled" onClick={chooseProject}>打开本地工程</Button><Button variant="text" onClick={() => activate(demoWorkspace())}>浏览示例工程</Button></div>
      <div className="welcome-note"><span>原始</span><Icon name="chevron" size={16}/><span>修改</span><Icon name="chevron" size={16}/><span>完成</span><p>你管理状态，工作台辅助判断。</p></div>
    </main>}
    {busy && <div className="busy-indicator" role="status">正在处理…</div>}
    {message && <div className="snackbar" role="status">{message}</div>}
    {error && <Modal title="操作未完成" onClose={() => setError('')}><p className="error-message">{error}</p><div className="modal-actions"><Button variant="filled" onClick={() => setError('')}>知道了</Button></div></Modal>}
    {directoryAction && <Modal title={directoryAction === 'open' ? '打开本地工程' : '选择旧版翻译工程'} onClose={() => setDirectoryAction(null)}>
      <form onSubmit={event => { event.preventDefault(); void run(async () => {
        if (!directoryPath.trim()) return;
        if (directoryAction === 'open') {
          await workspace?.flush();
          activate(await Workspace.open(directoryPath, locale));
        } else await startMigration(directoryPath);
        setDirectoryAction(null);
      }); }}>
        <label className="form-label">工程目录<input autoFocus required aria-label="工程目录" value={directoryPath}
          placeholder="例如 E:\Translations\catalog" onChange={event => setDirectoryPath(event.target.value)}/></label>
        <p className="caption">粘贴本机包含 project.json 的文件夹路径。译文会自动保存到该目录。</p>
        <div className="modal-actions"><Button variant="text" disabled={busy} onClick={() => setDirectoryAction(null)}>取消</Button>
          <button className="directory-submit" type="submit" disabled={busy || !directoryPath.trim()}>{busy ? '正在打开…' : '打开目录'}</button></div>
      </form>
    </Modal>}
    {modal === 'help' && <Modal title="使用翻译工作台" onClose={() => setModal(null)}>
      <p>用 Java 工具的 extract 命令生成工程后，点击“打开工程”并粘贴包含 project.json 的目录路径。</p>
      <ol><li>左侧选择翻译表，在中间填写默认译文。</li><li>展开“处使用”，为不同语境设置序号覆盖。</li><li>默认译文会覆盖所有未单独填写的使用点。</li><li>使用 Paratranz 文件往返，或直接生成语言包。</li></ol>
      <p>空译文和“保留原文”均为有效填写。“清除”恢复未填写或默认继承。输入框离焦或按 Ctrl Enter 后保存。</p>
      <p>搜索 Ctrl F；下一未填项 Ctrl Enter；表级撤销 Ctrl Z，重做 Ctrl Shift Z。输入框内使用系统文本撤销。</p>
      <p>语言包不会刷新宿主已经缓存的字符串，宿主通过 load 显式替换整表。</p>
    </Modal>}
    {candidateView && migration && source && <Modal title="迁移候选对照" wide onClose={() => setCandidateView(null)}>
      <p>{migration.old.sources.find(s => s.id === candidateView)!.className} → {source.className}</p>
      <p className="caption">默认译文只迁移相同原文。变化类的序号覆盖还需使用点上下文唯一对应，无法定位的覆盖保持未填写。</p>
      <div className="candidate-comparison">
        {migration.old.sources.find(s => s.id === candidateView)!.entries.map(entry => {
          const previous = entryFor(migration.old.translations.find(t => t.classId === candidateView) ?? emptyTranslation(source, locale), entry.key);
          const present = source.entries.find(e => e.key === entry.key);
          return <div className="comparison-row" key={entry.key}><div><strong>{entry.key || '空字符串'}</strong>
            <small>{present ? `旧版 ${entry.occurrences.length} 处 / 新版 ${present.occurrences.length} 处` : '新版没有此原文'}</small></div>
            <div><p>{previous.default === null ? '默认未填写' : previous.default.kind === 'keep' ? '保留原文' : previous.default.text || '空译文'}</p>
              {Object.entries(previous.overrides).map(([n, value]) => <small key={n}>#{n} {value.kind === 'keep' ? '保留原文' : value.text || '空译文'}</small>)}
            </div></div>;
        })}
      </div>
    </Modal>}
    {modal === 'language' && <Modal title="工程语言" onClose={() => setModal(null)}><label className="form-label">语言代码<input value={draftLocale} onChange={e => setDraftLocale(e.target.value)} placeholder="zh-CN"/></label>
      <p className="caption">每种语言独立保存翻译表。</p><div className="modal-actions"><Button variant="filled" onClick={() => void run(async () => {
        if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(draftLocale)) throw new Error('请输入有效的语言代码');
        if (workspace) { await workspace.flush(); if (workspace.demo) throw new Error('示例工程固定使用 zh-CN；请打开本地工程以切换语言'); activate(await Workspace.open(workspace.root, draftLocale)); }
        setLocale(draftLocale);
        setModal(null);
      })}>打开此语言</Button></div></Modal>}
    {modal === 'paratranz' && <Modal title="Paratranz 文件往返" onClose={() => setModal(null)}>
      <p>默认译文与每个序号分别导出。导入时根据导出快照、本地译文和返回文件进行三方合并。</p>
      <div className="workflow-choice"><Icon name="export" size={26}/><div><h3>导出标准 JSON</h3><p>同时在工程中保存交换键映射和快照。</p></div><Button disabled={busy} onClick={() => void run(exportParatranz)}>导出词条</Button></div>
      <div className="workflow-choice"><Icon name="import" size={26}/><div><h3>导入 JSON 或 ZIP</h3><p>使用本工程最近一次导出的快照。</p></div><Button disabled={busy} onClick={() => void run(() => importParatranz())}>选择文件</Button></div>
      <button className="text-action" onClick={() => void run(() => importParatranz(true))}>选择其他导出快照，再导入文件</button>
      <button className="text-action" onClick={() => void run(async () => {
        const saved = await workspace!.read(`exchange/${locale}/import-report.json`);
        if (!saved.text) throw new Error('还没有导入报告');
        const report = JSON.parse(saved.text); setImportConflicts(report.conflicts ?? []); setModal(null);
      })}>继续处理上次导入冲突</button>
      <p className="caption">空译文需要 stage ≥ 1；stage 0 的空内容表示未填写。平台 stage 会保留，整表人工分类保持当前值。</p>
    </Modal>}
    {external && <Modal title={`文件在外部发生了修改（剩余 ${externalConflicts.length} 项）`} wide>
      <p>本地编辑尚未覆盖磁盘。核对差异后选择要保留的版本。</p><code className="conflict-path">{external.path}</code>
      <div className="diff-grid">{[['上次读取', external.base], ['当前编辑', stableJson(workspace!.translations.get(external.classId))], ['磁盘文件', external.remote.text]].map(([label, text]) =>
        <div key={label}><h3>{label}</h3><pre>{text ?? '文件不存在'}</pre></div>)}</div>
      <div className="modal-actions"><Button onClick={() => void run(async () => {
        const result = await workspace!.resolveExternal(external, 'remote'); histories.current.delete(result.classId);
        setExternalConflicts(previous => previous.slice(1)); setRevision(n => n + 1); setSaveState('saved');
      })}>使用磁盘版本</Button><Button variant="filled" onClick={() => void run(async () => {
        await workspace!.resolveExternal(external, 'local'); setExternalConflicts(previous => previous.slice(1)); setRevision(n => n + 1);
      })}>保留当前编辑</Button></div>
    </Modal>}
    {!!importConflicts.length && !external && <Modal title={`处理导入冲突（剩余 ${importConflicts.length} 项）`} wide onClose={() => setImportConflicts([])}>
      <p className="conflict-source">{importConflicts[0].key || '空字符串'} / {importConflicts[0].slot === 'default' ? '默认译文' : '#' + importConflicts[0].slot}</p>
      <div className="diff-grid">{(['base', 'local', 'incoming'] as const).map((kind, i) => <div key={kind}><h3>{['导出时', '本地现状', '平台返回'][i]}</h3><pre>{stableJson(importConflicts[0][kind])}</pre></div>)}</div>
      <div className="modal-actions"><Button onClick={() => void run(() => resolveConflict(importConflicts[0], 'local'))}>保留本地</Button>
        <Button variant="filled" onClick={() => void run(() => resolveConflict(importConflicts[0], 'incoming'))}>使用平台返回</Button></div>
    </Modal>}
  </div>;
}
