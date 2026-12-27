// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Marco Gernand

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { Mailbox } from '../src/mailbox.js';
import { EvidenceLog, evidenceVerifyFromConfig } from '../src/evidence.js';
import { setup, SYNTHETIC_TOKEN, writes } from './helpers.js';

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const input = { number: 7, body: 'Private synthetic content' };
const unknown = { code: 'UNKNOWN_OUTCOME' };

async function lost(t, perform = (m) => m.comment(input)) {
  const base = setup(t);
  const { gh, mailbox, receipts } = base;
  gh.addIssue(7, { pull: { sha: 'a'.repeat(40) }, labels: [{ name: 'to:agent-a' }] });
  gh.dropNextWrite = true;
  await assert.rejects(perform(mailbox), unknown);
  const [{ key }] = receipts.unresolved();
  gh.calls.length = 0;
  return { ...base, key, confirm: () => receipts.resolve(key, 'CONFIRMED', mailbox) };
}

test('CLI demo: offline list, verified resolution, signed abandonment and no secrets', async (t) => {
  const { dir, config, gh, key, receipts, mailbox } = await lost(t);
  const { repository, agent, receiptsFile, evidenceFile } = config;
  const serverLog = new EvidenceLog(evidenceFile, config.evidenceKeyFile);
  const cfg = dir + '/config.json';
  fs.writeFileSync(cfg, JSON.stringify({ repository, agent, receiptsFile }));
  const bootstrap = dir + '/fake.mjs';
  fs.writeFileSync(bootstrap, `
    import { fakeGitHub } from '${new URL('./fake-github.js', import.meta.url)}';
    const fake = fakeGitHub({ login: 'agent-a-bot' });
    fake.state.addIssue(7, { state: 'closed' });
    fake.state.comments = new Map(${JSON.stringify([...gh.comments])});
    globalThis.fetch = (url, opts) => {
      if (opts.method !== 'GET') throw Error('unexpected write');
      return fake.fetch(url, opts);
    };`);
  function cli(args, status = 0) {
    const env = args.includes('--confirmed') ? { AGENT_POSTBOX_TOKEN: SYNTHETIC_TOKEN } : {};
    const run = spawnSync(process.execPath, ['--import', pathToFileURL(bootstrap).href, 'src/cli.js', '--config', cfg, 'receipts', ...args],
      { encoding: 'utf8', timeout: 15000, killSignal: 'SIGKILL', env, cwd: new URL('../', import.meta.url) });
    assert.equal(run.status, status, run.stderr);
    assert.doesNotMatch(run.stdout + run.stderr, /Private synthetic|synthetic-test-token/);
    const out = JSON.parse(status ? run.stderr : run.stdout);
    if (process.env.POSTBOX_DEMO && !status) t.diagnostic('receipts ' + args.join(' ') + ' => ' + JSON.stringify(out));
    return out;
  }
  const raw = read(receiptsFile);
  const original = raw.receipts[key];
  original.attemptedAt = '2000-01-01T00:00:00Z';
  original.reason = SYNTHETIC_TOKEN;
  original.target.extra = input.body;
  delete original.expected; // v1 fixture
  delete original.attemptId;
  fs.writeFileSync(receiptsFile, JSON.stringify(raw));
  const [row] = cli(['list']);
  assert.ok(row.age_seconds > 86400);
  assert.deepEqual(row, { key, kind: 'comment', target: { number: 7 }, state: 'ATTEMPTED',
    age_seconds: row.age_seconds, outcome: 'unknown', readback: 'not checked' });
  assert.equal(fs.existsSync(evidenceFile), false);
  cli(['resolve', key], 2);
  cli(['resolve', key, '--as', 'confirmed', '--as', 'failed'], 2);
  cli(['resolve', key, '--abandoned', '--confirmed'], 2);
  cli(['resolve', SYNTHETIC_TOKEN, '--abandoned'], 2);
  assert.deepEqual(read(receiptsFile), raw);
  const [comment] = gh.comments.values();
  gh.comments.set(comment.id + 1, { ...comment, id: comment.id + 1 });
  await assert.rejects(mailbox.comment(input), unknown);
  assert.deepEqual(read(receiptsFile), raw);
  gh.comments.delete(comment.id + 1);
  const entry = cli(['resolve', key, '--confirmed']);
  assert.equal(entry.original_sha256, sha(JSON.stringify([key, original])));
  assert.equal(entry.observation.state, 'closed');
  assert.equal(entry.observation.body_sha256, sha([...gh.comments.values()][0].body));
  assert.match(entry.observation.result.url, /issues\/7#issuecomment-\d+$/);
  assert.deepEqual(read(receiptsFile).receipts[key], original);
  assert.deepEqual(read(receiptsFile).resolutions[entry.original_sha256], entry);
  assert.equal((await mailbox.comment(input)).replay, true);
  cli(['resolve', key, '--abandoned'], 2);
  const other = 'b'.repeat(32);
  receipts.attempt(other, { kind: 'labels', agent, target: { number: 7 } }, null);
  receipts.markUnverified(other, input.body);
  assert.equal(cli(['list'])[0].state, 'UNVERIFIED');
  const abandoned = cli(['resolve', other, '--abandoned']);
  assert.equal(abandoned.observation, null);
  assert.deepEqual(cli(['list']), []);
  serverLog.append({ event: 'ATTEMPTED', call_id: 'next' });
  assert.equal(evidenceVerifyFromConfig(config).ok, true);
  const log = fs.readFileSync(evidenceFile, 'utf8');
  assert.doesNotMatch(log, /Private synthetic|synthetic-test-token/);
  const events = log.trim().split('\n').map(JSON.parse);
  assert.deepEqual(events.slice(0, 2).map((e) => [e.event, e.by, e.decision, e.call_id, e.result_sha256]), [
    ['RESOLVED', 'human', 'CONFIRMED', key, sha(JSON.stringify(entry))],
    ['RESOLVED', 'human', 'ABANDONED', other, sha(JSON.stringify(abandoned))],
  ]);
});

test('missing, edited, wrong author, wrong key, duplicate, incomplete or timed out stays unknown', async (t) => {
  const { gh, github, receipts, confirm, key, mailbox, config, fake } = await lost(t);
  const before = read(receipts.file);
  const [c] = gh.comments.values();
  assert.throws(() => receipts.resolve(key, 'CONFIRMED'));
  for (const items of [[], [{ ...c, body: 'edited' + c.body }], [{ ...c, user: { login: 'other' } }],
    [{ ...c, body: c.body.replace(key, 'c'.repeat(32)) }], [c, { ...c, id: c.id + 1 }],
    [c, ...Array(99).fill({ ...c, body: '' })]]) {
    gh.comments = new Map(items.map((item, i) => [i, item]));
    await assert.rejects(confirm(), unknown);
    await assert.rejects(mailbox.comment(input), unknown);
  }
  // An exact copy by a replacement token owner is still not this attempt.
  gh.comments = new Map([[c.id, { ...c, user: { login: 'replacement' } }]]);
  github.fetch = fake.fetchFor('replacement');
  const replacement = new Mailbox({ config, github, receipts });
  await assert.rejects(replacement.comment(input), unknown);
  await assert.rejects(receipts.resolve(key, 'CONFIRMED', replacement), unknown);
  github.fetch = fake.fetch;
  gh.comments = new Map([[c.id, c]]);
  gh.failNext = { method: 'GET', path: '/repos', status: 504 };
  await assert.rejects(confirm(), unknown);
  const fetch = github.fetch;
  github.fetch = async () => { throw Error(input.body + SYNTHETIC_TOKEN); };
  await assert.rejects(confirm(), (err) => err.code === unknown.code && !err.message.includes(input.body));
  github.fetch = fetch;
  assert.deepEqual(read(receipts.file), before);
  assert.equal((await confirm()).observation.result.comment_id, c.id);
  assert.equal(writes(gh).length, 0);
});

test('review must match event and original commit, including when PR is closed', async (t) => {
  const { gh, confirm } = await lost(t, (m) => m.review({ ...input, event: 'COMMENT' }));
  const [review] = gh.reviews.values();
  review.commit_id = 'b'.repeat(40);
  await assert.rejects(confirm(), unknown);
  review.commit_id = 'a'.repeat(40);
  review.state = 'APPROVED';
  await assert.rejects(confirm(), unknown);
  review.state = 'COMMENTED';
  gh.issues.get(7).state = 'closed';
  assert.equal((await confirm()).observation.state, 'closed');
});

for (const kind of ['propose', 'handoff']) {
  test(kind + ' requires unique creation regardless of current labels', async (t) => {
    const { gh, confirm } = await lost(t, (m) => kind === 'propose'
      ? m.propose({ title: 'Proposal', body: input.body })
      : m.handoffCreate({ title: 'Handoff', task: input.body, to: 'builder' }));
    const issue = gh.issues.get(2);
    gh.addIssue(3, { ...issue, number: 3, labels: [] });
    await assert.rejects(confirm(), unknown);
    gh.issues.delete(3);
    issue.title += ' edited';
    await assert.rejects(confirm(), unknown);
    issue.title = issue.title.replace(' edited', '');
    assert.equal((await confirm()).observation.number, 2);
    assert.equal(gh.calls.at(-1).query.creator, 'agent-a-bot');
  });
}

test('ack verified by full rendered digest, labels cannot prove a write', async (t) => {
  const ack = await lost(t, (m) => m.handoffAck({ number: 7, read_sha256: sha(''), result: 'BLOCKED' }));
  assert.ok((await ack.confirm()).observation.result.comment_id);
  const label = await lost(t, (m) => m.label({ number: 7, add: ['question'] }));
  await assert.rejects(label.confirm(), unknown);
  assert.equal(label.gh.calls.length, 0);
});

test('resolution races and delayed completions cannot overwrite a retry of the same key', async (t) => {
  const { confirm, key, receipts } = await lost(t);
  const original = receipts.get(key);
  const checking = confirm();
  const entry = receipts.resolve(key, 'ABANDONED');
  const retry = receipts.attempt(key, { kind: 'comment', agent: original.agent, target: original.target }, 'FAILED');
  await assert.rejects(checking, unknown);
  for (const method of ['markFailed', 'markUnverified', 'confirm']) {
    assert.throws(() => receipts[method](key, {}, original.attemptId), unknown);
  }
  assert.equal(receipts.get(key).attemptId, retry.attemptId);
  assert.equal(receipts.get(key).state, 'ATTEMPTED');
  const data = read(receipts.file);
  assert.deepEqual(data.history[0].original, original);
  assert.deepEqual(Object.values(data.resolutions), [entry]);
});

test('late GitHub write from an abandoned attempt cannot confirm its retry', async (t) => {
  const { receipts, gh, key, mailbox, confirm } = await lost(t);
  const [late] = gh.comments.values();
  receipts.resolve(key, 'ABANDONED');
  gh.dropNextWrite = true;
  await assert.rejects(mailbox.comment(input), unknown);
  const retry = [...gh.comments.values()].at(-1);
  assert.notEqual(retry.body, late.body);
  gh.comments.delete(retry.id);
  await assert.rejects(confirm(), unknown);
  await assert.rejects(mailbox.comment(input), unknown);
  gh.comments.set(retry.id, retry);
  assert.equal((await confirm()).observation.result.comment_id, retry.id);
  assert.equal(writes(gh).length, 1);
});
