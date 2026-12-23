import { emptyTranslation, setValue, TranslationSchema, type Manifest, type SourceClass } from '@i18nhook/data';
import { Workspace } from './workspace';
const hash = (n: number) => n.toString(16).padStart(64, '0');
export function demoWorkspace(): Workspace {
  const names = ['campaign/RelayDialog', 'campaign/NavigationPanel', 'campaign/FleetStatus', 'campaign/TradeMenu',
    'combat/CombatMessages', 'combat/TargetPanel', 'ui/SettingsDialog', 'ui/KeyBindings', 'ui/SaveDialog',
    'world/SurveyReport', 'world/OrbitTooltip', 'world/PlanetDetails'];
  const texts = [
    ['Incoming transmission', 'Establishing a connection…', 'Accept', 'Decline', 'Signal strength: ', 'Waiting for response', 'No signal', 'Connection closed', ''],
    ['Set course', 'Destination: ', 'Distance: ', 'Light years', 'Cancel navigation'],
    ['Fleet status', 'Ready', 'Needs repairs', 'Supplies remaining: '],
  ];
  const sources: SourceClass[] = names.map((name, n) => ({
    schemaVersion: 1, id: 'demo.relay:' + hash(n + 1), namespace: 'demo.relay',
    primaryFingerprint: hash(n + 1), structuralDigest: hash(n + 100), nameDigest: hash(n + 200),
    className: name, entryName: name + '.class', classSha256: hash(n + 300),
    minHash: Array.from({ length: 128 }, (_, i) => n * 128 + i),
    entries: (texts[n] ?? ['Open', 'Close', 'Continue', 'Back']).map((key, k) => ({
      key, occurrences: Array.from({ length: k === 2 ? 3 : 1 }, (_, ordinal) => ({
        ordinal, kind: k === 4 ? 'concat' as const : 'ldc' as const,
        method: ordinal === 0 ? 'render' : 'onAction', descriptor: '()V', methodShape: '()V',
        instruction: 12 + k * 7 + ordinal * 5, line: 48 + k * 3 + ordinal, fragment: 0,
        context: ['ALOAD:0', 'LDC:text', 'INVOKEVIRTUAL:(L;)V', 'RETURN'],
      })),
    })),
    auxiliary: n === 0 ? [{ kind: 'field' as const, owner: 'CHANNEL:Ljava/lang/String;', text: 'relay.channel' }] : [],
  }));
  const manifest: Manifest = {
    schemaVersion: 1, fingerprintAlgorithm: 'ordered-text-v1', structureAlgorithm: 'shape-v1',
    projectId: hash(999), namespace: 'demo.relay', inputSha256: hash(998),
    classes: sources.map((s, n) => ({ id: s.id, primaryFingerprint: s.primaryFingerprint,
      structuralDigest: s.structuralDigest, nameDigest: s.nameDigest, className: s.className,
      source: `sources/${n}.json`, summary: `summaries/${n}.json`, translationFile: `${n}.json`,
      keyCount: s.entries.length, siteCount: s.entries.reduce((a, e) => a + e.occurrences.length, 0) })),
    capabilities: { supported: ['ldc', 'concat'], readOnly: ['field', 'annotation'], readOnlyCount: 1 },
  };
  const workspace = new Workspace('示例工程 / Relay', manifest, 'zh-CN', true);
  for (const [n, source] of sources.entries()) {
    workspace.sources.set(source.id, source);
    workspace.summaries.set(source.id, { id: source.id, entries: source.entries.map(e => ({ key: e.key, count: e.occurrences.length })) });
    let translation = emptyTranslation(source, 'zh-CN');
    if (n === 0) {
      translation = setValue(translation, 'Incoming transmission', 'default', { kind: 'text', text: '收到通讯' });
      translation = setValue(translation, 'Establishing a connection…', 'default', { kind: 'text', text: '正在建立连接…' });
      translation = setValue(translation, 'Accept', 'default', { kind: 'text', text: '接受' });
      translation = setValue(translation, 'Accept', 1, { kind: 'text', text: '接听通讯' });
    } else if (n >= 8) for (const e of source.entries)
      translation = setValue(translation, e.key, 'default', { kind: 'keep' });
    else if (n === 2 || n === 5) translation = setValue(translation, source.entries[0].key, 'default', { kind: 'text', text: '舰队状态' });
    workspace.translations.set(source.id, translation);
  }
  const stored = localStorage.getItem('i18nhook-demo');
  if (stored) try {
    for (const item of JSON.parse(stored)) {
      const parsed = TranslationSchema.parse(item);
      if (workspace.translations.has(parsed.classId)) workspace.translations.set(parsed.classId, parsed);
    }
  } catch { localStorage.removeItem('i18nhook-demo'); }
  return workspace;
}
