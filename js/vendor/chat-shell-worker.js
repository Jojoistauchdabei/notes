// just-bash 3.6.5, npm package dist/bundle/browser.js (Apache-2.0).
import { Bash } from './just-bash.js';

const shell = new Bash({
  cwd: '/work', files: { '/work/.keep': '' },
  executionLimits: {
    maxCommandCount: 500, maxLoopIterations: 5000,
    maxFileSystemBytes: 8388608, maxOutputSize: 65536,
  },
});
let cwd = '/work';
self.onmessage = async ({ data }) => {
  try {
    const { stdout, stderr, exitCode, env } = await shell.exec(data, { cwd });
    cwd = env.PWD || cwd;
    self.postMessage({ stdout: stdout.slice(0, 4000), stderr: stderr.slice(0, 1500), exitCode, cwd });
  } catch (error) {
    self.postMessage({ stderr: String(error).slice(0, 500), exitCode: 1 });
  }
};
