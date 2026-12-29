"""Compare production exports offline without printing row contents."""
import hashlib
import json
import sqlite3
import sys
from collections import Counter
from pathlib import Path


def load(path):
    db = sqlite3.connect(':memory:')
    db.set_authorizer(lambda action, *args: sqlite3.SQLITE_DENY if action in (sqlite3.SQLITE_ATTACH, sqlite3.SQLITE_DETACH) else sqlite3.SQLITE_OK)
    db.executescript(Path(path).read_text(encoding='utf-8'))
    db.execute('PRAGMA query_only=ON')
    assert db.execute('PRAGMA integrity_check').fetchone()[0] == 'ok', 'Integrity check failed'
    assert not db.execute('PRAGMA foreign_key_check').fetchall(), 'Foreign key check failed'
    return db


def digest(db, table, columns):
    fields = ','.join('"' + c.replace('"', '""') + '"' for c in columns)
    name = '"' + table.replace('"', '""') + '"'
    hashes = [hashlib.sha256(json.dumps(row, ensure_ascii=False, default=lambda b: {'blob': b.hex()}, separators=(',', ':')).encode()).digest() for row in db.execute(f'SELECT {fields} FROM {name}')]
    return len(hashes), hashlib.sha256(b''.join(sorted(hashes))).hexdigest()


def verify_permission_additions(before, after, columns):
    # Migration 0073 only adds a default permission for each existing role.
    # Preserve every prior row exactly and reject all other new permissions.
    fields = ','.join('"' + c.replace('"', '""') + '"' for c in columns)
    old = Counter(before.execute(f'SELECT {fields} FROM role_menu_permissions'))
    new = Counter(after.execute(f'SELECT {fields} FROM role_menu_permissions'))
    assert not (old - new), 'Existing data changed: role_menu_permissions'
    additions = list((new - old).elements())
    roles = dict(before.execute('SELECT id, name FROM roles'))
    already_present = {row[0] for row in before.execute("SELECT role_id FROM role_menu_permissions WHERE menu_key='so-prod-request'")}
    expected = set(roles) - already_present
    seen = set()
    for row in additions:
        values = dict(zip(columns, row))
        role_id = values['role_id']
        assert role_id in expected and role_id not in seen, 'Unexpected role permission added'
        assert values['menu_key'] == 'so-prod-request', 'Unexpected role permission added'
        allowed = 1 if roles[role_id] == 'SUPERADMIN' else 0
        assert values['can_full'] == allowed and values['can_view'] == allowed, 'Unexpected role permission access'
        assert all(values[column] == 0 for column in ('can_create', 'can_edit', 'can_delete', 'can_approve')), 'Unexpected role permission access'
        seen.add(role_id)
    # On later releases no permission rows are added; on initial deployment
    # migration 0073 must add exactly the missing defaults.
    had_migration = before.execute("SELECT 1 FROM d1_migrations WHERE name='0073_add_so_prod_request_permission.sql'").fetchone()
    has_migration = after.execute("SELECT 1 FROM d1_migrations WHERE name='0073_add_so_prod_request_permission.sql'").fetchone()
    assert seen == (expected if has_migration and not had_migration else set()), 'Unexpected role permission additions'


def compare(before, after):
    checked = 0
    excluded = {'d1_migrations', '_cf_METADATA', 'deployment_maintenance', 'sqlite_sequence'}
    for (table,) in before.execute("SELECT name FROM sqlite_master WHERE type='table'"):
        if table in excluded:
            continue
        columns = [r[1] for r in before.execute('PRAGMA table_xinfo("' + table.replace('"', '""') + '")')]
        if table == 'role_menu_permissions':
            verify_permission_additions(before, after, columns)
        else:
            assert digest(before, table, columns) == digest(after, table, columns), f'Existing data changed: {table}'
        checked += 1
    for name, seq in before.execute('SELECT name,seq FROM sqlite_sequence'):
        if name in excluded:
            continue
        row = after.execute('SELECT seq FROM sqlite_sequence WHERE name=?', (name,)).fetchone()
        assert row and row[0] >= seq, f'Sequence regressed: {name}'
    print(f'PASSED: all values in {checked} existing tables preserved; integrity, foreign keys and ID sequences verified.')


if __name__ == '__main__':
    with load(sys.argv[1]) as before, load(sys.argv[2]) as after:
        compare(before, after)
