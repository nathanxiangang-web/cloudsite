#!/usr/bin/env python3
"""Write a private OpenList login and the environment for the Traefik service."""
from getpass import getpass
from hashlib import sha256
from http.client import HTTPSConnection
import json
import os
from pathlib import Path
import re
import secrets
import sys


def post(path, body, token=None):
    headers = {'Content-Type': 'application/json'}
    if token:
        headers['Authorization'] = token
    connection = HTTPSConnection('pan.netioi.com', timeout=20)
    try:
        connection.request('POST', '/api/' + path, json.dumps(body).encode(), headers)
        response = connection.getresponse()
        if response.status != 200:
            raise SystemExit('OpenList HTTP ' + str(response.status))
        result = json.load(response)
        if result.get('code') != 200:
            raise SystemExit('OpenList ' + path + ' 登录或目录检查失败，请核对账号和授权。')
        return result['data']
    finally:
        connection.close()


def configure(origin, network, username):
    if not re.fullmatch(r'https://[a-z0-9.-]+', origin) or not re.fullmatch(r'[\w.-]+', network):
        raise SystemExit('请填写不带路径的 HTTPS 域名和已有的 Docker 网络名。')
    if os.geteuid() != 0:
        raise SystemExit('请以 root 身份运行，以设置凭据和状态目录的权限。')
    os.umask(0o077)
    base = Path(__file__).resolve().parent
    env = base / '.env'
    settings = {}
    source = env if env.exists() else base / '.env.example'
    for line in source.read_text(encoding='utf-8').splitlines():
        if not line.strip() or line.lstrip().startswith('#'):
            continue
        name, sep, value = line.partition('=')
        if not sep or not re.fullmatch('[A-Z][A-Z0-9_]*', name) or name in settings:
            raise SystemExit('配置中存在重复或无效的变量。')
        settings[name] = value
    if settings.get('OPENLIST_URL') != 'https://pan.netioi.com':
        raise SystemExit('此登录方式只适用于 pan.netioi.com。')
    password = getpass('OpenList password (hidden): ')
    if not password or not username:
        raise SystemExit('账号和密码不能为空。')
    # OpenList v4 StaticHash. This digest is itself a credential.
    digest = sha256((password + '-https://github.com/alist-org/alist').encode()).hexdigest()
    login = {'username':username, 'password':digest}
    token = post('auth/login/hash', login)['token']
    folder = '/软件' if settings.get('OPENLIST_ACCOUNT_BASE') else '/115网盘/CloudSite/软件'
    post('fs/list', {'path':folder, 'page':1, 'per_page':100, 'refresh':False}, token)
    settings.update(PUBLIC_ORIGIN=origin, CLOUDSITE_INGRESS_NETWORK=network,
                    ADMIN_PASSWORD=settings.get('ADMIN_PASSWORD') or secrets.token_urlsafe(24),
                    CLOUDSITE_PROXY_SECRET='', OPENLIST_TOKEN='')
    private = base / 'private'
    private.mkdir(mode=0o700, exist_ok=True)
    private.chmod(0o700)
    state = base / 'state'
    state.mkdir(mode=0o700, exist_ok=True)
    state.chmod(0o700)
    os.chown(state, 1000, 1000)
    for target, body, uid in [
        (private / 'openlist-login.json', json.dumps(login), 1000),
        (env, ''.join(f'{k}={v}\n' for k, v in settings.items()), 0),
    ]:
        temp = private / (target.name + '.' + secrets.token_hex(8))
        with temp.open('x', encoding='utf-8') as out:
            out.write(body)
        os.chown(temp, uid, uid)
        temp.replace(target)
    print('OpenList 目录检查通过。重新创建应用容器后配置生效。')


if __name__ == '__main__':
    if len(sys.argv) != 4:
        raise SystemExit('用法：sudo python3 configure-traefik.py https://站点域名 Traefik网络名 OpenList用户名')
    configure(*sys.argv[1:])
