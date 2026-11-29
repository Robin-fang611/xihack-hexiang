"""精选构图展示：选择性采用 GLM 双端分支的作品起稿与白名单公开能力。

作品只公开数字构图，不包含私人原话、附件或制作配方。发布元数据保存在
现有 designs.data 内，不迁移表结构，也不执行第三方插件代码。
"""
import json
import uuid

from marketplace import MarketError, stamp
import services


PUBLICATION_FIELDS = frozenset({
    'published', 'public_note', 'published_at', 'publication_revision',
    'showcase_seed',
})
COMPONENT_FIELDS = (
    'profile_id', 'name', 'role', 'role_label', 'form', 'primary_family',
    'reported_facets', 'display_facets', 'source_id', 'source_url',
    'source_locator', 'profile_status', 'sample_status', 'mixing_evidence',
)
DESIGN_FIELDS = (
    'name', 'scenario', 'preferred_facets', 'deemphasized_facets', 'excluded_ids',
    'families', 'display_facets', 'main_family', 'composition_kind', 'mode',
    'data_version', 'sources',
)
LIMITATIONS = [
    '数字构图；尚未制作或实闻。',
    '原料侧面来自已整理的制造商资料，不代表组合气味。',
    '不提供制作比例、工艺、过敏原或健康疗效保证。',
]
SEED_ORIGIN = 'glm-dual-portal:367bfd7'
DEMO_WORKS = (
    {'key': 'songsheng', 'name': '松声涧语（演示）', 'scenario': '晨间阅读',
     'components': [('F02', 'main'), ('F04', 'accent')],
     'preferred_facets': ['woody', 'citrus'],
     'public_note': '演示作品：以雪松作主调、乳香作点缀的数字构图，供你继续调香。'},
    {'key': 'mushan', 'name': '暮山紫（演示）', 'scenario': '夜间阅读',
     'components': [('F01', 'main'), ('F03', 'support'), ('F05', 'accent')],
     'preferred_facets': ['woody', 'sweet', 'spicy'],
     'public_note': '演示作品：檀香、安息香与丁香的夜读构图，尚未制作或实闻。'},
    {'key': 'xinwen', 'name': '一盏辛温（演示）', 'scenario': '待客与阅读',
     'components': [('F05', 'main'), ('F02', 'support')],
     'preferred_facets': ['spicy', 'woody'],
     'public_note': '演示作品：丁香作主调、雪松作支撑的数字构图，非真实在售配方。'},
)


def design_content(data):
    """保存去重只比较设计内容，作品发布或撤下不会制造重复的私人香笺。"""
    return {key: value for key, value in data.items() if key not in PUBLICATION_FIELDS}


def _stored(data):
    try:
        value = json.loads(data)
    except (TypeError, json.JSONDecodeError):
        return None
    return value if isinstance(value, dict) else None


def _verified(data):
    """重新核验最小构图；私人描述及伪造的来源、许可和状态均不参与公开。"""
    components = data.get('components')
    if not isinstance(components, list) or not 1 <= len(components) <= 3:
        return None
    if any(not isinstance(part, dict) for part in components):
        return None
    payload = {
        'components': [{key: part[key] for key in ('profile_id', 'role', 'form') if key in part}
                       for part in components],
        'name': data.get('name') if isinstance(data.get('name'), str) else '',
        'scenario': data.get('scenario') if isinstance(data.get('scenario'), str) else '',
    }
    for key in ('preferred_facets', 'deemphasized_facets', 'excluded_ids'):
        values = data.get(key, [])
        if not isinstance(values, list) or len(values) > 64 or any(
                not isinstance(value, str) or len(value) > 200 for value in values):
            return None
        payload[key] = values
    result = services.evaluate_board(payload)
    return result.get('design') if result.get('status') == 'ok' else None


def public_works(store):
    """返回署名且已公开的有效构图。字段来自白名单及服务端重新核验结果。"""
    with store.db() as db:
        rows = db.execute(
            'SELECT d.id,d.data,d.created_at,u.display_name,u.username '
            'FROM designs d JOIN users u ON u.id=d.owner_id '
            'ORDER BY d.created_at DESC,d.id').fetchall()
    output = []
    for row in rows:
        data = _stored(row['data'])
        if not data or data.get('published') is not True:
            continue
        design = _verified(data)
        revision = data.get('publication_revision', 0)
        if design is None or type(revision) is not int or revision < 0:
            continue
        note = data.get('public_note', '')
        work = {key: design[key] for key in DESIGN_FIELDS}
        work.update({
            'id': row['id'], 'kind': 'creator_work', 'stamp': '意',
            'creator_name': str(row['display_name'] or row['username'] or '创作者')[:40],
            'components': [{key: part[key] for key in COMPONENT_FIELDS} for part in design['components']],
            'public_note': note.strip()[:500] if isinstance(note, str) else '',
            'publication_revision': revision,
            'published_at': data.get('published_at', '') if isinstance(data.get('published_at', ''), str) else '',
            'saved_at': row['created_at'], 'status': 'untested_composite_design',
            'manufacturing_approved': False, 'sensory_verified': False,
            'historical_reconstruction': False, 'limitations': list(LIMITATIONS),
            'verification': '当前资料池的数字构图核验；不是制作或实闻验证。',
            'is_demo': isinstance(data.get('showcase_seed'), str)
                       and data['showcase_seed'].startswith(SEED_ORIGIN + ':'),
        })
        output.append(work)
    return output


