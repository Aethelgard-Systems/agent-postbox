// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Marco Gernand

import crypto from 'node:crypto';
import { CODES, fail } from './errors.js';

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
export const receiptKey = (parts) => sha256(JSON.stringify(parts)).slice(0, 32);
const reviewStates = { APPROVE: 'APPROVED', REQUEST_CHANGES: 'CHANGES_REQUESTED', COMMENT: 'COMMENTED' };
const validId = (id) => Number.isSafeInteger(id) && id > 0;
const unknown = () => fail(CODES.UNKNOWN_OUTCOME, 'cannot verify a unique exact GitHub write; receipt remains unresolved');

export function expectedWrite(repository, key, target, title, body, login) {
  return sha256(JSON.stringify([repository, key, target, title, body, login.toLowerCase()]));
}

// Older receipts have only the deterministic key. Reconstruct it where the
// rendering is reversible. Handoffs and acks can lose input whitespace.
function legacyMatch(repository, { agent, kind, target }, key, item, marker) {
  const parts = [repository, agent, kind];
  let suffix = '\n\n' + marker;
  if (kind === 'propose') {
    parts.push(item.title);
    suffix = `\n\n---\n_Proposed by agent \`${agent}\` via agent-postbox. A proposal carries no authority; a human decides._\n${marker}`;
  } else if (kind === 'comment') parts.push(target.number);
  else if (kind === 'review') parts.push(target.number, target.commit, target.event);
  else return false;
  return item.body.endsWith(suffix) && receiptKey([...parts, item.body.slice(0, -suffix.length)]) === key;
}

export async function observeWrite(mailbox, key, r) {
  try {
    const { config, github } = mailbox;
    const { repository } = config;
    const { kind, target, agent } = r;
    const issue = ['propose', 'handoff'].includes(kind);
    const review = kind === 'review';
    // Label state alone cannot establish who performed a mutation.
    if (agent !== config.agent || (!issue && !review && !['comment', 'handoff-ack'].includes(kind))) unknown();
    if (!issue && !validId(target.number)) unknown();
    if (review && (!Object.hasOwn(reviewStates, target.event) || !/^[a-f0-9]{40,64}$/.test(target.commit))) unknown();

    const signal = AbortSignal.timeout(15000);
    const login = (await mailbox.login(signal)).toLowerCase();
    if (!login) unknown();
    const get = async (path, query) => (await github.request('GET', github.repoUrl(path), { query, signal })).data;
    const path = issue ? '/issues' : review ? `/pulls/${target.number}/reviews` : `/issues/${target.number}/comments`;
    const marker = `<!-- agent-postbox agent=${agent} key=${key} -->`;
    let found;
    for (let page = 1; ; page++) {
      if (page > 10) unknown(); // truncated collections cannot prove uniqueness
      const items = await get(path, { ...(issue && { state: 'all', creator: login }), page, per_page: 100 });
      if (!Array.isArray(items)) unknown();
      for (const item of items) {
        if (typeof item.body !== 'string' || !item.body.endsWith(marker) || item.user?.login?.toLowerCase() !== login) continue;
        if (issue && (item.pull_request || typeof item.title !== 'string')) continue;
        if (review && (item.commit_id !== target.commit || item.state !== reviewStates[target.event])) continue;
        const expected = expectedWrite(repository, key, target, issue ? item.title : null, item.body, login);
        if (Object.hasOwn(r, 'expected') ? expected !== r.expected : !legacyMatch(repository, r, key, item, marker)) continue;
        if (found || !validId(issue ? item.number : item.id)) unknown();
        found = item;
      }
      if (items.length < 100) break;
    }
    if (!found) unknown();
    const number = issue ? found.number : target.number;
    const current = issue ? found : await get(`/${review ? 'pulls' : 'issues'}/${number}`);
    if (current.number !== number || !['open', 'closed'].includes(current.state)) unknown();
    const base = `https://github.com/${repository}/${review || current.pull_request ? 'pull' : 'issues'}/${number}`;
    const result = issue ? { number, url: base }
      : review ? { review_id: found.id, state: found.state, commit: target.commit, url: `${base}#pullrequestreview-${found.id}` }
        : { comment_id: found.id, url: `${base}#issuecomment-${found.id}` };
    if (kind === 'handoff') result.body_sha256 = sha256(found.body);
    signal.throwIfAborted();
    const body_sha256 = sha256(found.body);
    const digest = sha256(JSON.stringify([repository, key, login, number, current.state, found.title, body_sha256, result]));
    return { number, state: current.state, sha256: digest, body_sha256, result };
  } catch {
    // Network and GitHub error messages may contain untrusted content.
    unknown();
  }
}
