"""以隔离账号和数据库验收双端市场，不使用真实运行资料或支付。"""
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
from marketplace import setup_demo
from iteration_cycle import runtime_manifest

ROOT = Path(__file__).resolve().parent
OUTPUT = Path(os.environ.get('XIHA_QA_OUTPUT', str(ROOT / 'verification' / 'dual-portal')))


def main():
    OUTPUT.mkdir(parents=True, exist_ok=True)
    manifest = runtime_manifest(ROOT.parent)
    checks = []
    unit = subprocess.run([sys.executable, '-m', 'unittest', '-v', 'test_marketplace', 'test_opc_access'],
                          cwd=ROOT, capture_output=True, text=True, timeout=120)
    (OUTPUT / '市场接口验收.txt').write_text(unit.stdout + unit.stderr)
    checks.append({'name': '市场接口与权限', 'passed': unit.returncode == 0})
    if unit.returncode:
        print(unit.stdout + unit.stderr)
    with tempfile.TemporaryDirectory(prefix='hexiang-market-browser-') as directory:
        store = server.Store(Path(directory))
        http = server.AppServer(('127.0.0.1', 0), store)
        setup_demo(http.market, store)
        thread = threading.Thread(target=http.serve_forever, daemon=True)
        thread.start()
        try:
            node = shutil.which('node')
            if not node:
                raise RuntimeError('需要已有 Node.js，本脚本不会安装依赖。')
            browser = subprocess.run([node, str(ROOT / 'qa_marketplace.cjs')], cwd=ROOT,
                env={**os.environ, 'XIHA_QA_BASE': f'http://127.0.0.1:{http.server_port}',
                     'XIHA_QA_OUTPUT': str(OUTPUT)}, capture_output=True, text=True, timeout=240)
            (OUTPUT / '浏览器执行日志.txt').write_text(browser.stdout + browser.stderr)
            print(browser.stdout + browser.stderr)
            checks.append({'name': '真实浏览器双端闭环与布局', 'passed': browser.returncode == 0})
            navigation = subprocess.run([node, str(ROOT / 'qa_navigation.cjs')], cwd=ROOT,
                env={**os.environ, 'XIHA_QA_BASE': f'http://127.0.0.1:{http.server_port}',
                     'XIHA_QA_OUTPUT': str(OUTPUT)}, capture_output=True, text=True, timeout=240)
            (OUTPUT / '导航权限执行日志.txt').write_text(navigation.stdout + navigation.stderr)
            print(navigation.stdout + navigation.stderr)
            checks.append({'name': '三类导航、个人资产与邀请制OPC', 'passed': navigation.returncode == 0})
        finally:
            http.shutdown()
            http.server_close()
            thread.join(timeout=5)
    checks.append({'name': '运行源在验收期间一致', 'passed': runtime_manifest(ROOT.parent) == manifest})
    result = {'passed': all(check['passed'] for check in checks), 'checks': checks,
              'checked_at': datetime.now(ZoneInfo('Asia/Shanghai')).isoformat(),
              'source_sha256': manifest,
              'scope': '隔离软件验收；不证明真实模型、气味、制造、实际支付、配送或生产部署'}
    (OUTPUT / '整体验收.json').write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n')
    print(json.dumps({'passed': result['passed'], 'checks': checks}, ensure_ascii=False))
    return 0 if result['passed'] else 1


if __name__ == '__main__':
    raise SystemExit(main())
