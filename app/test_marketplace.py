"""真实 HTTP 的隔离市场验收：双端流程、审核、价格、版本权益与账号保护。"""
import http.cookiejar
import json
from pathlib import Path
import tempfile
import threading
import unittest
import urllib.error
import urllib.request

import server
from marketplace import Marketplace, setup_demo


class Client:
    def __init__(self, base):
        self.base = base
        self.jar = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar))
        self.csrf = None
        self.user_id = 'guest'
        self.call('GET', '/api/session')

    def call(self, method, path, data=None, *, csrf=True, expected=None, origin=None):
        headers = {'Origin': origin or self.base}
        body = None
        if data is not None:
            body = json.dumps(data).encode()
            headers['Content-Type'] = 'application/json'
        if csrf and self.csrf:
            headers['X-CSRF-Token'] = self.csrf
        if path.startswith(('/api/market', '/api/opc')):
            headers['X-Expected-User'] = expected or self.user_id
        request = urllib.request.Request(self.base + path, data=body, method=method, headers=headers)
        try:
            response = self.opener.open(request, timeout=15)
        except urllib.error.HTTPError as exc:
            response = exc
        raw = response.read()
        value = json.loads(raw) if response.headers.get_content_type() == 'application/json' else raw
        if isinstance(value, dict) and value.get('csrf_token'):
            self.csrf = value['csrf_token']
            self.user_id = (value.get('user') or {}).get('id', 'guest')
        return response.code, value


class MarketHTTPTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory(prefix='scent-market-http-')
        cls.store = server.Store(Path(cls.tmp.name))
        cls.http = server.AppServer(('127.0.0.1', 0), cls.store)
        cls.thread = threading.Thread(target=cls.http.serve_forever, daemon=True)
        cls.thread.start()
        cls.base = f'http://127.0.0.1:{cls.http.server_port}'
        cls.manager = Client(cls.base)
        password = (cls.store.path / '本机管理者账号.txt').read_text().split('密码：')[1].strip()
        assert cls.manager.call('POST', '/api/login', {'username': 'manager', 'password': password})[0] == 200
        cls.creator, cls.consumer, cls.other = [Client(cls.base) for _ in range(3)]
        for client, username in ((cls.creator, 'market_maker'), (cls.consumer, 'market_buyer'), (cls.other, 'market_other')):
            assert client.call('POST', '/api/register', {'username': username, 'password': 'MarketTest-2026'})[0] == 200
        cls.http.market.grant_opc(cls.creator.user_id, 'explicit_test_setup')
        cls.http.market.grant_opc(cls.other.user_id, 'explicit_test_setup')

    @classmethod
    def tearDownClass(cls):
        cls.http.shutdown()
        cls.http.server_close()
        cls.thread.join(5)
        cls.tmp.cleanup()

    def create(self, kind='plugin', **fields):
        payload = {'kind': kind, 'title': '独立验收条目', 'summary': '只用于隔离测试的条目描述',
                   'price_cents': 1900 if kind == 'plugin' else 0, 'instructions': '比较木质材料与选购方向',
                   'facets': ['woody'], **fields}
        code, result = self.creator.call('POST', '/api/market/items', payload)
        self.assertEqual(code, 201, result)
        return result['item']

    def action(self, item, action, client=None, **fields):
        code, result = (client or self.creator).call('POST', f"/api/market/items/{item['id']}/{action}",
            {'expected_revision': item['revision'], **fields})
        self.assertEqual(code, 200, result)
        return result['item']

    def published_plugin(self, **fields):
        item = self.create(**fields)
        item = self.action(item, 'submit')
        item = self.action(item, 'review', self.manager, decision='approve', review_note='隔离验收通过')
        return self.action(item, 'publish')

    def buy(self, item, client=None):
        client = client or self.consumer
        code, result = client.call('POST', '/api/market/orders', {'item_id': item['id'], 'expected_revision': item['revision']})
        self.assertEqual(code, 201, result)
        code, paid = client.call('POST', f"/api/market/orders/{result['order']['id']}/pay", {})
        self.assertEqual(code, 200, paid)
        self.assertEqual(paid['order']['status'], 'paid')
        return paid['order']

    def test_guest_official_and_free_consult(self):
        guest = Client(self.base)
        code, market = guest.call('GET', '/api/market')
        self.assertEqual(code, 200)
        self.assertEqual(market['official_plugin']['id'], 'official')
        code, answer = guest.call('POST', '/api/market/consult', {'plugin_id': 'official', 'question': '木质和柑橘是什么方向？'})
        self.assertEqual(code, 200, answer)
        self.assertEqual(answer['method'], 'local_knowledge_demo')
        self.assertIn('木质', answer['answer'])
        self.assertTrue(answer['sources'])
        free = self.published_plugin(price_cents=0)
        self.assertEqual(guest.call('POST', '/api/market/consult', {'plugin_id': free['id'], 'question': '木质怎么选？'})[0], 200)
        for path in ('mine', 'orders', 'review', 'entitlements'):
            self.assertEqual(guest.call('GET', '/api/market/' + path)[0], 401)

    def test_role_ownership_and_config_boundaries(self):
        item = self.create()
        self.assertEqual(self.creator.call('GET', '/api/session')[1]['user']['role'], 'user')
        self.assertEqual(self.creator.call('GET', '/api/market/review')[0], 403)
        self.assertEqual(self.other.call('PATCH', f"/api/market/items/{item['id']}", {'title': '盗改', 'expected_revision': 1})[0], 404)
        self.assertEqual(self.other.call('POST', f"/api/market/items/{item['id']}/submit", {'expected_revision': 1})[0], 404)
        self.assertNotIn(item['id'], [value['id'] for value in self.other.call('GET', '/api/market/mine')[1]['items']])
        for field in ('owner_id', 'role', 'published', 'status', 'endpoint', 'code', 'file'):
            code, _ = self.creator.call('POST', '/api/market/items', {'kind': 'plugin', 'title': '伪造', 'summary': '伪造权限', field: 'injected'})
            self.assertEqual(code, 400, field)
        self.assertEqual(self.creator.call('POST', '/api/products', {'name': '旧私人资料', 'kind': 'catalog'})[0], 403)
        guest = Client(self.base)
        self.assertEqual(guest.call('POST', '/api/register', {'username': 'fake_reviewer', 'password': 'MarketTest-2026', 'role': 'manager'})[0], 403)

    def test_review_publish_edit_and_public_projection(self):
        item = self.create(instructions='PRIVATE_PLUGIN_INSTRUCTIONS')
        self.assertEqual(self.creator.call('POST', f"/api/market/items/{item['id']}/publish", {'expected_revision': item['revision']})[0], 409)
        item = self.action(item, 'submit')
        queue = self.manager.call('GET', '/api/market/review')[1]['items']
        self.assertIn(item['id'], [entry['id'] for entry in queue])
        self.assertEqual(self.creator.call('POST', f"/api/market/items/{item['id']}/review", {'expected_revision': item['revision'], 'decision': 'approve'})[0], 403)
        item = self.action(item, 'review', self.manager, decision='reject', review_note='需补充描述')
        self.assertEqual(item['status'], 'rejected')
        item = self.action(item, 'submit')
        item = self.action(item, 'review', self.manager, decision='approve', review_note='PRIVATE_REVIEW_NOTE')
        item = self.action(item, 'publish')
        public = next(entry for entry in self.consumer.call('GET', '/api/market')[1]['items'] if entry['id'] == item['id'])
        for field in ('owner_id', 'instructions', 'review_note', 'password'):
            self.assertNotIn(field, public)
        self.assertNotIn('PRIVATE_', json.dumps(public))
        code, updated = self.creator.call('PATCH', f"/api/market/items/{item['id']}", {'expected_revision': item['revision'], 'summary': '修改审核后的内容'})
        self.assertEqual(code, 200)
        self.assertEqual(updated['item']['status'], 'draft')
        self.assertFalse(updated['item']['published'])
        self.assertNotIn(item['id'], [entry['id'] for entry in self.consumer.call('GET', '/api/market')[1]['items']])

    def test_plugin_pending_purchase_paid_version_entitlement(self):
        item = self.published_plugin()
        consult = {'plugin_id': item['id'], 'question': '我应该怎么比较木质方向？'}
        guest = Client(self.base)
        self.assertEqual(guest.call('POST', '/api/market/consult', consult)[0], 401)
        self.assertEqual(self.consumer.call('POST', '/api/market/consult', consult)[0], 403)
        code, result = self.consumer.call('POST', '/api/market/orders', {'item_id': item['id'], 'expected_revision': item['revision']})
        self.assertEqual(code, 201)
        order = result['order']
        self.assertEqual(order['price_cents'], 1900)
        self.assertEqual(order['mode'], 'simulation')
        self.assertEqual(self.consumer.call('POST', '/api/market/consult', consult)[0], 403)
        self.assertEqual(self.other.call('POST', f"/api/market/orders/{order['id']}/pay", {})[0], 404)
        self.assertEqual(self.consumer.call('POST', f"/api/market/orders/{order['id']}/pay", {'price_cents': 0})[0], 400)
        self.assertEqual(self.consumer.call('POST', f"/api/market/orders/{order['id']}/pay", {})[0], 200)
        self.assertEqual(self.consumer.call('POST', '/api/market/consult', consult)[0], 200)
        self.assertEqual(self.other.call('POST', '/api/market/consult', consult)[0], 403)
        self.assertIn(item['id'], self.consumer.call('GET', '/api/market/entitlements')[1]['item_ids'])
        updated = self.creator.call('PATCH', f"/api/market/items/{item['id']}", {'expected_revision': item['revision'], 'instructions': '新的说明'})[1]['item']
        self.assertEqual(self.consumer.call('POST', '/api/market/consult', consult)[0], 404)
        self.assertNotIn(item['id'], self.consumer.call('GET', '/api/market/entitlements')[1]['item_ids'])
        updated = self.action(updated, 'submit')
        updated = self.action(updated, 'review', self.manager, decision='approve')
        self.action(updated, 'publish')
        self.assertEqual(self.consumer.call('POST', '/api/market/consult', consult)[0], 403)
        self.assertEqual(self.consumer.call('GET', '/api/market/orders')[1]['orders'][0]['status'], 'paid')

    def test_products_works_links_and_withdrawal(self):
        product = self.create('product', price_cents=8900)
        self.assertEqual(self.creator.call('POST', '/api/market/items', {'kind': 'work', 'title': '作品', 'summary': '展示', 'linked_product_ids': [product['id']]})[0], 404)
        product = self.action(product, 'publish')
        work = self.create('work', linked_product_ids=[product['id']])
        work = self.action(work, 'publish')
        plugin = self.published_plugin(price_cents=0, linked_product_ids=[product['id']])
        self.buy(product)
        self.assertEqual(self.consumer.call('POST', '/api/market/orders', {'item_id': work['id'], 'expected_revision': work['revision']})[0], 400)
        private = self.creator.call('POST', '/api/products', {'name': 'PRIVATE_LEGACY_PRODUCT'})[1]['product']
        self.assertEqual(self.creator.call('POST', '/api/market/items', {'kind': 'work', 'title': '越权引用', 'summary': '不允许', 'linked_product_ids': [private['id']]})[0], 404)
        product = self.action(product, 'withdraw')
        public_work = next(entry for entry in self.consumer.call('GET', '/api/market')[1]['items'] if entry['id'] == work['id'])
        self.assertEqual(public_work['linked_product_ids'], [])
        code, consultation = self.consumer.call('POST', '/api/market/consult', {
            'plugin_id': plugin['id'], 'question': '这个工具推荐哪些商品？'})
        self.assertEqual(code, 200, consultation)
        self.assertNotIn(product['id'], consultation['plugin']['linked_product_ids'])
        self.assertNotIn(product['id'], [entry['id'] for entry in consultation['products']])
        self.assertEqual(self.consumer.call('POST', '/api/market/orders', {'item_id': product['id'], 'expected_revision': product['revision']})[0], 404)

    def test_revision_and_order_price_tampering(self):
        item = self.create('product', price_cents=5900)
        self.assertEqual(self.creator.call('PATCH', f"/api/market/items/{item['id']}", {'title': '没有版本号'})[0], 400)
        old_revision = item['revision']
        item = self.action(item, 'publish')
        self.assertEqual(self.creator.call('PATCH', f"/api/market/items/{item['id']}", {'expected_revision': old_revision, 'title': '旧版本覆盖'})[0], 409)
        self.assertEqual(self.consumer.call('POST', '/api/market/orders', {'item_id': item['id'], 'expected_revision': old_revision})[0], 409)
        self.assertEqual(self.consumer.call('POST', '/api/market/orders', {'item_id': item['id'], 'expected_revision': item['revision'], 'price_cents': 1})[0], 400)
        code, order = self.consumer.call('POST', '/api/market/orders', {'item_id': item['id'], 'expected_revision': item['revision']})
        self.assertEqual(code, 201)
        again = self.consumer.call('POST', '/api/market/orders', {'item_id': item['id'], 'expected_revision': item['revision']})[1]
        self.assertEqual(order['order']['id'], again['order']['id'])
        self.creator.call('PATCH', f"/api/market/items/{item['id']}", {'expected_revision': item['revision'], 'price_cents': 9900})
        self.assertEqual(self.consumer.call('POST', f"/api/market/orders/{order['order']['id']}/pay", {})[0], 409)

    def test_csrf_origin_account_and_static_protection(self):
        item = self.create('product')
        self.assertEqual(self.creator.call('PATCH', f"/api/market/items/{item['id']}", {'expected_revision': item['revision'], 'title': '无CSRF'}, csrf=False)[0], 403)
        self.assertEqual(self.creator.call('GET', '/api/market/mine', expected=self.consumer.user_id)[0], 409)
        self.assertEqual(self.creator.call('POST', '/api/market/items', {'kind': 'work', 'title': '错误身份', 'summary': '不得创建'}, expected=self.consumer.user_id)[0], 409)
        self.assertEqual(self.creator.call('GET', '/api/market', origin='http://evil.test')[0], 403)
        for path in ('/marketplace.py', '/marketplace.sqlite3', '/.marketplace-demo/marketplace.sqlite3', '/modules/../../server.py'):
            self.assertEqual(self.creator.call('GET', path)[0], 404, path)

    def test_invalid_values_and_consult_design(self):
        for fields in ({'price_cents': True}, {'price_cents': -1}, {'facets': 'woody'},
                       {'instructions': {'code': 'print(1)'}}, {'summary': ''}, {'kind': 'unknown'}, {'linked_product_ids': ['official']}):
            code, _ = self.creator.call('POST', '/api/market/items', {'kind': 'plugin', 'title': '字段校验', 'summary': '字段校验', **fields})
            self.assertIn(code, (400, 404), fields)
        self.assertEqual(self.consumer.call('POST', '/api/market/consult', {'question': '比例多少？', 'design': {'components': []}})[0], 400)
        result = self.consumer.call('POST', '/api/market/consult', {'question': '配方比例多少？'})[1]
        self.assertIn('不能换算成实际投料比例', result['answer'])
        self.assertEqual(self.consumer.call('POST', '/api/market/consult', {'question': '   '})[0], 400)
        code, advice = self.consumer.call('POST', '/api/market/consult', {
            'question': '我想少一点甜香，可以怎样调整？'})
        self.assertEqual(code, 200, advice)
        self.assertIn('“甜香”方向点“少一点”', advice['answer'])
        self.assertIn('生成两份候选', advice['answer'])
        self.assertIn('比较两份', advice['answer'])
        self.assertFalse(advice['intent']['applied'])
        self.assertIn('可以怎样调整？', advice['intent']['unknown_segments'])
        self.assertTrue(advice['sources'])
        design = {'components': [{'profile_id': 'F02', 'role': 'main'}, {'profile_id': 'F04', 'role': 'accent'}],
                  'preferred_facets': ['woody'], 'deemphasized_facets': ['sweet'], 'excluded_ids': ['F03']}
        code, current_advice = self.consumer.call('POST', '/api/market/consult', {
            'question': '我想少一点甜香，可以怎样调整？', 'design': design})
        self.assertEqual(code, 200, current_advice)
        self.assertIn('你已把“甜香”设为“少一点”', current_advice['answer'])
        self.assertIn('多一点 木质；少一点 甜香；排除 暹罗安息香', current_advice['answer'])
        self.assertIn('当前点缀 乳香', current_advice['answer'])
        self.assertEqual(current_advice['intent']['proposal']['excluded_ids'], ['F03'])

    def test_concurrent_revision_cannot_overwrite(self):
        item = self.create('product')
        another = Client(self.base)
        self.assertEqual(another.call('POST', '/api/login', {'username': 'market_maker', 'password': 'MarketTest-2026'})[0], 200)
        barrier = threading.Barrier(2)
        results = []
        def update(client, title):
            barrier.wait()
            results.append(client.call('PATCH', f"/api/market/items/{item['id']}", {'expected_revision': item['revision'], 'title': title})[0])
        threads = [threading.Thread(target=update, args=(client, title)) for client, title in ((self.creator, '并发一'), (another, '并发二'))]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(10)
        self.assertEqual(sorted(results), [200, 409])


