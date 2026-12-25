import { cp, mkdir, readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { extractTraceJVMRuntimeArchive } from '@tracecode/tracejvm/runtime-package';

const require = createRequire(import.meta.url);
const out = process.argv[2];
const packageDir = name => dirname(require.resolve(name + '/package.json'));
await mkdir(out, { recursive: true });
const monaco = packageDir('monaco-editor');
await cp(join(monaco, 'min/vs'), join(out, 'vs'), { recursive: true });
await cp(join(monaco, 'LICENSE'), join(out, 'vs/LICENSE'));
for (const file of ['pyodide.js', 'pyodide.asm.js', 'pyodide.asm.wasm', 'pyodide-lock.json', 'python_stdlib.zip']) {
  await cp(join(packageDir('pyodide'), file), join(out, 'python', file));
}
const jvm = packageDir('@tracecode/tracejvm');
const release = join(jvm, 'runtime-release');
const manifest = JSON.parse(await readFile(join(release, 'manifest.json')));
const destination = join(out, 'java');
await extractTraceJVMRuntimeArchive({
  archivePath: join(release, manifest.archive.path), destination, files: manifest.files
});
for (const profile of ['server', 'spring-server']) {
  await rm(join(destination, 'profiles', profile), { recursive: true, force: true });
}
for (const file of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) {
  await cp(join(jvm, file), join(destination, file));
}
