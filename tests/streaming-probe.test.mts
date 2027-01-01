import test from "node:test";
import assert from "node:assert/strict";
import { createStreamProbe, createStreamSampler } from "../src/services/streaming-probe.ts";
import type { StreamRegion } from "../src/services/streaming.ts";

const japan = { name: "JapanEast", baseUri: "https://japaneast.gssv-play-prod.xboxlive.com/" };
const korea = { name: "KoreaCentral", baseUri: "https://koreacentral.gssv-play-prod.xboxlive.com/" };

test("sample replies are bounded and cancellation discards late webpage measurements", async () => {
  const sampler = createStreamSampler(async () => true);
  const run = new AbortController();
  const first = sampler.sample(japan.baseUri, run.signal);
  assert.equal(sampler.handle(JSON.stringify({channel:"xbox-library-sample",id:1,latency:-1})),false);
  assert.equal(sampler.handle(JSON.stringify({channel:"xbox-library-sample",id:1,latency:0})),true);
  assert.equal(await first,0);
  const second = sampler.sample(korea.baseUri, run.signal);
  run.abort();
  assert.equal(await second,null);
  sampler.handle(JSON.stringify({channel:"xbox-library-sample",id:2,latency:30}));
  await sampler.stop();
});

test("native progress sorts measured values and stale results cannot replace a new login", async () => {
  const calls: { progress: (rows: StreamRegion[]) => void; signal: AbortSignal;
    resolve: (rows: StreamRegion[]) => void }[] = [];
  let rows: StreamRegion[] = [];
  const probe = createStreamProbe((_regions, progress, signal) => new Promise(resolve => {
    calls.push({ progress, signal, resolve });
  }), value => { rows = value; });
  const first = probe.start([japan, korea]);
  calls[0].progress([{ name: korea.name, latency: 0 }]);
  assert.equal(rows[0].name, korea.name);
  const second = probe.start([japan]);
  assert.equal(calls[0].signal.aborted, true);
  calls[0].progress([{ name: korea.name, latency: 1 }]);
  calls[0].resolve([{ name: korea.name, latency: 1 }]);
  await first;
  assert.deepEqual(rows, [japan]);
  assert.equal(calls[1].signal.aborted, false);
  calls[1].resolve([{ name: japan.name, latency: 15 }]);
  await second;
  assert.deepEqual(rows, [{ ...japan, latency: 15 }]);
  calls[1].progress([{ name: japan.name, latency: 999 }]);
  assert.equal(rows[0].latency, 15);
});

test("navigation or disposal aborts the native request and suppresses late callbacks", async () => {
  let finish!: (rows: StreamRegion[]) => void;
  let progress!: (rows: StreamRegion[]) => void;
  let signal!: AbortSignal;
  const published: StreamRegion[][] = [];
  const probe = createStreamProbe((_regions, report, stop) => new Promise(resolve => {
    finish = resolve; progress = report; signal = stop;
  }), rows => published.push(rows));
  const work = probe.start([japan]);
  probe.stop();
  assert.equal(signal.aborted, true);
  progress([{ name: japan.name, latency: 2 }]);
  finish([{ name: japan.name, latency: 3 }]);
  await work;
  assert.equal(published.length, 1);
});

test("a failed measurement preserves completed results and marks remaining entries unmeasurable", async () => {
  let rows: StreamRegion[] = [];
  const probe = createStreamProbe(async (_regions, progress) => {
    progress([{ name: korea.name, latency: 12 }]);
    throw new Error("transport unavailable");
  }, value => { rows = value; });
  await probe.start([japan, korea]);
  assert.deepEqual(rows, [{ ...korea, latency: 12 }, { ...japan, latency: null }]);
});
