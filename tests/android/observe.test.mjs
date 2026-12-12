import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseMemory, rendererPids } from './observe.mjs';

const renderer = 'com.android.webview:sandboxed_process0:org.chromium.content.app.SandboxedProcessService0:0';
const service = (owner, pid, client) => `
  * ServiceRecord{abc u0 ${owner}/org.chromium.content.app.SandboxedProcessService0:0}
    app=ProcessRecord{def ${pid}:${renderer}/u0i1}
    * Client AppBindRecord{abc ProcessRecord{fed ${client}/u0a12}}
`;

test('separates DSK renderers from other WebViews, unrelated services and stale clients', () => {
  const dump = service('com.other.app', 120, '41:com.other.app') +
    service('com.android.webview', 121, '140:com.dskmv.app') +
    service('com.android.webview', 122, '40:com.dskmv.app.debug') +
    service('com.android.webview', 124, '40:com.dskmv.app') +
    service('com.dskmv.app', 123, '40:com.dskmv.app') +
    service('com.dskmv.app', 123, '40:com.dskmv.app') +
    service('com.dskmv.app', 125, '40:com.dskmv.app').replace(renderer, 'com.dskmv.app:live');
  assert.deepEqual(rendererPids(dump, 40), [123, 124]);
  assert.deepEqual(rendererPids('unavailable', 40), []);
});

test('reads Android PSS and RSS independently, checking the process at sampling time', () => {
  const summary = `** MEMINFO in pid 42 [${renderer}] **
    TOTAL PSS:   9876            TOTAL RSS:    12345          TOTAL SWAP PSS:   456`;
  assert.deepEqual(parseMemory(summary, 42, 'renderer'), { pid: 42, pssKb: 9876, rssKb: 12345 });
  assert.equal(parseMemory(summary, 41, 'renderer').pssKb, null);
  assert.equal(parseMemory(summary, 42, 'host').pssKb, null);
  assert.deepEqual(parseMemory('No process found', 42, 'renderer'), { pid: 42, pssKb: null, rssKb: null });
  const host = '** MEMINFO in pid 41 [com.dskmv.app] **\n TOTAL PSS: 10789';
  assert.deepEqual(parseMemory(host, 41, 'host'), { pid: 41, pssKb: 10789, rssKb: null });
});
