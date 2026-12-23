import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { z } from 'zod';
import { ManifestSchema, SourceSchema, SummarySchema, TranslationSchema, ExchangeSnapshotSchema, stableJson } from '../packages/data/dist/index.js';
const output = fileURLToPath(new URL('../../contracts/', import.meta.url));
await mkdir(output, { recursive: true });
for (const [name, schema] of [['project', ManifestSchema], ['source', SourceSchema], ['summary', SummarySchema], ['translation', TranslationSchema], ['exchange-snapshot', ExchangeSnapshotSchema]]) {
  await writeFile(path.join(output, `${name}.schema.json`), stableJson(z.toJSONSchema(schema)));
}