class DemoSeedTest(unittest.TestCase):
    def test_explicit_idempotent_seed_and_refusal_of_existing_private_data(self):
        with tempfile.TemporaryDirectory(prefix='scent-market-seed-') as path:
            store = server.Store(Path(path))
            market = Marketplace(Path(path) / 'marketplace.sqlite3')
            self.assertEqual(market.public_items(), [])
            seeded = setup_demo(market, store, 'IsolatedDemo-2026')
            self.assertEqual(len(seeded['items']), 6)
            self.assertEqual(len(setup_demo(market, store)['items']), 6)
            roles = {account['username']: account['role'] for account in seeded['accounts']}
            self.assertEqual(roles['demo_creator'], 'user')
            self.assertEqual(roles['demo_reviewer'], 'manager')
            self.assertTrue(all('演示' in item['title'] for item in seeded['items']))
        with tempfile.TemporaryDirectory(prefix='scent-market-refuse-') as path:
            store = server.Store(Path(path))
            market = Marketplace(Path(path) / 'marketplace.sqlite3')
            with store.db() as db:
                db.execute('INSERT INTO designs VALUES(?,?,?,?)', ('private', 'user', '{}', 'now'))
            with self.assertRaises(ValueError):
                setup_demo(market, store)


if __name__ == '__main__':
    unittest.main()
