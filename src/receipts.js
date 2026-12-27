// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Marco Gernand

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { observeWrite } from './observe.js';
import { CODES, fail } from './errors.js';

/**
 * Durable write receipts.
 *
 * Every write is recorded as ATTEMPTED before the request leaves the machine
 * and as CONFIRMED only after a read-back from GitHub matches. A write whose
 * outcome is unknown (crash, timeout, 5xx) is never retried blindly.
 *
 * States: ATTEMPTED -> CONFIRMED | FAILED | UNVERIFIED
 *
 * The file is a local hint, not the source of truth: GitHub is. It is written
 * atomically (tmp + rename) under an exclusive lock file (POSIX 0600, inherited ACL on Windows), so
 * the MCP server and the CLI can share it. It stores keys, states, issue
 * numbers and HTTP status codes - never message bodies, titles or tokens.
 */
const LOCK_WAIT_MS = 5000;
const LOCK_STALE_MS = 30000;
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
export const STATE = Object.freeze({
  ATTEMPTED: 'ATTEMPTED',
  CONFIRMED: 'CONFIRMED',
  FAILED: 'FAILED',
  UNVERIFIED: 'UNVERIFIED',
});

export { receiptKey } from './observe.js';

const digest = (value) => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const pending = (r) => [STATE.ATTEMPTED, STATE.UNVERIFIED].includes(r?.state);
const kinds = ['comment', 'review', 'propose', 'handoff', 'handoff-ack', 'labels'];

// The v1 receipt remains the write record. Apply a decision only to the
// exact snapshot it names, including the attempt generation on retries.
function effective(data, key) {
  const r = data.receipts[key];
  if (!pending(r)) return r;
  const id = digest([key, r]);
  const resolution = data.resolutions?.[id];
  if (!resolution) return r;
  if (resolution.key !== key || resolution.original_sha256 !== id || resolution.by !== 'human' ||
      !['CONFIRMED', 'ABANDONED'].includes(resolution.decision) ||
      (resolution.decision === 'CONFIRMED' && !resolution.observation?.result)) {
    fail(CODES.RECEIPTS, 'invalid receipt resolution');
  }
  return { ...r, resolvedManually: true, state: resolution.decision === 'ABANDONED' ? STATE.FAILED : STATE.CONFIRMED,
    result: resolution.observation?.result };
}

export class ReceiptStore {
  /** `evidence` (optional, v0.2): an EvidenceLog; every state change is appended there as a signed, chained entry. */
  constructor(file, { now = () => new Date(), evidence = null } = {}) {
    this.file = file;
    this.now = now;
    this.evidence = evidence;
  }

  #load() {
    let text;
    try {
      text = fs.readFileSync(this.file, 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') return { version: 1, receipts: {} };
      fail(CODES.RECEIPTS, `cannot read receipts file: ${e.code || e.message}`);
    }
    try {
      const data = JSON.parse(text);
      if (data?.version !== 1 || typeof data.receipts !== 'object' || !data.receipts || Array.isArray(data.receipts)
        || ('resolutions' in data && (!data.resolutions || typeof data.resolutions !== 'object' || Array.isArray(data.resolutions)))) throw new Error('unexpected format');
      return data;
    } catch {
      fail(CODES.RECEIPTS, `receipts file is corrupt; refusing to write until a human inspects ${this.file}`);
    }
  }

