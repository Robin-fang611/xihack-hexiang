"""隔离真实 HTTP 验收：显式免登录演示、双端 persona 与数据归属、原认证可恢复。"""
import base64
import http.cookiejar
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request

import server
from marketplace import Marketplace, setup_demo


class OpenClient:
    def __init__(self, base, portal='consumer', jar=None):
        self.base, self.portal = base, portal
        self.jar = jar if jar is not None else http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar))
        self.csrf, self.user = None, None
        self.response_headers = {}
        self.call('GET', '/api/session')

    def call(self, method, path, data=None, *, csrf=True, expected=None, portal=None, origin=None, cookie=None):
        headers = {'Origin': origin or self.base, 'X-App-Portal': portal or self.portal}
        body = None
        if data is not None:
            body = json.dumps(data).encode()
            headers['Content-Type'] = 'application/json'
        if self.csrf and csrf:
            headers['X-CSRF-Token'] = self.csrf
        if self.user and path.startswith(('/api/market', '/api/products', '/api/designs', '/api/simulation', '/api/opc')):
            headers['X-Expected-User'] = expected or self.user['id']
        if cookie:
            headers['Cookie'] = cookie
        request = urllib.request.Request(self.base + path, data=body, method=method, headers=headers)
        try:
            response = self.opener.open(request, timeout=15)
        except urllib.error.HTTPError as exc:
            response = exc
        self.response_headers = dict(response.headers)
        raw = response.read()
        value = json.loads(raw) if response.headers.get_content_type() == 'application/json' else raw
        if isinstance(value, dict) and value.get('csrf_token'):
            self.csrf, self.user = value['csrf_token'], value['user']
        return response.code, value


class OpenDemoHTTPTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory(prefix='scent-open-demo-http-')
        cls.store = server.Store(Path(cls.tmp.name))
        cls.market = Marketplace(Path(cls.tmp.name) / 'marketplace.sqlite3')
        setup_demo(cls.market, cls.store)
        with cls.store.db() as db:
            cls.original_users = [tuple(row) for row in db.execute('SELECT * FROM users ORDER BY id')]
        with cls.market.db() as db:
            cls.seeded_items = [tuple(row) for row in db.execute('SELECT * FROM market_items ORDER BY id')]
        cls.http = server.AppServer(('127.0.0.1', 0), cls.store, market=cls.market, open_demo=True)
        cls.thread = threading.Thread(target=cls.http.serve_forever, daemon=True)
        cls.thread.start()
        cls.base = f'http://127.0.0.1:{cls.http.server_port}'
        cls.consumer = OpenClient(cls.base)
        cls.opc = OpenClient(cls.base, 'opc')

    @classmethod
    def tearDownClass(cls):
        cls.http.shutdown()
        cls.http.server_close()
        cls.thread.join(5)
        cls.tmp.cleanup()

    def test_direct_personas_have_independent_cookie_free_scopes(self):
        jar = http.cookiejar.CookieJar()
        consumer, opc = OpenClient(self.base, jar=jar), OpenClient(self.base, 'opc', jar=jar)
        self.assertEqual(consumer.user['username'], 'demo_consumer')
        self.assertEqual(consumer.user['role'], 'user')
        self.assertFalse(consumer.user['opc_access'])
        self.assertEqual(opc.user['username'], 'demo_creator')
        self.assertEqual(opc.user['role'], 'manager')
        self.assertTrue(opc.user['opc_access'])
        self.assertNotEqual(consumer.csrf, opc.csrf)
        self.assertNotEqual(consumer.user['id'], opc.user['id'])
        self.assertNotEqual(self.http.open_sessions['consumer']['token'], self.http.open_sessions['opc']['token'])
        self.assertEqual(len(jar), 0)
        for client in (consumer, opc):
            status, session = client.call('GET', '/api/session', cookie='scent_session=forged-real-session')
            self.assertEqual(status, 200)
            self.assertEqual(session['auth_mode'], 'open_demo')
            self.assertNotIn('Set-Cookie', client.response_headers)
            self.assertEqual(client.call('GET', '/api/bootstrap')[1]['capabilities']['open_demo'], True)
        self.assertTrue({row[0] for row in self.seeded_items}.issubset(
            {item['id'] for item in opc.call('GET', '/api/market/mine')[1]['items']}))
        with self.store.db() as db:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM sessions').fetchone()[0], 0)

    def test_login_registration_logout_and_invites_are_disabled(self):
        for client in (self.consumer, self.opc):
            for path in ('/api/login', '/api/register', '/api/logout', '/api/opc/redeem', '/api/opc/invites'):
                status, result = client.call('POST', path, {'username': 'new_user', 'password': 'ShouldNotWrite-2026',
                                                          'code': 'HE-XIANG-DEMO-2026'}, csrf=False)
                self.assertEqual(status, 410, path)
                self.assertEqual(result['code'], 'auth_disabled')
        with self.store.db() as db:
            self.assertEqual([tuple(row) for row in db.execute('SELECT * FROM users ORDER BY id')], self.original_users)
        with self.market.db() as db:
            for row in self.seeded_items:
                self.assertEqual(tuple(db.execute('SELECT * FROM market_items WHERE id=?', (row[0],)).fetchone()), row)

    def test_developer_upload_review_publish_and_consumer_purchase(self):
        code, result = self.opc.call('POST', '/api/market/items', {
            'kind': 'plugin', 'title': '免登录演示咨询工具', 'summary': '用于直接体验上传审核购买闭环',
            'instructions': '帮助比较木质方向', 'facets': ['woody'], 'price_cents': 900})
        self.assertEqual(code, 201, result)
        item = result['item']
        for action, fields in (('submit', {}), ('review', {'decision': 'approve'}), ('publish', {})):
            code, result = self.opc.call('POST', f"/api/market/items/{item['id']}/{action}",
                                        {'expected_revision': item['revision'], **fields})
            self.assertEqual(code, 200, result)
            item = result['item']
        code, result = self.consumer.call('POST', '/api/market/orders', {'item_id': item['id'], 'expected_revision': item['revision']})
        self.assertEqual(code, 201)
        order = result['order']
        self.assertEqual(self.consumer.call('POST', f"/api/market/orders/{order['id']}/pay", {})[0], 200)
        self.assertEqual(self.consumer.call('POST', '/api/market/consult', {'plugin_id': item['id'], 'question': '木质方向怎样比较？'})[0], 200)
        self.assertNotIn(order['id'], [entry['id'] for entry in self.opc.call('GET', '/api/market/orders')[1]['orders']])
        self.assertEqual(self.opc.call('POST', f"/api/market/orders/{order['id']}/pay", {})[0], 404)

    def test_private_products_assets_and_saved_designs_are_separate(self):
        secret = base64.b64encode(b'OPEN-DEMO-PRIVATE-CONSUMER-ATTACHMENT').decode()
        code, result = self.consumer.call('POST', '/api/products', {'name': '仅消费者的私人资料',
            'personal_notes': 'consumer-private', 'file': {'name': 'notes.txt', 'data': secret}})
        self.assertEqual(code, 201)
        product = result['product']
        self.assertEqual(self.consumer.call('GET', product['asset_url'])[0], 200)
        self.assertEqual(self.opc.call('GET', product['asset_url'])[0], 404)
        self.assertNotIn(product['id'], [entry['id'] for entry in self.opc.call('GET', '/api/products')[1]['products']])
        design = {'components': [{'profile_id': 'F02', 'role': 'main'}], 'name': '消费者独立草稿'}
        code, result = self.consumer.call('POST', '/api/designs', design)
        self.assertEqual(code, 201)
        self.assertNotIn(result['design']['id'], [entry['id'] for entry in self.opc.call('GET', '/api/designs')[1]['designs']])
        opc_saved = self.opc.call('POST', '/api/designs', {**design, 'name': '开发者独立草稿'})
        self.assertEqual(opc_saved[0], 201)
        self.assertNotIn(opc_saved[1]['design']['id'], [entry['id'] for entry in self.consumer.call('GET', '/api/designs')[1]['designs']])

    def test_native_developer_asset_link_preserves_portal_without_custom_headers(self):
        body = {'name': '开发端原生附件链接', 'file': {'name': 'notes.txt',
                'data': base64.b64encode(b'NATIVE-OPC-ATTACHMENT').decode()}}
        code, result = self.opc.call('POST', '/api/products', body)
        self.assertEqual(code, 201)
        asset = result['product']['asset_url']
        self.assertIn('demo_portal=opc', asset)
        raw = urllib.request.urlopen(self.base + asset).read()
        self.assertEqual(raw, b'NATIVE-OPC-ATTACHMENT')
        self.assertEqual(self.consumer.call('GET', asset)[0], 404)

    def test_body_forgery_expected_user_and_csrf_cannot_switch_portals(self):
        body = {'kind': 'work', 'title': '伪造开发者', 'summary': '不会写入',
                'user_id': self.opc.user['id'], 'role': 'manager', 'opc_access': True}
        code, result = self.consumer.call('POST', '/api/market/items', body)
        self.assertEqual(code, 403)
        self.assertEqual(result['code'], 'opc_access_required')
        self.assertEqual(self.consumer.call('GET', '/api/market/mine')[0], 403)
        self.assertEqual(self.consumer.call('GET', '/api/session')[1]['user']['id'], self.consumer.user['id'])
        self.assertEqual(self.consumer.call('POST', '/api/products', {**body, 'name': '伪造商品', 'kind': 'catalog'})[0], 403)
        self.assertEqual(self.opc.call('GET', '/api/market/mine', expected=self.consumer.user['id'])[1]['code'], 'session_changed')
        legitimate = {'kind': 'work', 'title': '开发端合法草稿', 'summary': '仍需校验'}
        self.assertEqual(self.opc.call('POST', '/api/market/items', legitimate, csrf=False)[1]['code'], 'csrf_rejected')
        original = self.opc.csrf
        self.opc.csrf = self.consumer.csrf
        try:
            self.assertEqual(self.opc.call('POST', '/api/market/items', legitimate)[1]['code'], 'csrf_rejected')
        finally:
            self.opc.csrf = original
        self.assertEqual(self.opc.call('POST', '/api/market/items', legitimate, origin='http://evil.test')[1]['code'], 'invalid_origin')
        self.assertEqual(self.consumer.call('GET', '/api/session', portal='manager')[1]['code'], 'invalid_app_portal')

    def test_simulation_scopes_are_distinct(self):
        design = {'components': [{'profile_id': 'F02', 'role': 'main'}]}
        code, accepted = self.consumer.call('POST', '/api/simulation', {'action': 'handoff', 'design': design, 'space_id': 'reading'})
        self.assertEqual(code, 200)
        simulation_id = accepted['simulation']['id']
        self.assertEqual(self.consumer.call('POST', '/api/simulation', {'action': 'confirm', 'simulation_id': simulation_id})[0], 200)
        self.assertEqual(self.opc.call('POST', '/api/simulation', {'action': 'status', 'simulation_id': simulation_id})[0], 404)


