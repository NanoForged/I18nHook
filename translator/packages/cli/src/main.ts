#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
  pack, migrate, confirmMigration, paratranzExport, paratranzImport, readParatranz, resolveImport, stableJson,
  type ExchangeSnapshot,
} from '@i18nhook/data';
import { atomic, loadProject, saveTranslations, within } from './files.js';

async function main(): Promise<void> {
  const command = process.argv[2];
  if (!command || command === '--help') {
    console.log(`I18nHook data CLI
  pack --project DIR --locale zh-CN --output zh-CN.msgpack
  paratranz-export --project DIR --locale zh-CN --output terms.json [--snapshot FILE]
  paratranz-import --project DIR --locale zh-CN --input terms.json|export.zip [--snapshot FILE] [--resolution choices.json]
  migrate --from OLD --project NEW --locale zh-CN [--decisions choices.json]
Import choices: {"exchange-key":"local"|"incoming"}.
Migration choices: {"target-class-id":"candidate-source-id"|null}.
Unresolved conflicts/candidates are written to reports and never activated.`);
    return;
  }
  const { values: opts } = parseArgs({ args: process.argv.slice(3), options: Object.fromEntries(
    ['project', 'locale', 'output', 'input', 'snapshot', 'from', 'decisions', 'resolution'].map(name => [name, { type: 'string' as const }])),
  });
  const required = (key: string) => {
    const value = opts[key];
    if (typeof value !== 'string') throw new Error(`Required --${key}`);
    return value;
  };
  const project = await loadProject(required('project'), required('locale'));
  const defaultSnapshot = await within(project.root, `exchange/${project.locale}/snapshot.json`);
  switch (command) {
    case 'pack':
      await atomic(required('output'), pack(project, project.locale));
      console.log('Language pack written');
      break;
    case 'paratranz-export': {
      const exported = await paratranzExport(project, project.locale);
      const snapshotFile = typeof opts.snapshot === 'string' ? opts.snapshot : defaultSnapshot;
      // Save a snapshot alongside every export; avoid overwriting a previous snapshot accidentally.
      await atomic(snapshotFile, stableJson(exported.snapshot));
      await atomic(required('output'), stableJson(exported.rows));
      console.log(`Exported ${exported.rows.length} rows; snapshot ${snapshotFile}`);
      break;
    }
    case 'paratranz-import': {
      const snapshot = JSON.parse(await readFile(typeof opts.snapshot === 'string' ? opts.snapshot : defaultSnapshot, 'utf8')) as ExchangeSnapshot;
      const imported = paratranzImport(project, snapshot, readParatranz(await readFile(required('input'))));
      const resolutions = typeof opts.resolution === 'string' ? JSON.parse(await readFile(opts.resolution, 'utf8')) as Record<string, string> : {};
      const unresolved = [];
      for (const conflict of imported.report.conflicts) {
        const choice = resolutions[conflict.id];
        if (choice !== 'local' && choice !== 'incoming') { unresolved.push(conflict); continue; }
        const index = imported.translations.findIndex(t => t.classId === conflict.classId);
        const current = index < 0 ? project.translations.find(t => t.classId === conflict.classId)! : imported.translations[index];
        const resolved = resolveImport(current, conflict, choice);
        if (index < 0) imported.translations.push(resolved); else imported.translations[index] = resolved;
      }
      imported.report.conflicts = unresolved;
      await saveTranslations(project, imported.translations);
      const reportPath = await within(project.root, `exchange/${project.locale}/import-report.json`);
      await atomic(reportPath, stableJson(imported.report));
      console.log(`Applied ${imported.report.applied}; unresolved ${unresolved.length}; rejected ${imported.report.rejected.length}. Report: ${reportPath}`);
      if (unresolved.length || imported.report.rejected.length) process.exitCode = 2;
      break;
    }
    case 'migrate': {
      const old = await loadProject(required('from'), project.locale);
      const result = migrate(old, project, project.locale);
      const decisions = typeof opts.decisions === 'string' ? JSON.parse(await readFile(opts.decisions, 'utf8')) as Record<string, string | null> : {};
      for (const item of result.plan.items) if (!item.automatic && Object.hasOwn(decisions, item.targetId)) {
        const translation = confirmMigration(old, { ...project, translations: result.translations }, result.plan, item.targetId, decisions[item.targetId]);
        if (translation) {
          result.translations = result.translations.filter(t => t.classId !== translation.classId);
          result.translations.push(translation);
        }
      }
      await saveTranslations(project, result.translations);
      const planPath = await within(project.root, `migration/${project.locale}/session.json`);
      await atomic(planPath, stableJson({ oldProjectPath: path.resolve(old.root), plan: result.plan }));
      console.log(`Migrated ${result.plan.items.filter(i => i.decision === 'accepted').length}; pending ${result.plan.items.filter(i => i.decision === 'pending').length}. ${planPath}`);
      break;
    }
    default: throw new Error(`Unknown command: ${command}`);
  }
}
main().catch(error => { console.error(`i18nhook-data: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; });