def change_work(store, user, market, design_id, action, payload):
    """owner 与真实 OPC 权限检查后，以当前 publication_revision 原子发布或撤下。"""
    if not user:
        raise MarketError(401, '请先进入开发端。', 'authentication_required')
    market.require_opc(user)
    if action not in ('publish', 'unpublish'):
        raise MarketError(400, '不支持这个作品操作。', 'invalid_work_action')
    if not isinstance(payload, dict) or set(payload) - {'expected_revision', 'public_note'}:
        raise MarketError(400, '作品发布只接受版本号与公开创作说明。', 'invalid_work_fields')
    expected = payload.get('expected_revision')
    if type(expected) is not int or expected < 0:
        raise MarketError(400, '请提供作品当前的非负版本号。', 'invalid_revision')
    if 'public_note' in payload and (
            not isinstance(payload['public_note'], str) or len(payload['public_note'].strip()) > 500):
        raise MarketError(400, '公开创作说明须为不超过500字的文字。', 'invalid_public_note')
    with store.db() as db:
        db.execute('BEGIN IMMEDIATE')
        row = db.execute('SELECT * FROM designs WHERE id=?', (design_id,)).fetchone()
        if not row or row['owner_id'] != user['id']:
            raise MarketError(404, '未找到可发布的作品。', 'design_not_found')
        data = _stored(row['data'])
        if data is None:
            raise MarketError(409, '这份作品暂时无法读取，请重新保存。', 'stored_design_invalid')
        current = data.get('publication_revision', 0)
        if type(current) is not int or current < 0:
            raise MarketError(409, '这份作品的版本暂时无法读取。', 'stored_design_invalid')
        if current != expected:
            raise MarketError(409, '作品已在另一处更新。当前输入保留，请刷新核对后继续。', 'work_conflict')
        if action == 'publish':
            if _verified(data) is None:
                raise MarketError(409, '这份构图与当前资料池不一致，请重新保存有效构图。', 'stored_design_invalid')
            note = payload.get('public_note', data.get('public_note', ''))
            if not isinstance(note, str) or len(note.strip()) > 500:
                raise MarketError(400, '公开创作说明须为不超过500字的文字。', 'invalid_public_note')
            data.update(published=True, public_note=note.strip(), published_at=stamp())
        else:
            data['published'] = False
        data['publication_revision'] = current + 1
        updated = db.execute('UPDATE designs SET data=? WHERE id=? AND owner_id=? AND data=?', (
            json.dumps(data, ensure_ascii=False, separators=(',', ':')), design_id, user['id'], row['data']))
        if updated.rowcount != 1:
            raise MarketError(409, '作品已在另一处更新，请刷新核对后继续。', 'work_conflict')
    return {**data, 'id': design_id, 'created_at': row['created_at']}


def seed_works(store, user, market):
    """为显式演示账号补齐三个 GLM 构图例子；不删除、修改或重发已有记录。"""
    market.require_opc(user)
    at = stamp()
    added = []
    with store.db() as db:
        db.execute('BEGIN IMMEDIATE')
        existing = set()
        for row in db.execute('SELECT data FROM designs WHERE owner_id=?', (user['id'],)):
            data = _stored(row['data'])
            marker = data.get('showcase_seed') if data else None
            if isinstance(marker, str):
                existing.add(marker)
        for sample in DEMO_WORKS:
            marker = SEED_ORIGIN + ':' + sample['key']
            if marker in existing:
                continue
            payload = {
                'name': sample['name'], 'scenario': sample['scenario'],
                'components': [{'profile_id': pid, 'role': role} for pid, role in sample['components']],
                'preferred_facets': sample['preferred_facets'], 'deemphasized_facets': [], 'excluded_ids': [],
                'user_notes': 'SHOWCASE_DEMO_PRIVATE_NOTE：这段演示私人原话不会公开。',
            }
            result = services.evaluate_board(payload)
            if result.get('status') != 'ok':
                raise MarketError(409, '示例构图与当前资料池不一致。', 'invalid_demo_work')
            design = result['design']
            design.update(published=True, public_note=sample['public_note'], published_at=at,
                          publication_revision=1, showcase_seed=marker)
            design_id = uuid.uuid4().hex
            db.execute('INSERT INTO designs VALUES(?,?,?,?)', (
                design_id, user['id'], json.dumps(design, ensure_ascii=False, separators=(',', ':')), at))
            added.append({**design, 'id': design_id, 'created_at': at})
    return added
