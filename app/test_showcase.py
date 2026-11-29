"""隔离验证：构图公开白名单、真实权限、乐观并发和不覆盖原资料的演示初始化。"""
import json
from pathlib import Path
import tempfile
import unittest
import uuid

import server
import services
from marketplace import Marketplace, MarketError
from showcase import change_work, design_content, public_works, seed_works


class ShowcaseTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='showcase-test-')
        self.addCleanup(self.tmp.cleanup)
        self.store = server.Store(Path(self.tmp.name))
        self.market = Marketplace(self.store.path / 'market.sqlite3')
        self.creator = self.make_user('creator')
        self.consumer = self.make_user('consumer')
        self.other = self.make_user('other')
        self.manager = self.make_user('test_manager', role='manager')
        self.market.grant_opc(self.creator['id'])
        self.market.grant_opc(self.other['id'])

    def make_user(self, username, role='user'):
        user = {'id': uuid.uuid4().hex, 'username': username, 'display_name': username + '署名', 'role': role}
        with self.store.db() as db:
            db.execute('INSERT INTO users VALUES(?,?,?,?,?,?)', (
                user['id'], username, user['display_name'], role, 'unused_test_hash', server.now()))
        return user

    def save(self, owner=None, **fields):
        user = owner or self.creator
        payload = {
            'name': '可复用构图', 'scenario': '夜间阅读',
            'components': [{'profile_id': 'F01', 'role': 'main'}, {'profile_id': 'F05', 'role': 'accent'}],
            'preferred_facets': ['woody'], 'deemphasized_facets': [], 'excluded_ids': ['F02'],
            'user_notes': 'PRIVATE_ORIGINAL_WORDS', 'raw_preferences': ['PRIVATE_PREFERENCES'],
            'raw_exclusions': ['PRIVATE_EXCLUSIONS'], 'intent': 'PRIVATE_INTENT',
            'description': 'PRIVATE_DESCRIPTION', 'locked_main_id': 'F01', **fields,
        }
        result = services.evaluate_board(payload)
        self.assertEqual(result['status'], 'ok', result)
        data = result['design']
        data['private_uploads'] = ['PRIVATE_ATTACHMENT']
        design_id = uuid.uuid4().hex
        with self.store.db() as db:
            db.execute('INSERT INTO designs VALUES(?,?,?,?)', (
                design_id, user['id'], json.dumps(data, ensure_ascii=False), server.now()))
        return design_id, data

    def change(self, design_id, action='publish', revision=0, user=None, **fields):
        return change_work(self.store, user or self.creator, self.market, design_id, action,
                           {'expected_revision': revision, **fields})

    def assert_error(self, status, operation):
        with self.assertRaises(MarketError) as caught:
            operation()
        self.assertEqual(caught.exception.status, status)
        return caught.exception

    def test_public_whitelist_rebuilt_facts_private_content_preserved(self):
        design_id, before = self.save()
        before['components'][0]['source_url'] = 'https://example.com/PRIVATE_FORGED_SOURCE'
        before['components'][0]['name'] = 'PRIVATE_FORGED_MATERIAL'
        before.update(sensory_verified=True, manufacturing_approved=True)
        with self.store.db() as db:
            db.execute('UPDATE designs SET data=? WHERE id=?', (json.dumps(before), design_id))
        saved = self.change(design_id, public_note='  这是一份公开创作说明。  ')
        self.assertEqual(saved['user_notes'], 'PRIVATE_ORIGINAL_WORDS')
        work, = public_works(self.store)
        self.assertEqual(work['id'], design_id)
        self.assertEqual(work['creator_name'], self.creator['display_name'])
        self.assertEqual(work['public_note'], '这是一份公开创作说明。')
        self.assertEqual(work['publication_revision'], 1)
        self.assertEqual(work['excluded_ids'], ['F02'])
        self.assertFalse(work['sensory_verified'])
        self.assertFalse(work['manufacturing_approved'])
        self.assertEqual(work['status'], 'untested_composite_design')
        self.assertNotIn('PRIVATE_', json.dumps(work, ensure_ascii=False))
        for field in ('owner_id', 'username', 'user_notes', 'raw_preferences', 'raw_exclusions',
                      'intent', 'description', 'locked_main_id', 'private_uploads', 'showcase_seed'):
            self.assertNotIn(field, work)
        verified = services.evaluate_board(work)
        self.assertEqual(verified['status'], 'ok', verified)
        self.assertIn('source_url', work['components'][0])
        self.assertEqual(design_content({key: value for key, value in saved.items()
                                         if key not in ('id', 'created_at')}), before)

    def test_real_membership_owner_and_manager_checks(self):
        design_id, _ = self.save(self.consumer)
        forged = {**self.consumer, 'opc_access': True}
        self.assert_error(403, lambda: self.change(design_id, user=forged))
        self.assert_error(404, lambda: self.change(design_id, user=self.other))
        self.assert_error(404, lambda: self.change('0' * 32))
        self.assert_error(401, lambda: change_work(self.store, None, self.market, design_id,
                                                  'publish', {'expected_revision': 0}))
        manager_id, _ = self.save(self.manager)
        self.assertTrue(self.change(manager_id, user=self.manager)['published'])

    def test_stale_publication_does_not_overwrite_private_data(self):
        design_id, before = self.save()
        first = self.change(design_id, public_note='第一版说明')
        self.assertEqual(first['publication_revision'], 1)
        error = self.assert_error(409, lambda: self.change(design_id, public_note='迟到的说明'))
        self.assertEqual(error.code, 'work_conflict')
        with self.store.db() as db:
            current = json.loads(db.execute('SELECT data FROM designs WHERE id=?', (design_id,)).fetchone()['data'])
        self.assertEqual(current['public_note'], '第一版说明')
        self.assertEqual(design_content(current), before)
        second = self.change(design_id, 'unpublish', revision=1)
        self.assertEqual(second['publication_revision'], 2)
        self.assertEqual(public_works(self.store), [])
        third = self.change(design_id, revision=2)
        self.assertEqual(third['publication_revision'], 3)
        self.assertEqual(public_works(self.store)[0]['public_note'], '第一版说明')

    def test_invalid_input_cannot_change_publication(self):
        design_id, _ = self.save()
        for payload in ({}, {'expected_revision': True}, {'expected_revision': -1},
                        {'expected_revision': 0, 'public_note': []},
                        {'expected_revision': 0, 'public_note': '字' * 501},
                        {'expected_revision': 0, 'owner_id': self.other['id']}):
            self.assert_error(400, lambda payload=payload: change_work(
                self.store, self.creator, self.market, design_id, 'publish', payload))
        self.assertEqual(public_works(self.store), [])

    def test_malformed_and_obsolete_records_never_become_public(self):
        valid_id, _ = self.save()
        self.change(valid_id)
        with self.store.db() as db:
            for data in ('{not_json', '[]', json.dumps({'published': True, 'components': []}),
                         json.dumps({'published': True, 'components': [{'profile_id': 'missing', 'role': 'main'}]})):
                db.execute('INSERT INTO designs VALUES(?,?,?,?)', (
                    uuid.uuid4().hex, self.creator['id'], data, server.now()))
        self.assertEqual([item['id'] for item in public_works(self.store)], [valid_id])
        invalid_id = uuid.uuid4().hex
        with self.store.db() as db:
            db.execute('INSERT INTO designs VALUES(?,?,?,?)', (
                invalid_id, self.creator['id'], '{not_json', server.now()))
        self.assert_error(409, lambda: self.change(invalid_id))

    def test_seed_idempotent_and_preserves_existing_records(self):
        private_id, before = self.save()
        with self.store.db() as db:
            original = dict(db.execute('SELECT * FROM designs WHERE id=?', (private_id,)).fetchone())
        added = seed_works(self.store, self.creator, self.market)
        self.assertEqual(len(added), 3)
        self.assertEqual(seed_works(self.store, self.creator, self.market), [])
        works = public_works(self.store)
        self.assertEqual(len(works), 3)
        self.assertTrue(all(item['is_demo'] and '演示' in item['name'] for item in works))
        self.assertNotIn('SHOWCASE_DEMO_PRIVATE_NOTE', json.dumps(works, ensure_ascii=False))
        self.assertTrue(all(services.evaluate_board(item)['status'] == 'ok' for item in works))
        with self.store.db() as db:
            self.assertEqual(dict(db.execute('SELECT * FROM designs WHERE id=?', (private_id,)).fetchone()), original)
            self.assertEqual(db.execute('SELECT count(*) FROM designs').fetchone()[0], 4)
        self.assert_error(403, lambda: seed_works(self.store, self.consumer, self.market))


if __name__ == '__main__':
    unittest.main(verbosity=2)
