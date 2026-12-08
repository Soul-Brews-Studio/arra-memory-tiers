// The repo rules: files at 250 lines or fewer, no address, no secret, no import of arra's source, no table but oracle_memories.
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { root } from './core.ts';

const files = (readdirSync(root, { recursive: true }) as string[]).filter((f) => /\.(ts|json|md|mjs|sql)$/.test(f) && !f.startsWith('node_modules') && !f.startsWith('.git/'));

describe('hygiene', () => {
  test('every file is 250 lines or fewer', () => {
    for (const f of files) expect([f, readFileSync(join(root, f), 'utf8').split('\n').length <= 250]).toEqual([f, true]);
  });

  test('no IP address, tailnet name, VPN word or key in a shipped file', () => {
    for (const f of files.filter((f) => !f.startsWith('tests/'))) {
      expect([f, /\b100\.\d+\.\d+\.\d+\b|\b192\.168\.|ts\.net|netbird|wireguard|PrivateKey|sk-[A-Za-z0-9]{20}/i.test(readFileSync(join(root, f), 'utf8'))]).toEqual([f, false]);
    }
  });

  test('no server file imports arra\'s source (@/ or a path into arra-oracle-v3) or drizzle: a plugin repo stands alone', () => {
    for (const f of files.filter((f) => /^(index|mt-.*)\.ts$/.test(f))) {
      expect([f, /from '@\/|arra-oracle-v3|drizzle-orm|elysia/.test(readFileSync(join(root, f), 'utf8'))]).toEqual([f, false]);
    }
  });

  test('no server file touches oracle_entity_links (search\'s table) or writes a core table other than the append-only audit_log', () => {
    for (const f of files.filter((f) => /^(index|mt-.*)\.ts$/.test(f))) {
      const text = readFileSync(join(root, f), 'utf8');
      expect([f, /oracle_entity_links/.test(text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').replace(/'oracle_entity_links'/g, ''))]).toEqual([f, false]);
      expect([f, /(INSERT INTO|UPDATE|DELETE FROM)\s+(oracle_documents|supersede_log|oracle_fts)/i.test(text)]).toEqual([f, false]);
    }
  });
});
