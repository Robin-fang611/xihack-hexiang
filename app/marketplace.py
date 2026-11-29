"""独立的双端演示市场。只存配置，不执行插件代码；订单不连接支付服务。"""
from contextlib import contextmanager
from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import secrets
import sqlite3
import time
import uuid
from zoneinfo import ZoneInfo


class MarketError(Exception):
    def __init__(self, status, message, code='market_request_failed'):
        self.status, self.message, self.code = status, message, code


def stamp():
    return datetime.now(ZoneInfo('Asia/Shanghai')).isoformat(timespec='seconds')


OFFICIAL = {'id': 'official', 'kind': 'plugin', 'title': '官方调香台',
            'summary': '选材料、安排主调与点缀，再与本地知识顾问讨论你的想法。',
            'author': '香笺', 'owner_name': '香笺', 'price_cents': 0, 'facets': [],
            'linked_product_ids': [], 'status': 'approved', 'published': True, 'revision': 1}
FIELDS = {'kind', 'title', 'summary', 'price_cents', 'facets', 'instructions', 'linked_product_ids'}
PUBLIC_FIELDS = ('id', 'kind', 'title', 'summary', 'author', 'price_cents', 'facets',
                 'linked_product_ids', 'status', 'published', 'revision', 'created_at', 'updated_at')


