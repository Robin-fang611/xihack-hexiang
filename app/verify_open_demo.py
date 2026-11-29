"""Final two-portal acceptance with disposable data and no login or registration."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
from datetime import datetime
from zoneinfo import ZoneInfo

import server
from marketplace import Marketplace, setup_demo
from showcase import seed_works
from iteration_cycle import runtime_manifest

ROOT = Path(__file__).resolve().parent
OUTPUT = Path(os.environ.get('XIHA_QA_OUTPUT', str(ROOT / 'verification' / 'open-demo')))


def main():
    OUTPUT.mkdir(parents=True, exist_ok=True)
    manifest = runtime_manifest(ROOT.parent)
    checks = []
    unit = subprocess.run([sys.executable, '-m', 'unittest', '-v', 'test_open_demo',
                           'test_showcase', 'test_marketplace', 'test_opc_access', 'test_app',
                           'test_conflict', 'test_intent', 'test_session_race', 'test_simulation'],
                          cwd=ROOT, capture_output=True, text=True, timeout=180)
    (OUTPUT / '接口与模块验收.txt').write_text(unit.stdout + unit.stderr)
    checks.append({'name': '免登录、作品合入与原权限模块', 'passed': unit.returncode == 0})
    if unit.returncode:
        print(unit.stdout + unit.stderr)
    with tempfile.TemporaryDirectory(prefix='hexiang-open-demo-') as directory:
        store = server.Store(Path(directory))
        market = Marketplace(store.path / 'marketplace.sqlite3')
        setup_demo(market, store)
        http = server.AppServer(('127.0.0.1', 0), store, market=market, open_demo=True)
        seed_works(store, http.open_personas['opc'], market)
        thread = threading.Thread(target=http.serve_forever, daemon=True)
        thread.start()
        try:
            node = shutil.which('node')
            if not node:
                raise RuntimeError('需要已有 Node.js，不自动安装依赖。')
            browser = subprocess.run([node, str(ROOT / 'qa_open_demo.cjs')], cwd=ROOT,
                env={**os.environ, 'XIHA_QA_BASE': f'http://127.0.0.1:{http.server_port}',
                     'XIHA_QA_OUTPUT': str(OUTPUT)}, capture_output=True, text=True, timeout=240)
            (OUTPUT / '浏览器执行日志.txt').write_text(browser.stdout + browser.stderr)
            print(browser.stdout + browser.stderr)
            checks.append({'name': '双端直接体验、作品发布起稿与选购', 'passed': browser.returncode == 0})
        finally:
            http.shutdown(); http.server_close(); thread.join(timeout=5)
    checks.append({'name': '验收期间运行源码一致', 'passed': runtime_manifest(ROOT.parent) == manifest})
    result = {'passed': all(check['passed'] for check in checks), 'checks': checks,
              'checked_at': datetime.now(ZoneInfo('Asia/Shanghai')).isoformat(),
              'source_sha256': manifest,
              'source_branch': 'feature/dual-portal',
              'source_commit': '367bfd7201ffaf5b8ccfbb9c084c592ce81aa58c',
              'scope': '隔离本机免登录双端；结构化作品选择性合入，无真实支付、气味、外部模型或生产部署'}
    (OUTPUT / '整体验收.json').write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n')
    print(json.dumps({'passed': result['passed'], 'checks': checks}, ensure_ascii=False))
    return 0 if result['passed'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
