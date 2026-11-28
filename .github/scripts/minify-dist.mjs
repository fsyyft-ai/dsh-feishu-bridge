/*
 * Copyright (c) 2027 fsyyft-ai
 * Licensed under the MIT License. See the LICENSE file in the project root.
 * SPDX-License-Identifier: MIT
 */

import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { minify } from 'terser';

const dist = fileURLToPath(new URL('../../dist/', import.meta.url));
const entries = await readdir(dist, { recursive: true, withFileTypes: true });
const scripts = entries.filter(entry => entry.isFile() && entry.name.endsWith('.js'));
if (scripts.length === 0) throw new Error(`No JavaScript build output in ${dist}`);

for (const entry of scripts) {
  const path = join(entry.parentPath, entry.name);
  const source = await readFile(path, 'utf8');
  const { code } = await minify(source, {
    ecma: 2024,
    // Web is a classic script. Keep ESM top-level bindings intact as well.
    module: false,
    compress: false,
    mangle: { toplevel: false, properties: false },
    keep_fnames: true,
    keep_classnames: true,
    format: { comments: /copyright|licensed under|SPDX-License-Identifier|@license|@preserve|^!/i },
    sourceMap: false,
  });
  if (code === undefined) throw new Error(`Terser did not emit JavaScript for ${path}`);
  await writeFile(path, `${code}\n`);
}
