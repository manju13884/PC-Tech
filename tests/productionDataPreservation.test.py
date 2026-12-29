import importlib.util
import sqlite3
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('verify_production_data', ROOT / 'scripts/verify-production-data.py')
verify = importlib.util.module_from_spec(spec)
spec.loader.exec_module(verify)


def fixture():
    before = sqlite3.connect(':memory:')
    before.executescript('''CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT);
      CREATE TABLE roles (id INTEGER PRIMARY KEY, name TEXT);
      CREATE TABLE role_menu_permissions (id INTEGER PRIMARY KEY AUTOINCREMENT, role_id INTEGER, menu_key TEXT,
        can_full INTEGER, can_view INTEGER, can_create INTEGER, can_edit INTEGER, can_delete INTEGER, can_approve INTEGER,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP, UNIQUE(role_id, menu_key));
      CREATE TABLE business (id INTEGER PRIMARY KEY AUTOINCREMENT, value TEXT);
      INSERT INTO roles VALUES (1, 'SUPERADMIN'), (2, 'SALES');
      INSERT INTO role_menu_permissions(role_id,menu_key,can_full,can_view,can_create,can_edit,can_delete,can_approve) VALUES (2,'existing',0,1,0,0,0,0);
      INSERT INTO business(value) VALUES ('preserve');''')
    after = sqlite3.connect(':memory:')
    before.backup(after)
    after.executescript((ROOT / 'migrations/0073_add_so_prod_request_permission.sql').read_text())
    after.execute("INSERT INTO d1_migrations(name) VALUES ('0073_add_so_prod_request_permission.sql')")
    after.commit()
    return before, after


class ProductionPreservationTests(unittest.TestCase):
    def test_allows_exact_new_defaults(self):
        before, after = fixture()
        try: verify.compare(before, after)
        finally: before.close(); after.close()

    def test_rejects_changed_existing_permission(self):
        before, after = fixture()
        try:
            after.execute("UPDATE role_menu_permissions SET can_view=0 WHERE menu_key='existing'")
            with self.assertRaisesRegex(AssertionError, 'Existing data changed'): verify.compare(before, after)
        finally: before.close(); after.close()

    def test_rejects_unexpected_or_excessive_permissions(self):
        before, after = fixture()
        try:
            after.execute("UPDATE role_menu_permissions SET can_create=1 WHERE menu_key='so-prod-request' AND role_id=2")
            with self.assertRaisesRegex(AssertionError, 'Unexpected role permission access'): verify.compare(before, after)
        finally: before.close(); after.close()

    def test_rejects_business_row_changes_or_additions(self):
        before, after = fixture()
        try:
            after.execute("INSERT INTO business(value) VALUES ('unexpected')")
            with self.assertRaisesRegex(AssertionError, 'Existing data changed: business'): verify.compare(before, after)
        finally: before.close(); after.close()

    def test_later_release_allows_no_new_permissions(self):
        before, after = fixture()
        try:
            after.backup(before)
            verify.compare(before, after)
        finally: before.close(); after.close()


if __name__ == '__main__': unittest.main()