  #save(data) {
    try {
      const tmp = `${this.file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } catch (e) {
      fail(CODES.RECEIPTS, `cannot persist receipt; nothing was written to GitHub (${e.code || e.message})`);
    }
  }

  get(key) {
    return effective(this.#load(), key) || null;
  }

  list() {
    const data = this.#load();
    return Object.keys(data.receipts).map((key) => ({ ...effective(data, key), key }));
  }

  unresolved() {
    const now = this.now().getTime();
    return this.list().filter(pending).map(({ key, kind, target, attemptedAt, state }) => {
      if (!/^[a-f0-9]{32}$/.test(key)) fail(CODES.RECEIPTS, 'invalid receipt key');
      const age = now - Date.parse(attemptedAt);
      return { key, kind: kinds.includes(kind) ? kind : 'unknown',
        target: { number: Number.isSafeInteger(target?.number) ? target.number : null },
        age_seconds: Number.isFinite(age) ? Math.max(0, Math.floor(age / 1000)) : null,
        state, outcome: 'unknown', readback: 'not checked' };
    });
  }

  #locked(fn) {
    const lock = `${this.file}.lock`;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    } catch (e) {
      fail(CODES.RECEIPTS, `cannot create receipts directory; nothing was written to GitHub (${e.code || e.message})`);
    }
    const deadline = Date.now() + LOCK_WAIT_MS;
    for (;;) {
      try {
        fs.closeSync(fs.openSync(lock, 'wx', 0o600));
        break;
      } catch (e) {
        if (e.code !== 'EEXIST') fail(CODES.RECEIPTS, `cannot lock receipts file; nothing was written to GitHub (${e.code || e.message})`);
        try {
          if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) fs.rmSync(lock, { force: true });
        } catch { /* lock vanished meanwhile */ }
        if (Date.now() > deadline) fail(CODES.RECEIPTS, `receipts file is locked by another process (${lock})`);
        sleep(25);
      }
    }
    try {
      return fn();
    } finally {
      fs.rmSync(lock, { force: true });
    }
  }

  #update(key, patch, expectedState, attemptId) {
    return this.#locked(() => {
      const data = this.#load();
      const current = effective(data, key) || null;
      if ((attemptId !== undefined && attemptId !== (current?.attemptId ?? null)) ||
          (current?.resolvedManually && patch.state !== STATE.ATTEMPTED)) {
        fail(CODES.UNKNOWN_OUTCOME, 'receipt changed or already resolved');
      }
      if (expectedState !== undefined && (current?.state ?? null) !== expectedState) {
        fail(CODES.UNKNOWN_OUTCOME, 'another process is writing the same item; check GitHub before retrying', { receipt: key });
      }
      if (current?.resolvedManually) {
        (data.history ??= []).push({ key, original: data.receipts[key] });
      }
      const base = patch.state === STATE.ATTEMPTED ? { attemptId: crypto.randomUUID() } : current;
      data.receipts[key] = { ...base, ...patch, updatedAt: this.now().toISOString() };
      this.#save(data);
      const r = { key, ...data.receipts[key] };
      this.#evidence(r);
      return r;
    });
  }

  /** Evidence entry per state change (best effort: a failing evidence write never blocks the receipt, but is reported on stderr). */
  #evidence(r) {
    if (!this.evidence) return;
    try {
      const target = r.target || {};
      const summary = [r.kind, target.number ? `#${target.number}` : '', target.event || '', target.to ? `to:${target.to}` : ''].filter(Boolean).join(' ');
      this.evidence.append({
        event: r.state,
        call_id: r.key,
        tool: r.kind || '',
        args_sha256: r.argsSha256 || '',
        summary,
        decision: r.state,
        by: r.agent || '',
        result_sha256: r.result ? crypto.createHash('sha256').update(JSON.stringify(r.result)).digest('hex') : '',
        readback: r.state === STATE.CONFIRMED ? 'ok' : r.state === STATE.UNVERIFIED ? 'unclear' : '',
        note: r.reason || '',
      });
    } catch (e) {
      process.stderr.write(`agent-postbox: evidence log not written: ${e.message}\n`);
    }
  }

  /** Compare-and-set: only succeeds if the receipt is still in the state the caller saw. */
  attempt(key, meta, expectedState, priorAttemptId) {
    return this.#update(key, { ...meta, state: STATE.ATTEMPTED, attemptedAt: this.now().toISOString() }, expectedState, priorAttemptId);
  }

  confirm(key, result, attemptId) {
    return this.#update(key, { state: STATE.CONFIRMED, result }, undefined, attemptId);
  }

  markFailed(key, reason, attemptId) {
    return this.#update(key, { state: STATE.FAILED, reason }, undefined, attemptId);
  }

  markUnverified(key, reason, attemptId) {
    return this.#update(key, { state: STATE.UNVERIFIED, reason }, undefined, attemptId);
  }

  // Legacy FAILED is an explicit abandonment. Confirmation by assertion
  // is never valid, including through the old programmatic API.
  resolve(key, state, mailbox) {
    if (!/^[a-f0-9]{32}$/.test(key)) fail(CODES.RECEIPTS, 'invalid receipt key');
    const original = this.get(key);
    if (!pending(original)) fail(CODES.RECEIPTS, 'no unresolved receipt with this key');
    if (state === STATE.CONFIRMED && mailbox) {
      return observeWrite(mailbox, key, original).then((observation) =>
        this.#record(key, original, state, observation));
    }
    if (!['ABANDONED', STATE.FAILED].includes(state)) fail(CODES.RECEIPTS, 'confirmation requires GitHub verification');
    const entry = this.#record(key, original, 'ABANDONED', null);
    return state === STATE.FAILED ? { ...original, key, state, resolvedManually: true } : entry;
  }

  #record(key, original, decision, observation) {
    return this.#locked(() => {
      const data = this.#load();
      const original_sha256 = digest([key, original]);
      if (!pending(effective(data, key)) || digest([key, data.receipts[key]]) !== original_sha256) {
        fail(CODES.UNKNOWN_OUTCOME, 'receipt changed during resolution');
      }
      const entry = { key, original_sha256, decision, by: 'human', resolvedAt: this.now().toISOString(), observation };
      (data.resolutions ??= {})[original_sha256] = entry;
      this.#save(data);
      try {
        this.evidence?.append({ event: 'RESOLVED', call_id: key, by: 'human', decision,
          tool: kinds.includes(original.kind) ? original.kind : 'unknown',
          args_sha256: original_sha256, result_sha256: digest(entry),
          readback: observation ? 'ok' : 'not checked',
          summary: observation ? `#${observation.number} ${observation.state} ${observation.sha256}` : 'human abandonment' });
      } catch {
        process.stderr.write('agent-postbox: resolution saved but evidence log not written\n');
      }
      return entry;
    });
  }

  /** Writes counted against today's budget (UTC day), excluding definite failures. */
  countToday(kinds) {
    const day = this.now().toISOString().slice(0, 10);
    return this.list().filter(
      (r) => r.state !== STATE.FAILED && kinds.includes(r.kind) && String(r.attemptedAt || '').startsWith(day),
    ).length;
  }
}