class OpenDemoBoundaryTest(unittest.TestCase):
    def test_marker_and_loopback_are_required_before_startup(self):
        with tempfile.TemporaryDirectory(prefix='scent-open-boundary-') as path:
            store = server.Store(Path(path))
            market = Marketplace(Path(path) / 'marketplace.sqlite3')
            with self.assertRaises(ValueError):
                server.AppServer(('127.0.0.1', 0), store, market=market, open_demo=True)
            setup_demo(market, store)
            with self.assertRaises(ValueError):
                server.AppServer(('0.0.0.0', 0), store, market=market, open_demo=True)
            http = server.AppServer(('127.0.0.1', 0), store, market=market, open_demo=True)
            http.server_close()
        with tempfile.TemporaryDirectory(prefix='scent-open-cli-') as path:
            destination = Path(path) / 'must-not-create'
            result = subprocess.run([sys.executable, str(server.ROOT / 'server.py'), '--open-demo',
                                     '--data-dir', str(destination)], capture_output=True, timeout=10)
            self.assertEqual(result.returncode, 2)
            self.assertFalse(destination.exists())
            result = subprocess.run([sys.executable, str(server.ROOT / 'server.py'), '--open-demo'],
                                    capture_output=True, timeout=10)
            self.assertEqual(result.returncode, 2)


if __name__ == '__main__':
    unittest.main()