class Marketplace:
    def __init__(self, path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.db() as db:
            db.executescript('''
                CREATE TABLE IF NOT EXISTS market_items (
                  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, revision INTEGER NOT NULL,
                  kind TEXT NOT NULL, title TEXT NOT NULL, summary TEXT NOT NULL,
                  author TEXT NOT NULL, price_cents INTEGER NOT NULL, facets TEXT NOT NULL,
                  instructions TEXT NOT NULL, linked_product_ids TEXT NOT NULL,
                  status TEXT NOT NULL, published INTEGER NOT NULL, review_note TEXT NOT NULL,
                  created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS market_orders (
                  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, item_id TEXT NOT NULL,
                  item_revision INTEGER NOT NULL, title TEXT NOT NULL, kind TEXT NOT NULL,
                  price_cents INTEGER NOT NULL, status TEXT NOT NULL,
                  created_at TEXT NOT NULL, paid_at TEXT);
                CREATE INDEX IF NOT EXISTS market_owner ON market_items(owner_id);
                CREATE INDEX IF NOT EXISTS order_owner ON market_orders(owner_id);
                CREATE TABLE IF NOT EXISTS opc_memberships (
                  user_id TEXT PRIMARY KEY, granted_by TEXT NOT NULL, created_at TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS opc_invites (
                  code_hash TEXT PRIMARY KEY, created_by TEXT NOT NULL, created_at TEXT NOT NULL,
                  expires REAL NOT NULL, redeemed_by TEXT, redeemed_at TEXT, is_demo INTEGER NOT NULL DEFAULT 0);
            ''')
        os.chmod(self.path, 0o600)

    @contextmanager
    def db(self):
        db = sqlite3.connect(self.path, timeout=15)
        db.row_factory = sqlite3.Row
        try:
            with db:
                yield db
        finally:
            db.close()

    def has_opc(self, user_id, role='user'):
        if role == 'manager':
            return True
        with self.db() as db:
            return bool(db.execute('SELECT 1 FROM opc_memberships WHERE user_id=?', (user_id,)).fetchone())

    def require_opc(self, user):
        # user 中的 opc_access 展示字段不能替代数据库权限核验。
        if not self.has_opc(user['id'], user['role']):
            raise MarketError(403, '当前账号尚未开通开发者权限，请在 OPC 入口使用邀请码激活。', 'opc_access_required')

    def grant_opc(self, user_id, granted_by='explicit_demo_setup'):
        """仅由显式演示初始化和可信测试使用；没有可调用的 HTTP 自授权接口。"""
        with self.db() as db:
            db.execute('INSERT OR IGNORE INTO opc_memberships VALUES(?,?,?)', (user_id, granted_by, stamp()))

    def create_invite(self, user, payload):
        self.manager(user)
        if set(payload) - {'expires_hours'}:
            raise MarketError(400, '创建邀请码只接受有效小时数。', 'invalid_opc_invite_fields')
        hours = payload.get('expires_hours', 72)
        if type(hours) is not int or not 1 <= hours <= 720:
            raise MarketError(400, '邀请码有效期应为1至720整数小时。', 'invalid_opc_invite_expiry')
        code = secrets.token_urlsafe(32)
        expires = time.time() + hours * 3600
        with self.db() as db:
            db.execute('INSERT INTO opc_invites VALUES(?,?,?,?,?,?,?)',
                       (hashlib.sha256(code.encode()).hexdigest(), user['id'], stamp(), expires, None, None, 0))
        return {'code': code, 'expires_at': datetime.fromtimestamp(expires, ZoneInfo('Asia/Shanghai')).isoformat(timespec='seconds')}

    def redeem_invite(self, user, payload):
        if set(payload) != {'code'} or not isinstance(payload.get('code'), str) or not 1 <= len(payload['code'].strip()) <= 256:
            raise MarketError(400, '请填写邀请码原文。', 'invalid_opc_invite')
        digest = hashlib.sha256(payload['code'].strip().encode()).hexdigest()
        with self.db() as db:
            # 与登记权限在同一写事务中完成，两个账号不能同时获得同一个码。
            db.execute('BEGIN IMMEDIATE')
            row = db.execute('SELECT * FROM opc_invites WHERE code_hash=?', (digest,)).fetchone()
            if not row:
                raise MarketError(400, '邀请码不正确，请检查后重试。', 'invalid_opc_invite')
            if row['redeemed_by']:
                if row['redeemed_by'] != user['id']:
                    raise MarketError(409, '这个邀请码已经被使用，请申请新的邀请码。', 'opc_invite_used')
                # 本人重试只返回现有权限，不消耗第二次也不改变用户角色。
                return True
            if row['expires'] <= time.time():
                raise MarketError(410, '这个邀请码已过期，请申请新的邀请码。', 'opc_invite_expired')
            db.execute('UPDATE opc_invites SET redeemed_by=?,redeemed_at=? WHERE code_hash=? AND redeemed_by IS NULL',
                       (user['id'], stamp(), digest))
            db.execute('INSERT OR IGNORE INTO opc_memberships VALUES(?,?,?)', (user['id'], row['created_by'], stamp()))
        return True

    @staticmethod
    def item(row):
        if row is None:
            return None
        item = dict(row)
        for key in ('facets', 'linked_product_ids'):
            item[key] = json.loads(item[key])
        item['published'] = bool(item['published'])
        item['owner_name'] = item['author']
        return item

    @staticmethod
    def view(item, private=False, visible_product_ids=None):
        fields = PUBLIC_FIELDS + (('instructions', 'review_note') if private else ())
        result = {key: item[key] for key in fields}
        result['owner_name'] = item['author']
        if visible_product_ids is not None:
            result['linked_product_ids'] = [key for key in item['linked_product_ids']
                                            if key in visible_product_ids]
        return result

    @staticmethod
    def expected(item, payload):
        revision = payload.get('expected_revision')
        if type(revision) is not int or revision < 1:
            raise MarketError(400, '请提供当前条目的版本号。', 'invalid_revision')
        if revision != item['revision']:
            raise MarketError(409, '条目已在另一处更新，请刷新核对后继续。', 'market_conflict')

    def get(self, db, item_id, owner=None, public=False):
        row = db.execute('SELECT * FROM market_items WHERE id=?', (item_id,)).fetchone()
        item = self.item(row)
        if not item or (owner and item['owner_id'] != owner) or (
                public and (not item['published'] or item['status'] != 'approved')):
            raise MarketError(404, '未找到可访问的市场条目。', 'market_item_not_found')
        return item

    def values(self, db, payload, old=None):
        if set(payload) - (FIELDS | {'expected_revision'}):
            raise MarketError(400, '只接受作品描述和咨询配置，不能上传代码、外部接口或权限字段。', 'invalid_market_fields')
        result = {key: old[key] for key in FIELDS} if old else {
            'kind': 'work', 'title': '', 'summary': '', 'price_cents': 0,
            'facets': [], 'instructions': '', 'linked_product_ids': []}
        result.update({key: value for key, value in payload.items() if key in FIELDS})
        if result['kind'] not in ('plugin', 'product', 'work'):
            raise MarketError(400, '条目类型应为插件、实体商品或作品。', 'invalid_market_kind')
        if old and old['kind'] != result['kind']:
            raise MarketError(400, '已创建条目的类型不能更改。', 'immutable_market_kind')
        for key, limit in (('title', 100), ('summary', 1200), ('instructions', 4000)):
            value = result[key]
            if not isinstance(value, str) or len(value) > limit:
                raise MarketError(400, f'{key} 需为不超过 {limit} 字的文本。', 'invalid_market_text')
            result[key] = value.strip()
        if not result['title'] or not result['summary']:
            raise MarketError(400, '请填写名称与用途描述。', 'market_description_required')
        price = result['price_cents']
        if type(price) is not int or not 0 <= price <= 100000000:
            raise MarketError(400, '价格须为以分计的非负整数，最高一百万元。', 'invalid_market_price')
        if result['kind'] == 'work' and price != 0:
            raise MarketError(400, '作品本身不收费，请关联实体商品或咨询插件。', 'work_price_forbidden')
        for key, count, length in (('facets', 12, 40), ('linked_product_ids', 12, 32)):
            value = result[key]
            if not isinstance(value, list) or len(value) > count or any(
                    not isinstance(part, str) or not part.strip() or len(part) > length for part in value):
                raise MarketError(400, '标签或关联商品列表格式不正确。', 'invalid_market_list')
            result[key] = list(dict.fromkeys(part.strip() for part in value))
        # 表单可输入中文方向，内部用同一词表连接作品、咨询与商品匹配。
        if result['facets']:
            import services
            labels = services.bootstrap_data()['facets']
            canonical = {label: key for key, label in labels.items()}
            result['facets'] = list(dict.fromkeys(canonical.get(part, part.lower() if part.lower() in labels else part)
                                                for part in result['facets']))
        for product_id in result['linked_product_ids']:
            product = self.get(db, product_id, public=True)
            if product['kind'] != 'product':
                raise MarketError(400, '只能关联已公开的实体商品。', 'invalid_linked_product')
        return result

    def public_items(self):
        with self.db() as db:
            items = [self.item(row) for row in db.execute(
                "SELECT * FROM market_items WHERE published=1 AND status='approved' ORDER BY updated_at DESC,id")]
        products = {item['id'] for item in items if item['kind'] == 'product'}
        return [self.view(item, visible_product_ids=products) for item in items]

    def mine(self, user_id, *, user=None):
        self.require_opc(user or {'id': user_id, 'role': 'user'})
        with self.db() as db:
            return [self.view(self.item(row), private=True) for row in db.execute(
                'SELECT * FROM market_items WHERE owner_id=? ORDER BY updated_at DESC,id', (user_id,))]

    def review_queue(self, user):
        self.require_opc(user)
        self.manager(user)
        with self.db() as db:
            return [self.view(self.item(row), private=True) for row in db.execute(
                "SELECT * FROM market_items WHERE kind='plugin' AND status='pending' ORDER BY updated_at,id")]

    @staticmethod
    def manager(user):
        if user['role'] != 'manager':
            raise MarketError(403, '只有平台审核者可以审核插件。', 'manager_required')

    def create(self, user, payload):
        self.require_opc(user)
        with self.db() as db:
            db.execute('BEGIN IMMEDIATE')
            values = self.values(db, payload)
            item_id, at = uuid.uuid4().hex, stamp()
            db.execute('INSERT INTO market_items VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', (
                item_id, user['id'], 1, values['kind'], values['title'], values['summary'],
                user['display_name'], values['price_cents'], json.dumps(values['facets']),
                values['instructions'], json.dumps(values['linked_product_ids']),
                'draft', 0, '', at, at))
            return self.view(self.get(db, item_id), private=True)

    def change(self, user, item_id, payload, action='edit'):
        self.require_opc(user)
        with self.db() as db:
            db.execute('BEGIN IMMEDIATE')
            if action == 'review':
                self.manager(user)
                item = self.get(db, item_id)
            else:
                item = self.get(db, item_id, owner=user['id'])
            self.expected(item, payload)
            allowed = {'expected_revision', 'decision', 'review_note'} if action == 'review' else {'expected_revision'}
            if action != 'edit' and set(payload) - allowed:
                raise MarketError(400, '此操作包含不支持的字段。', 'invalid_market_fields')
            if action == 'edit':
                item.update(self.values(db, payload, old=item))
                if item['kind'] == 'plugin':
                    item.update(status='draft', published=False, review_note='')
            elif action == 'submit':
                if item['kind'] != 'plugin' or item['status'] not in ('draft', 'rejected', 'withdrawn'):
                    raise MarketError(409, '只有待提交、已退回或已撤下的插件可以提交审核。', 'invalid_market_transition')
                if not item['instructions']:
                    raise MarketError(400, '请先填写咨询工具的说明。', 'plugin_instructions_required')
                self.values(db, {}, old=item)
                item.update(status='pending', published=False, review_note='')
            elif action == 'review':
                if item['kind'] != 'plugin' or item['status'] != 'pending':
                    raise MarketError(409, '这个插件目前不在待审核状态。', 'invalid_market_transition')
                decision, note = payload.get('decision'), payload.get('review_note', '')
                if decision not in ('approve', 'reject') or not isinstance(note, str) or len(note) > 1200:
                    raise MarketError(400, '请提供通过或退回决定，以及不超过1200字的审核备注。', 'invalid_market_review')
                if decision == 'approve':
                    self.values(db, {}, old=item)
                item.update(status='approved' if decision == 'approve' else 'rejected', published=False,
                            review_note=note.strip())
            elif action == 'publish':
                if item['kind'] == 'plugin' and item['status'] != 'approved':
                    raise MarketError(409, '插件需要平台审核通过后才能上架。', 'plugin_review_required')
                self.values(db, {}, old=item)
                item.update(status='approved', published=True)
            elif action == 'withdraw':
                item.update(status='withdrawn', published=False)
            else:
                raise MarketError(400, '不支持的市场操作。', 'invalid_market_action')
            item['revision'] += 1
            item['updated_at'] = stamp()
            db.execute('UPDATE market_items SET revision=?,title=?,summary=?,price_cents=?,facets=?,instructions=?,linked_product_ids=?,status=?,published=?,review_note=?,updated_at=? WHERE id=?', (
                item['revision'], item['title'], item['summary'], item['price_cents'], json.dumps(item['facets']),
                item['instructions'], json.dumps(item['linked_product_ids']), item['status'], int(item['published']),
                item['review_note'], item['updated_at'], item_id))
            return self.view(self.get(db, item_id), private=True)

    @staticmethod
    def order_view(row):
        return {**{key: value for key, value in dict(row).items() if key != 'owner_id'}, 'mode': 'simulation'}

    def orders(self, user_id):
        with self.db() as db:
            return [self.order_view(row) for row in db.execute(
                'SELECT * FROM market_orders WHERE owner_id=? ORDER BY created_at DESC,id', (user_id,))]

    def create_order(self, user, payload):
        if set(payload) - {'item_id', 'expected_revision'} or not isinstance(payload.get('item_id'), str):
            raise MarketError(400, '订单只接受条目编号与版本，价格由服务器确认。', 'invalid_order')
        with self.db() as db:
            db.execute('BEGIN IMMEDIATE')
            item = self.get(db, payload['item_id'], public=True)
            self.expected(item, payload)
            if item['kind'] not in ('product', 'plugin'):
                raise MarketError(400, '作品不能直接购买，请选择实体商品或付费插件。', 'item_not_purchasable')
            # 重试创建不重复生成同版本的待支付订单。
            row = db.execute("SELECT * FROM market_orders WHERE owner_id=? AND item_id=? AND item_revision=? AND status='pending'", (
                user['id'], item['id'], item['revision'])).fetchone()
            if row:
                return self.order_view(row)
            order_id = uuid.uuid4().hex
            db.execute('INSERT INTO market_orders VALUES(?,?,?,?,?,?,?,?,?,?)', (
                order_id, user['id'], item['id'], item['revision'], item['title'], item['kind'],
                item['price_cents'], 'pending', stamp(), None))
            return self.order_view(db.execute('SELECT * FROM market_orders WHERE id=?', (order_id,)).fetchone())

    def pay(self, user, order_id, payload):
        if payload:
            raise MarketError(400, '模拟支付不接受价格或支付状态字段。', 'invalid_payment')
        with self.db() as db:
            db.execute('BEGIN IMMEDIATE')
            row = db.execute('SELECT * FROM market_orders WHERE id=? AND owner_id=?', (order_id, user['id'])).fetchone()
            if not row:
                raise MarketError(404, '未找到本账号的订单。', 'order_not_found')
            item = self.get(db, row['item_id'], public=True)
            if item['revision'] != row['item_revision'] or item['price_cents'] != row['price_cents']:
                raise MarketError(409, '条目或价格已更新，请按当前版本重新下单。', 'order_item_changed')
            if row['status'] != 'paid':
                db.execute("UPDATE market_orders SET status='paid',paid_at=? WHERE id=?", (stamp(), order_id))
            return self.order_view(db.execute('SELECT * FROM market_orders WHERE id=?', (order_id,)).fetchone())

    def entitlements(self, user_id):
        with self.db() as db:
            return [row['id'] for row in db.execute('''
                SELECT DISTINCT i.id FROM market_items i JOIN market_orders o
                ON o.item_id=i.id AND o.item_revision=i.revision
                WHERE o.owner_id=? AND o.status='paid' AND i.kind='plugin'
                AND i.status='approved' AND i.published=1''', (user_id,))]

    def consult(self, user, payload):
        import services
        if set(payload) - {'plugin_id', 'question', 'design'}:
            raise MarketError(400, '咨询只接受插件、问题及当前调香设计。', 'invalid_consult')
        plugin_id, question = payload.get('plugin_id', 'official'), payload.get('question', '')
        if not isinstance(plugin_id, str) or not isinstance(question, str) or not question.strip() or len(question) > 4000:
            raise MarketError(400, '请输入不超过4000字的问题。', 'invalid_consult_question')
        with self.db() as db:
            if plugin_id == 'official':
                plugin = dict(OFFICIAL)
                instructions = ''
            else:
                plugin = self.get(db, plugin_id, public=True)
                if plugin['kind'] != 'plugin':
                    raise MarketError(400, '这个条目不是咨询插件。', 'invalid_consult_plugin')
                if plugin['price_cents'] > 0:
                    if not user:
                        raise MarketError(401, '请先登录并模拟购买这个咨询插件。', 'login_required')
                    paid = db.execute("SELECT 1 FROM market_orders WHERE owner_id=? AND item_id=? AND item_revision=? AND status='paid'", (
                        user['id'], plugin_id, plugin['revision'])).fetchone()
                    if not paid:
                        raise MarketError(403, '请先完成这个版本插件的模拟购买。', 'plugin_payment_required')
                instructions = plugin['instructions']
        knowledge = services.bootstrap_data()
        design = None
        if payload.get('design') is not None:
            evaluated = services.evaluate_board(payload['design'])
            if evaluated.get('status') != 'ok':
                raise MarketError(400, evaluated.get('reason', '当前调香设计需要调整。'), 'invalid_consult_design')
            design = evaluated['design']
        question = question.strip()
        current = design or {}
        interpreted = services.interpret_preferences({
            'user_notes': question, 'manual_preferred': current.get('preferred_facets', []),
            'manual_deemphasized': current.get('deemphasized_facets', []),
            'excluded_ids': current.get('excluded_ids', [])})
        conflict_facets = {entry.get('facet') for entry in interpreted.get('conflicts', [])}
        recognized = [entry for entry in interpreted.get('recognized', [])
                      if entry.get('facet') not in conflict_facets]
        proposal = interpreted.get('proposal', {})
        reduced = set(proposal.get('deemphasized_facets', []))
        preferred = set(proposal.get('preferred_facets', []))
        excluded = set(proposal.get('excluded_ids', []))
        facets = set(plugin.get('facets', [])) | set((design or {}).get('families', []))
        search_text = question + ' ' + instructions
        for key, label in knowledge['facets'].items():
            if key in search_text.lower() or label in search_text:
                facets.add(key)
        profiles = knowledge['profiles']
        allowed = [profile for profile in profiles if profile['id'] not in excluded]
        matching = [profile for profile in allowed if profile['name'] in question or
                    facets.intersection(profile['reported_facets'])]
        selected = sorted(allowed if reduced else matching or allowed, key=lambda profile: (
            len(reduced.intersection(profile['reported_facets'])),
            -len(preferred.intersection(profile['reported_facets']))))[:3]
        lines = [f'关于“{question[:200]}”：']
        for entry in recognized:
            if entry['action'] in ('prefer', 'deemphasize'):
                label = knowledge['facets'][entry['facet']]
                direction = '多一点' if entry['action'] == 'prefer' else '少一点'
                active = current.get('preferred_facets' if direction == '多一点' else 'deemphasized_facets', [])
                lines.append(f'你已把“{label}”设为“{direction}”，可以保留这个条件继续比较。' if entry['facet'] in active else
                             f'可以先在“{label}”方向点“{direction}”，把这句话作为待比较的设计条件。')
            elif entry['action'] == 'exclude':
                material = next(profile['name'] for profile in profiles if profile['id'] == entry['profile_id'])
                lines.append(f'如果确定不使用 {material}，可在“微调偏好与排除”中选中这味材料；生成候选时保留排除项。')
        for conflict in interpreted.get('conflicts', []):
            lines.append(conflict['reason'] + '请先决定保留当前条件还是按这句原话调整，再生成候选。')
        if recognized or any(word in question for word in ('调整', '少一点', '多一点', '比较')):
            lines.append('下一步：先选定想保留的主调，勾选“生成候选时保留我的主调”，再点“生成两份候选”。比较两份的支撑和点缀，只换一种材料，看看来源标签与目标方向有什么差别。这里提供选择建议，尚未改变你的条件。')
        if instructions:
            known_focus = [knowledge['facets'][key] for key in plugin.get('facets', []) if key in knowledge['facets']]
            lines.append('这个工具重点比较' + ('、'.join(known_focus) if known_focus else '材料的来源描述与选购方向') + '，并结合你提出的问题筛选本地资料。')
        if design:
            components = '、'.join(f"{part['name']}（{part['role_label']}）" for part in design['components'])
            lines.append(f'你当前选择了 {components}。可以先固定主调，再替换一种点缀，比较两份作品的方向。')
            labels = knowledge['facets']
            excluded_names = [profile['name'] for profile in profiles if profile['id'] in current.get('excluded_ids', [])]
            lines.append('当前条件：多一点 ' + ('、'.join(labels[key] for key in current['preferred_facets']) or '未指定') +
                         '；少一点 ' + ('、'.join(labels[key] for key in current['deemphasized_facets']) or '未指定') +
                         '；排除 ' + ('、'.join(excluded_names) or '未指定') + '。这些条件保留，由你决定是否调整。')
            for part in design['components']:
                reported = reduced.intersection(part['reported_facets'])
                if reported:
                    lines.append(f"当前{part['role_label']} {part['name']} 的来源仍记载 {'、'.join(labels[key] for key in sorted(reported))}；可以先比较替换这味材料的候选，不能据此推断实际混合后会减少多少。")
        if any(word in question for word in ('比例', '多少', '浓度', '浓淡', '投料')):
            lines.append('这里的调节表达你想突出或减弱的方向。现有资料不能换算成实际投料比例，也不能预测混合后闻起来的浓度。建议每次只调整一种材料，保留前一版做比较。')
        if any(word in question for word in ('买', '商品', '选择', '推荐', '价格')):
            lines.append('选购时先比较香调描述、形态和价格，再确认是否能试闻。材料描述能帮助筛选，但不能保证实物与你的想象一致。')
        lines.extend(f"{profile['name']}：来源中记载的方向包括 {'、'.join(profile['display_facets'])}。" for profile in selected)
        if reduced:
            lines.append('优先比较资料中较少报道目标侧面的材料；标签没有报道不等于不存在，也不保证组合实闻一定更淡。')
        lines.append('回复由本地资料与规则生成，属于咨询流程演示。当前没有接入外部大模型，也没有实际制作或实闻验证。')
        public = self.public_items()
        linked = set(plugin.get('linked_product_ids', []))
        products = [item for item in public if item['kind'] == 'product' and (
            item['id'] in linked or facets.intersection(item['facets']))]
        if not products:
            products = [item for item in public if item['kind'] == 'product'][:3]
        source_ids = {profile['source_id'] for profile in selected}
        source_ids.update(part['source_id'] for part in (design or {}).get('components', []))
        sources = [source for source in knowledge['sources'] if source['id'] in source_ids]
        visible_product_ids = {item['id'] for item in public if item['kind'] == 'product'}
        public_plugin = dict(OFFICIAL) if plugin_id == 'official' else self.view(
            plugin, visible_product_ids=visible_product_ids)
        return {'answer': '\n\n'.join(lines), 'method': 'local_knowledge_demo', 'plugin': public_plugin,
                'sources': sources, 'products': products[:4], 'intent': interpreted}


def setup_demo(market, store, password='ScentDemo-2026'):
    """显式填充本次新建演示库；永不覆盖现有用户密码或自动创建到默认 .local。"""
    from server import password_hash
    if not isinstance(password, str) or not 8 <= len(password) <= 128:
        raise ValueError('demo password must have 8 to 128 characters')
    if store.path.name == '.local':
        raise ValueError('setup_demo cannot write to the existing .local data directory')
    marker = store.path / '.market-demo-only'
    if not marker.exists():
        with market.db() as db:
            if db.execute('SELECT 1 FROM market_items').fetchone() or db.execute('SELECT 1 FROM market_orders').fetchone():
                raise ValueError('setup_demo requires a new isolated Marketplace')
    with store.db() as db:
        if not marker.exists() and (db.execute('SELECT 1 FROM products').fetchone() or
                                    db.execute('SELECT 1 FROM designs').fetchone() or
                                    db.execute("SELECT 1 FROM users WHERE username NOT IN ('manager')").fetchone()):
            raise ValueError('setup_demo requires a new isolated Store')
        users = {}
        for username, name, role in (('demo_consumer', '体验用户', 'user'),
                                     ('demo_creator', '演示创作者', 'user'),
                                     ('demo_reviewer', '平台审核者', 'manager')):
            row = db.execute('SELECT * FROM users WHERE username=?', (username,)).fetchone()
            if not row:
                user_id = uuid.uuid4().hex
                db.execute('INSERT INTO users VALUES(?,?,?,?,?,?)',
                           (user_id, username, name, role, password_hash(password), stamp()))
                row = db.execute('SELECT * FROM users WHERE id=?', (user_id,)).fetchone()
            users[username] = {key: row[key] for key in ('id', 'username', 'display_name', 'role')}
    marker.write_text('本次新建、独立的双端平台演示数据；非真实账号和商品。\n')
    os.chmod(marker, 0o600)
    market.grant_opc(users['demo_creator']['id'])
    # 固定码只出现在显式演示库；生产邀请始终随机，重跑不会恢复已使用状态。
    demo_code = 'HE-XIANG-DEMO-2026'
    with market.db() as db:
        db.execute('INSERT OR IGNORE INTO opc_invites VALUES(?,?,?,?,?,?,?)', (
            hashlib.sha256(demo_code.encode()).hexdigest(), users['demo_reviewer']['id'], stamp(),
            time.time() + 365 * 86400, None, None, 1))
    if not market.mine(users['demo_creator']['id']):
        creator, reviewer = users['demo_creator'], users['demo_reviewer']
        products = []
        for title, summary, price, facets in (
                ('雪松案头香氛 · 演示商品', '木质方向的实体香氛展示，用于体验选购流程；没有真实库存或配送。', 12900, ['woody']),
                ('柑橘随身香氛 · 演示商品', '清亮柑橘方向的实体香氛展示，适合与木质方向做比较；没有真实库存或配送。', 8900, ['citrus']),
                ('花香试闻套装 · 演示商品', '花香方向的试闻套装展示，先比较描述再考虑试闻；没有真实库存或配送。', 5900, ['floral'])):
            item = market.create(creator, {'kind': 'product', 'title': title, 'summary': summary,
                                         'price_cents': price, 'facets': facets})
            products.append(market.change(creator, item['id'], {'expected_revision': item['revision']}, 'publish'))
        for title, summary, price, facets, instructions, links in (
                ('案头选香顾问 · 演示插件', '付费专业咨询工具演示：从已有作品出发，比较木质方向的材料和商品。', 1900, ['woody'],
                 '关注案头选香的木质方向，先核对主调和点缀，再给出选购时需要比较的信息。', [products[0]['id']]),
                ('初次选香问答 · 演示插件', '免费咨询工具演示：帮助你理解材料的来源描述，整理下一步想比较的方向。', 0, ['citrus', 'floral'],
                 '帮助初次选香的人区分柑橘、花香和木质方向；参考来源而非推断实际混合结果。', [products[1]['id'], products[2]['id']])):
            item = market.create(creator, {'kind': 'plugin', 'title': title, 'summary': summary, 'price_cents': price,
                                         'facets': facets, 'instructions': instructions, 'linked_product_ids': links})
            item = market.change(creator, item['id'], {'expected_revision': item['revision']}, 'submit')
            item = market.change(reviewer, item['id'], {'expected_revision': item['revision'], 'decision': 'approve',
                                                        'review_note': '演示配置字段已检查；本地规则回复，没有外部代码执行。'}, 'review')
            market.change(creator, item['id'], {'expected_revision': item['revision']}, 'publish')
        work = market.create(creator, {'kind': 'work', 'title': '安静案头 · 演示作品',
            'summary': '以木质为主调的一份香气方向记录。作品关联商品，供用户从体验继续查看选购信息。',
            'facets': ['woody'], 'linked_product_ids': [products[0]['id']]})
        market.change(creator, work['id'], {'expected_revision': work['revision']}, 'publish')
    return {'accounts': [{'username': user['username'], 'display_name': user['display_name'], 'role': user['role'],
                         'opc_access': market.has_opc(user['id'], user['role'])}
                         for user in users.values()], 'items': market.public_items()}
