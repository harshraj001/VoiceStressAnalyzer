import { test, before, after, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import type { AddressInfo } from "node:net";
import express from "express";
import { registerRoutes } from "./routes";

// AssemblyAI is stood in for here, so no recording leaves the computer.
const realFetch = globalThis.fetch;
let transcript: Record<string, unknown>;
let base = "";
let close = () => {};
const logged: string[] = [];

const leftovers = () => fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith("voiceease-"));

before(async () => {
  for (const level of ["log", "warn", "error"] as const) {
    mock.method(console, level, (...words: unknown[]) => void logged.push(words.map(String).join(" ")));
  }
  globalThis.fetch = (async (url: any, options: any) => {
    const address = String(url?.url ?? url);
    if (address.startsWith("http://127.0.0.1")) return realFetch(url, options);
    if (address.includes("/upload")) return Response.json({ upload_url: "https://example.com/a" });
    return Response.json({ id: "1", ...transcript });
  }) as typeof fetch;

  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json());
  const server = await registerRoutes(app);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});
after(() => {
  close();
  globalThis.fetch = realFetch;
});

let visitor = 0;
beforeEach(() => {
  visitor++;
  logged.length = 0;
  process.env.ASSEMBLYAI_API_KEY = "test";
  delete process.env.GEMINI_API_KEY;
});

const analyze = () => {
  const form = new FormData();
  form.append("audio", new Blob([new Uint8Array(8192)]), "a.wav");
  return fetch(`${base}/api/analyze-voice`, {
    method: "POST",
    body: form,
    headers: { "X-Forwarded-For": `10.0.0.${visitor}` },
  });
};

test("fast speech counts as fast, from the real length of the recording", async () => {
  // 40 words in 10 seconds is 240 words a minute
  transcript = { status: "completed", text: "word ".repeat(40), audio_duration: 10, sentiment_analysis_results: [] };
  const answer = await analyze();
  assert.equal(answer.status, 200);
  assert.equal((await answer.json()).speechPaceScore, 90);
  assert.deepEqual(leftovers(), []);
});

test("the same recording always gives the same result", async () => {
  transcript = { status: "completed", text: "I am worried about the exam tomorrow.", audio_duration: 4 };
  assert.deepEqual(await (await analyze()).json(), await (await analyze()).json());
});

test("a failed analysis says so, and the recording is deleted", async () => {
  transcript = { status: "error", error: "bad audio" };
  const answer = await analyze();
  assert.equal(answer.status, 502);
  assert.equal((await answer.json()).stressLevel, undefined);
  assert.deepEqual(leftovers(), []);
});

test("silence and a missing key are explained", async () => {
  transcript = { status: "completed", text: "", audio_duration: 3 };
  assert.equal((await analyze()).status, 422);
  delete process.env.ASSEMBLYAI_API_KEY;
  assert.equal((await analyze()).status, 503);
});

test("what people say is not written to the log", async () => {
  transcript = { status: "completed", text: "my private secret words", audio_duration: 2 };
  await analyze();
  await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: "my private secret message" }),
  });
  assert.ok(!logged.join("\n").includes("private secret"));
});

test("one visitor cannot use up the voice service", async () => {
  transcript = { status: "completed", text: "hello there", audio_duration: 2 };
  for (let i = 0; i < 10; i++) assert.equal((await analyze()).status, 200);
  assert.equal((await analyze()).status, 429);
});
