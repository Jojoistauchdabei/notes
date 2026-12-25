const url = path => new URL(path, self.location.href).href;
const write = text => postMessage({ text });

async function python(source) {
  importScripts('python/pyodide.js');
  const py = await loadPyodide({ indexURL: url('python/'), stdout: write, stderr: write });
  await py.runPythonAsync(source);
}

async function java(source) {
  const { TraceJVMCompiler, TraceJVMEngine } = await import('./java/browser-client.js');
  const core = url('java/profiles/core');
  const compiler = new TraceJVMCompiler({
    assets: { baseUrl: url('java/compiler') },
    platformArchiveUrl: core + '/jdk23.jar'
  });
  await compiler.initialize();
  const compiled = await compiler.compile({ sources: [{ path: 'Main.java', content: source }] });
  if (!compiled.program) throw new Error(compiled.stderr || compiled.status);
  const runner = new TraceJVMEngine({
    assets: { runtimeProfileBaseUrls: { core }, wasmUrl: url('java/bjvm_main.wasm') }
  });
  await runner.initialize();
  const result = await runner.run({ program: compiled.program, mainClass: 'Main', args: [] });
  if (result.stdout) write(result.stdout.trimEnd());
  if (result.stderr) write(result.stderr.trimEnd());
  if (result.status !== 'completed' || result.exitCode) throw new Error(result.status + ' (' + result.exitCode + ')');
}

onmessage = async ({ data }) => {
  try {
    await (data.language === 'python' ? python : java)(data.source);
    postMessage({ done: true });
  } catch (error) {
    postMessage({ error: String(error) });
  }
};
