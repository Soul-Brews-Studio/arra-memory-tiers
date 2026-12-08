// A throwaway database built from the plugin's own migration, and a handler called the way the loader calls it.
import { Database } from 'bun:sqlite';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeDb } from '../mt-db.ts';
import { root } from './core.ts';

export const ADOPT_SQL = readFileSync(join(root, 'migrations/0000_adopt.sql'), 'utf8');

/** A database with oracle_memories from migrations/0000_adopt.sql (and a bare audit_log), selected through ORACLE_DB_PATH. */
export function tempDb(): { db: Database; path: string; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'mt-test-'));
  const path = join(dir, 'oracle.db');
  const saved = process.env.ORACLE_DB_PATH;
  const db = new Database(path);
  db.exec(ADOPT_SQL.split('--> statement-breakpoint').join(''));
  db.exec('CREATE TABLE audit_log (id integer PRIMARY KEY AUTOINCREMENT NOT NULL, who text NOT NULL, what text NOT NULL, "when" integer NOT NULL, request_id text)');
  process.env.ORACLE_DB_PATH = path;
  return {
    db, path,
    done: () => { closeDb(); db.close(); if (saved === undefined) delete process.env.ORACLE_DB_PATH; else process.env.ORACLE_DB_PATH = saved; rmSync(dir, { recursive: true, force: true }); },
  };
}

/** ctx the way the loader builds it (unified-loader.ts apiRoute). */
export function ctx(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string>; params?: Record<string, string> } = {}) {
  const url = new URL(`http://local${path}`);
  const request = new Request(url.href, {
    method: init.method ?? 'GET', headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  return { source: 'api', plugin: 'memory-tiers', request, query: Object.fromEntries(url.searchParams), params: init.params ?? {}, body: init.body, config: {} };
}

export const read = async (r: Response) => ({ status: r.status, body: JSON.parse(await r.text()) as any });
