'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'pair-auth-'));
Object.assign(process.env, { FW_DATA_DIR: tmp, FW_FILES_DIR: tmp+'/files', FW_ARCHIVE_DIR: tmp+'/archive' });
const auth = require('../auth');
const db = require('../db');
const { pair } = require('../p2p');
after(() => { db.closeAll(); fs.rmSync(tmp, {recursive:true,force:true}); });

test('P2P requires reciprocal live sessions, roles, certificates and fresh challenges', () => {
  const account = auth.createUser('test@example.org', 'test-password-123', 'Test');
  const first = auth.issue(account.id).token, second = auth.issue(account.id).token;
  const local = 'A'.repeat(64), remote = 'B'.repeat(64);
  const issue = (token, role, a, b) => pair(token, {action:'issue',role,local:a,remote:b}).challenge;
  const mine = issue(first,'offer',local,remote);
  const peer = issue(second,'answer',remote,local);
  const confirm = {action:'confirm',mine,peer};
  const check = {action:'check',mine,peer};
  const denied = fn => assert.throws(fn,{status:403});
  denied(() => pair(null,confirm));
  denied(() => pair(second,confirm));
  denied(() => pair(first,{...confirm,peer:issue(first,'answer',remote,local)}));
  denied(() => pair(first,{...confirm,peer:issue(second,'offer',remote,local)}));
  denied(() => pair(first,{...confirm,peer:issue(second,'answer',remote,'C'.repeat(64))}));
  pair(first,confirm);
  denied(() => pair(first,confirm));
  denied(() => pair(first,check));
  pair(second,{action:'confirm',mine:peer,peer:mine});
  assert.equal(pair(first,check).ok,true);
  auth.logout(second);
  denied(() => pair(first,check));
  const other = auth.issue(account.id).token;
  const fresh = issue(other,'answer',remote,local);
  const time = Date.now;
  try {
    const start = time();
    Date.now = () => start + 31000;
    denied(() => pair(first,{...confirm,mine:issue(first,'offer',local,remote),peer:fresh}));
  } finally { Date.now = time; }
});
