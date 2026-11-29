"""隔离 HTTP 权限验收：消费者不能进入供给端，一次性邀请不能越权或重复兑换。"""
import hashlib
from pathlib import Path
import re
import tempfile
import threading
import time
import unittest

import server
from marketplace import Marketplace, MarketError, setup_demo
from test_marketplace import Client


class OPCAccessHTTPTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory(prefix='scent-opc-http-')
        cls.store = server.Store(Path(cls.tmp.name))
        cls.http = server.AppServer(('127.0.0.1', 0), cls.store)
        cls.thread = threading.Thread(target=cls.http.serve_forever, daemon=True)
        cls.thread.start()
        cls.base = f'http://127.0.0.1:{cls.http.server_port}'
        cls.manager = Client(cls.base)
        password = (cls.store.path / '本机管理者账号.txt').read_text().split('密码：')[1].strip()
        assert cls.manager.call('POST', '/api/login', {'username': 'manager', 'password': password})[0] == 200
        cls.creator, cls.consumer, cls.other = [Client(cls.base) for _ in range(3)]
        for client, username in ((cls.creator, 'opc_creator'), (cls.consumer, 'opc_consumer'), (cls.other, 'opc_other')):
            assert client.call('POST', '/api/register', {'username': username, 'password': 'OPCTest-2026'})[0] == 200
        cls.http.market.grant_opc(cls.creator.user_id, 'explicit_test_setup')

    @classmethod
    def tearDownClass(cls):
        cls.http.shutdown()
        cls.http.server_close()
        cls.thread.join(5)
        cls.tmp.cleanup()

    def register(self, name):
        client = Client(self.base)
        code, response = client.call('POST', '/api/register', {'username': name, 'password': 'OPCTest-2026'})
        self.assertEqual(code, 200, response)
        self.assertFalse(response['user']['opc_access'])
        self.assertEqual(response['user']['role'], 'user')
        return client

    def invite(self, **fields):
        code, result = self.manager.call('POST', '/api/opc/invites', fields)
        self.assertEqual(code, 201, result)
        return result

    def test_normal_registration_and_forged_permissions(self):
        client = self.register('plain_customer')
        self.assertEqual(client.call('GET', '/api/opc/access')[1], {'opc_access': False})
        self.assertTrue(self.manager.call('GET', '/api/session')[1]['user']['opc_access'])
        self.assertTrue(self.creator.call('GET', '/api/session')[1]['user']['opc_access'])
        guest = Client(self.base)
        for index, fields in enumerate(({'opc_access': True}, {'permissions': ['opc', 'manager']},
                                        {'invite_code': 'HE-XIANG-DEMO-2026'}, {'role': 'developer'})):
            code, _ = guest.call('POST', '/api/register', {
                'username': f'forged_opc_{index}', 'password': 'OPCTest-2026', **fields})
            self.assertIn(code, (400, 403))
        code, logged = guest.call('POST', '/api/login', {'username': 'plain_customer', 'password': 'OPCTest-2026',
                                                        'opc_access': True, 'role': 'manager'})
        self.assertEqual(code, 200)
        self.assertFalse(logged['user']['opc_access'])
        self.assertEqual(logged['user']['role'], 'user')
        with self.http.market.db() as db:
            # 没有显式 seed 时，从未自动生成固定演示邀请。
            self.assertIsNone(db.execute('SELECT 1 FROM opc_invites WHERE is_demo=1').fetchone())

    def test_every_producer_route_requires_actual_membership(self):
        fake_id = 'a' * 32
        requests = [('GET', '/api/market/mine', None), ('GET', '/api/market/review', None),
                    ('POST', '/api/market/items', {'kind': 'work', 'title': '伪造权限', 'summary': '应当被拒绝',
                                                'opc_access': True, 'role': 'manager'}),
                    ('PATCH', f'/api/market/items/{fake_id}', {'expected_revision': 1, 'title': '越权'})]
        requests.extend(('POST', f'/api/market/items/{fake_id}/{action}', {'expected_revision': 1, 'decision': 'approve'})
                        for action in ('submit', 'publish', 'withdraw', 'review'))
        for method, path, body in requests:
            code, response = self.consumer.call(method, path, body)
            self.assertEqual(code, 403, path)
            self.assertEqual(response['code'], 'opc_access_required', path)
        code, result = self.consumer.call('POST', '/api/opc/invites', {})
        self.assertEqual(code, 403)
        self.assertEqual(result['code'], 'manager_required')
        # 展示字段即便被 Python 调用方伪造，供给存储层仍核验 membership。
        with self.assertRaises(MarketError) as error:
            self.http.market.create({'id': self.consumer.user_id, 'role': 'user', 'opc_access': True,
                                     'display_name': '伪造'}, {'kind': 'work', 'title': '伪造', 'summary': '不写入'})
        self.assertEqual(error.exception.code, 'opc_access_required')

    def test_consumer_purchase_and_private_consult_are_unchanged(self):
        code, made = self.creator.call('POST', '/api/market/items', {
            'kind': 'product', 'title': 'OPC 测试商品', 'summary': '仅测试消费者购物权限', 'price_cents': 2900})
        self.assertEqual(code, 201)
        item = made['item']
        code, published = self.creator.call('POST', f"/api/market/items/{item['id']}/publish", {'expected_revision': item['revision']})
        self.assertEqual(code, 200)
        item = published['item']
        code, order = self.consumer.call('POST', '/api/market/orders', {'item_id': item['id'], 'expected_revision': item['revision']})
        self.assertEqual(code, 201)
        self.assertEqual(self.consumer.call('POST', f"/api/market/orders/{order['order']['id']}/pay", {})[0], 200)
        self.assertEqual(self.consumer.call('GET', '/api/market/orders')[0], 200)
        self.assertEqual(self.consumer.call('GET', '/api/market/entitlements')[0], 200)
        self.assertEqual(self.consumer.call('POST', '/api/market/consult', {'question': '我想少一点甜香，可以怎样调整？'})[0], 200)
        code, private = self.consumer.call('POST', '/api/products', {'name': '消费者私人香品'})
        self.assertEqual(code, 201)
        self.assertEqual(private['product']['kind'], 'private')
        self.assertFalse(self.consumer.call('GET', '/api/session')[1]['user']['opc_access'])

    def test_single_use_invite_hash_storage_and_idempotent_retry(self):
        consumer = self.register('invite_consumer')
        another = self.register('invite_other')
        result = self.invite()
        code = result['code']
        self.assertGreaterEqual(len(code), 40)
        digest = hashlib.sha256(code.encode()).hexdigest()
        with self.http.market.db() as db:
            row = dict(db.execute('SELECT * FROM opc_invites WHERE code_hash=?', (digest,)).fetchone())
        self.assertNotIn(code, str(row))
        self.assertEqual(consumer.call('POST', '/api/opc/redeem', {'code': digest})[1]['code'], 'invalid_opc_invite')
        status, redeemed = consumer.call('POST', '/api/opc/redeem', {'code': code})
        self.assertEqual(status, 200)
        self.assertTrue(redeemed['opc_access'])
        self.assertTrue(redeemed['user']['opc_access'])
        self.assertEqual(redeemed['user']['role'], 'user')
        self.assertEqual(consumer.call('POST', '/api/opc/redeem', {'code': code})[0], 200)
        self.assertEqual(another.call('POST', '/api/opc/redeem', {'code': code})[1]['code'], 'opc_invite_used')
        self.assertTrue(consumer.call('GET', '/api/session')[1]['user']['opc_access'])
        self.assertEqual(consumer.call('GET', '/api/market/mine')[0], 200)
        self.assertEqual(consumer.call('GET', '/api/market/review')[1]['code'], 'manager_required')
        self.assertEqual(consumer.call('POST', '/api/opc/invites', {})[0], 403)

    def test_expiry_csrf_origin_and_expected_identity(self):
        consumer = self.register('invite_expiry')
        code = self.invite(expires_hours=1)['code']
        digest = hashlib.sha256(code.encode()).hexdigest()
        with self.http.market.db() as db:
            db.execute('UPDATE opc_invites SET expires=? WHERE code_hash=?', (time.time() - 1, digest))
        status, result = consumer.call('POST', '/api/opc/redeem', {'code': code})
        self.assertEqual(status, 410)
        self.assertEqual(result['code'], 'opc_invite_expired')
        self.assertFalse(consumer.call('GET', '/api/opc/access')[1]['opc_access'])
        code = self.invite()['code']
        self.assertEqual(consumer.call('POST', '/api/opc/redeem', {'code': code}, csrf=False)[0], 403)
        self.assertEqual(consumer.call('POST', '/api/opc/redeem', {'code': code}, expected=self.other.user_id)[1]['code'], 'session_changed')
        self.assertEqual(consumer.call('POST', '/api/opc/redeem', {'code': code}, origin='http://evil.test')[0], 403)
        self.assertEqual(consumer.call('POST', '/api/opc/redeem', {'code': code, 'opc_access': True})[0], 400)
        self.assertEqual(consumer.call('POST', '/api/opc/redeem', {'code': code})[0], 200)
        for hours in (0, 721, True, '72'):
            self.assertEqual(self.manager.call('POST', '/api/opc/invites', {'expires_hours': hours})[0], 400)
        stale = self.register('invite_revoked_session')
        fresh_code = self.invite()['code']
        with self.store.db() as db:
            db.execute('DELETE FROM sessions WHERE user_id=?', (stale.user_id,))
        status, rejected = stale.call('POST', '/api/opc/redeem', {'code': fresh_code})
        self.assertEqual(status, 409)
        self.assertEqual(rejected['code'], 'session_changed')
        self.assertFalse(self.http.market.has_opc(stale.user_id))

    def test_concurrent_redemption_has_one_winner(self):
        clients = [self.register('invite_race_one'), self.register('invite_race_two')]
        code = self.invite()['code']
        barrier = threading.Barrier(2)
        results = []
        def redeem(client):
            barrier.wait()
            results.append(client.call('POST', '/api/opc/redeem', {'code': code})[0])
        threads = [threading.Thread(target=redeem, args=(client,)) for client in clients]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(10)
        self.assertEqual(sorted(results), [200, 409])
        self.assertEqual(sum(client.call('GET', '/api/opc/access')[1]['opc_access'] for client in clients), 1)

    def test_independent_opc_route_contains_no_private_data(self):
        guest = Client(self.base)
        for path in ('/opc', '/opc/'):
            status, html = guest.call('GET', path)
            self.assertEqual(status, 200)
            self.assertIn(b'<!doctype html>', html.lower())
            self.assertNotIn(b'OPCTest-2026', html)
            markup = html.decode('utf-8')
            self.assertIn('<body data-app="opc">', markup)
            for tag, target, hidden in (('section', 'page-home', True), ('section', 'page-opc', False),
                                        ('nav', 'consumer-bottom-nav', True), ('nav', 'opc-nav', False)):
                initial = re.search(rf'<{tag}\b[^>]*\bid="{target}"[^>]*>', markup).group(0)
                self.assertEqual(bool(re.search(r'\s+hidden(?=[\s>])', initial)), hidden, target)
                if target == 'page-opc':
                    self.assertIn('class="page active"', initial)
                elif target == 'page-home':
                    self.assertNotIn('active', initial)
        consumer_markup = guest.call('GET', '/')[1].decode('utf-8')
        self.assertIn('<body data-app="consumer">', consumer_markup)
        self.assertIn('<section id="page-home" class="page active"', consumer_markup)
        self.assertEqual(guest.call('GET', '/api/opc/access')[0], 401)
        self.assertEqual(guest.call('POST', '/api/opc/redeem', {'code': 'fake'})[0], 401)
        self.assertEqual(guest.call('GET', '/api/market/mine')[0], 401)
        for path in ('/opc/server.py', '/opc_invites', '/opc/.local/app.sqlite3'):
            self.assertEqual(guest.call('GET', path)[0], 404)


