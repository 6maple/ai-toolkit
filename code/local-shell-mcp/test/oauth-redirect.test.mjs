import test from 'node:test';
import assert from 'node:assert/strict';
import { oauthInternal } from '../src/oauth.mjs';

const registeredR = 'https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-96976a09be11a6fcfd780770';
const registeredA = 'https://oauth-redirect.googleusercontent.com/a/user_bound_custom-mcp-96976a09be11a6fcfd780770';

test('Google user-bound callbacks use a limited per-family wildcard', () => {
  const matches = oauthInternal.redirectMatches;
  assert.equal(matches('https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-20af0c87886fd2c2fd585de6', registeredR), true);
  assert.equal(matches('https://oauth-redirect-sandbox.googleusercontent.com/r/user_bound_custom-mcp-20af0c87886fd2c2fd585de6', registeredR), true);
  assert.equal(matches('https://oauth-redirect-test.googleusercontent.com/a/user_bound_custom-mcp-20af0c87886fd2c2fd585de6', registeredA), true);
  assert.equal(matches('https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-ABCDEF_123-xyz', registeredR), true);

  // The /r/ and /a/ callback families stay separate.
  assert.equal(matches('https://oauth-redirect.googleusercontent.com/a/user_bound_custom-mcp-20af0c87886fd2c2fd585de6', registeredR), false);
  assert.equal(matches('https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-20af0c87886fd2c2fd585de6', registeredA), false);

  // Only the Google user-bound callback shape is wildcarded.
  assert.equal(matches('https://oauth-redirect.googleusercontent.com/r/other-123', registeredR), false);
  assert.equal(matches('https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-', registeredR), false);
  assert.equal(matches('https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-next?x=1', registeredR), false);
  assert.equal(matches('https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-next#x', registeredR), false);
  assert.equal(matches('https://evil.example/r/user_bound_custom-mcp-next', registeredR), false);
  assert.equal(matches('http://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-next', registeredR), false);

  // Other redirect URIs still require exact matches; loopback port handling is unchanged.
  assert.equal(matches('http://127.0.0.1:1234/callback', 'http://127.0.0.1:1234/callback'), true);
  assert.equal(matches('http://127.0.0.1:2345/callback', 'http://127.0.0.1:1234/callback'), true);
  assert.equal(matches('http://127.0.0.1:1234/other', 'http://127.0.0.1:1234/callback'), false);
  assert.equal(matches('https://example.com/callback', 'https://example.com/callback'), true);
});
