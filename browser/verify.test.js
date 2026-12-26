import { test } from 'node:test';
import assert from 'node:assert/strict';
import { markVerifiedUser } from './verify.js';

test('markVerifiedUser verifies only the signed-in account', () => {
  const users = [
    { id: 'u_a', email_verified: 0 },
    { id: 'u_b', email_verified: 0 },
  ];
  const raw = {
    run(sql, params) {
      assert.match(sql, /WHERE id = \?/);
      const id = params[0];
      for (const u of users) if (u.id === id) u.email_verified = 1;
    },
    getRowsModified: () => 1,
  };
  markVerifiedUser(raw, 'u_a');
  assert.deepEqual(users.map((u) => u.email_verified), [1, 0]);
  markVerifiedUser(raw, null);
  assert.deepEqual(users.map((u) => u.email_verified), [1, 0]);
});