class OPCSeedTest(unittest.TestCase):
    def test_demo_seed_upgrades_permissions_and_does_not_reset_invite(self):
        with tempfile.TemporaryDirectory(prefix='scent-opc-seed-') as path:
            store = server.Store(Path(path))
            market = Marketplace(Path(path) / 'marketplace.sqlite3')
            first = setup_demo(market, store)
            accounts = {user['username']: user for user in first['accounts']}
            self.assertFalse(accounts['demo_consumer']['opc_access'])
            self.assertTrue(accounts['demo_creator']['opc_access'])
            self.assertEqual(accounts['demo_creator']['role'], 'user')
            self.assertTrue(accounts['demo_reviewer']['opc_access'])
            with store.db() as db:
                consumer = dict(db.execute("SELECT * FROM users WHERE username='demo_consumer'").fetchone())
            market.redeem_invite(consumer, {'code': 'HE-XIANG-DEMO-2026'})
            second = setup_demo(market, store)
            self.assertEqual([item['id'] for item in first['items']], [item['id'] for item in second['items']])
            digest = hashlib.sha256(b'HE-XIANG-DEMO-2026').hexdigest()
            with market.db() as db:
                row = db.execute('SELECT * FROM opc_invites WHERE code_hash=?', (digest,)).fetchone()
                self.assertEqual(row['redeemed_by'], consumer['id'])
                self.assertEqual(db.execute('SELECT COUNT(*) FROM opc_invites WHERE is_demo=1').fetchone()[0], 1)


if __name__ == '__main__':
    unittest.main()
