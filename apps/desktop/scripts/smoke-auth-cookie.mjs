/**
 * Smoke: the bundled token library keeps the cookie attributes the workspace
 * build mints. A `Secure` session cookie is dropped by browsers on plain-http
 * addresses, so a phone on the local network could never keep its sign-in.
 *
 * Drives the bundler's guard both ways: the attributes the workspace build
 * mints pass (and the workspace build itself, when this checkout holds one),
 * and the unconditional cross-site rewrite that shipped before fails the
 * bundle.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertBrowserAuthStorable } from './bundle-runtime.mjs';

const root = mkdtempSync(join(tmpdir(), 'prism-auth-cookie-'));
const entry = join(root, 'index.js');
const tail = '\nreturn secure ? `${attributes}; Secure` : attributes;';

try {
  writeFileSync(
    entry,
    'const attributes = `${name}=${value}; Max-Age=${String(maxAgeSeconds)}; Path=/; Expires=${new Date(expiresAt).toUTCString()}; HttpOnly; SameSite=Strict`;' + tail,
  );
  assertBrowserAuthStorable(entry);

  writeFileSync(entry, 'const attributes = `${name}=${value}; HttpOnly; SameSite=None; Secure`;' + tail);
  let rejection;
  try {
    assertBrowserAuthStorable(entry);
  } catch (error) {
    rejection = error;
  }
  if (!(rejection instanceof Error) || !rejection.message.includes('unconditional Secure cookie')) {
    throw new Error(`the guard accepted an unconditional Secure cookie (rejection: ${String(rejection)})`);
  }
  console.log('[smoke-auth-cookie] ok: the built cookie passes, the cross-site rewrite is rejected');

  // The real artifact, when this checkout was built: the guard must accept it too.
  const built = fileURLToPath(new URL('../../../packages/host/authentication-token/lib/index.js', import.meta.url));
  if (existsSync(built)) {
    assertBrowserAuthStorable(built);
    console.log('[smoke-auth-cookie] ok: the workspace build passes');
  } else {
    console.log('[smoke-auth-cookie] skipped the workspace build check (not built in this checkout)');
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
