// Standalone Practice images keep separate build contexts. Never overwrite a running tree.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const files = [
  "test-work-runtime.js",
  "test-state-runtime.js",
  "test-practice-observation.js",
  "test-practice-history.js",
  "test-practice-student-progress.js"
];
export async function plan() {
  const outputs = new Map();
  for (const name of files) {
    const source = await readFile(new URL('../../backend/src/' + name, import.meta.url), 'utf8');
    for (const product of ['reading-practice', 'listening-practice']) {
      let content = source;
      if (product === 'listening-practice' && name === 'test-practice-history.js') {
        // Lesson 15 needs the assigned route even in a compact historical row.
        const anchor = "const fields=['id',";
        if (source.split(anchor).length !== 2 || /const fields=\[[^\]]*'route'/.test(source))
          throw Error('Review the Listening history projection before packaging');
        content = source.replace(anchor, "const fields=['route','id',");
      }
      outputs.set(product + '/src/' + name, content);
    }
  }
  return outputs;
}

export async function sync(mode, destination) {
  if (!['--check','--export'].includes(mode) || !destination)
    throw Error('Expected --check EXISTING_PRODUCTS or --export NEW_DIRECTORY');
  const outputs = await plan();
  const root = resolve(destination);
  if (mode === '--export') {
    await mkdir(root);
    for (const product of ['reading-practice','listening-practice'])
      await mkdir(join(root, product, 'src'), {recursive:true});
    for (const [name, content] of outputs)
      await writeFile(join(root, name), content, {flag:'wx'});
  }
  const drift = [];
  for (const [name, content] of outputs) {
    try {
      if (!(await readFile(join(root, name))).equals(Buffer.from(content))) drift.push(name);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      drift.push(name);
    }
  }
  if (drift.length) throw Error('Practice runtime mismatch: ' + drift.join(', '));
  return outputs.size;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv.length !== 4) throw Error('Supply exactly a mode and a directory');
  console.log('Verified', await sync(process.argv[2], process.argv[3]), 'Practice modules');
}
