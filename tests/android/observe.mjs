// Read-only ADB measurements. No package install, stop, relaunch or log reset.
// Usage: node tests/android/observe.mjs <scenario> [seconds] > samples.ndjson
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export const app = 'com.dskmv.app';
export const shell = command => execFileSync('adb', ['shell', command], {
  encoding: 'utf8', timeout: 15_000, maxBuffer: 8 * 1024 * 1024
}).trim();

export function hostPid() {
  const pid = shell(`pidof ${app} || :`);
  if (pid === '') return null;
  if (!/^\d+$/.test(pid)) throw new Error('Expected one DSK host PID. Check Android profiles.');
  return Number(pid);
}

// The WebView zygote is not the app. Nor is the first sandbox found by ps
// necessarily ours. Require a DSK component or client in the SAME service.
export function rendererPids(services, host) {
  const found = new Set();
  for (const record of services.split(/^\s*\* ServiceRecord\{/m).slice(1)) {
    const component = record.split('\n', 1)[0];
    if (!component.includes(` ${app}/`) && !record.includes(` ${host}:${app}/`)) continue;
    const proc = record.match(/\bapp=ProcessRecord\{\S+\s+(\d+):[^/\s]+:sandboxed_process[^/\s]*\//);
    if (proc) found.add(Number(proc[1]));
  }
  return [...found].sort((a, b) => a - b);
}

// Keep unavailable fields null, never a misleading zero. Check the identity
// again because the process can die between service discovery and meminfo.
export function parseMemory(text, pid, role) {
  const header = text.match(/MEMINFO in pid\s+(\d+)\s+\[([^\]]+)\]/);
  const matches = Number(header?.[1]) === pid && (role === 'host'
    ? header[2] === app : header[2].includes(':sandboxed_process'));
  const value = regex => {
    const match = matches && text.match(regex);
    return match ? Number(match[1]) : null;
  };
  return { pid, pssKb: value(/TOTAL PSS:\s*(\d+)/), rssKb: value(/TOTAL RSS:\s*(\d+)/) };
}

function sample() {
  const started = Date.now();
  const deviceTime = shell('date -u +%Y-%m-%dT%H:%M:%S.%3NZ');
  const pid = hostPid();
  const focus = shell('dumpsys activity activities').match(/(?:topResumedActivity|mResumedActivity)\s*[:=]\s*(ActivityRecord\{[^\n]+)/);
  const resumed = focus ? focus[1].includes(` ${app}/`) : null;
  const available = shell('cat /proc/meminfo').match(/MemAvailable:\s+(\d+)/);
  const pids = pid ? rendererPids(shell('dumpsys activity services'), pid) : [];
  // --local uses system_server's table without asking ActivityThread to GC
  // or relying on an IPC response from a WebView sandbox under pressure.
  const read = (id, role) => parseMemory(shell(`dumpsys meminfo --local -s ${id}`), id, role);
  const host = pid ? read(pid, 'host') : null;
  const renderers = pids.map(id => read(id, 'renderer'));
  return {
    at: new Date(started).toISOString(), deviceTime, resumed,
    memAvailableKb: available ? Number(available[1]) : null, host, renderers,
    sampleMs: Date.now() - started
  };
}

export async function observe(id, seconds, onSample, beforeSample) {
  const start = performance.now();
  for (let t = 0; t <= seconds; t += 5) {
    await delay(Math.max(0, start + 1000 * t - performance.now()));
    if (beforeSample) await beforeSample(t);
    onSample({ id, t, ...sample() });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const id = process.argv[2];
  const seconds = Number(process.argv[3] ?? 65);
  if (!id || !Number.isInteger(seconds) || seconds < 0 || seconds % 5 !== 0) {
    throw new Error('Usage: node tests/android/observe.mjs <scenario> [seconds, multiple of 5]');
  }
  await observe(id, seconds, row => console.log(JSON.stringify(row)));
}
