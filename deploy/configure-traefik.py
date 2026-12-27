#!/usr/bin/env python3
"""Prepare Traefik deployment. The three-argument form also configures legacy OpenList login."""
from getpass import GetPassWarning, getpass
from hashlib import sha256
from http.client import HTTPException, HTTPSConnection
import json
import os
from pathlib import Path
import re
import secrets
import sys
import warnings


account_root = '/115网盘/CloudSite'
software_root = account_root + '/软件'


def valid_site(value):
    if not value.startswith('https://') or len(value) > 261:
        return False
    return all(re.fullmatch(r'[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?', label)
               for label in value[8:].split('.'))


def valid_network(value):
    return re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]*', value)


def ask(prompt, valid, default=''):
    hint = f' [{default}]' if default and valid(default) else ''
    while True:
        answer = input(prompt + hint + '：').strip() or (default if hint else '')
        if answer and valid(answer):
            return answer
        print('填写有误，请按提示重新输入。')


def wizard(settings, existing):
    if settings.get('CLOUDSITE_PROXY_SECRET') or settings.get('OPENLIST_TOKEN'):
        raise SystemExit('检测到已有代理密钥或手工令牌。请在独立的部署目录配置 Traefik，避免覆盖原配置。')
    print('CloudSite · Traefik 部署引导\n按回车采用方括号中的选项，Ctrl+C 取消。')

    def site(value):
        value = value.lower()
        if value.endswith('/'):
            value = value[:-1]
        return value if value.startswith('https://') else 'https://' + value

    host = ask('站点域名（HTTPS，不含路径）', lambda v: valid_site(site(v)), settings.get('PUBLIC_ORIGIN'))
    network = ask('与 Traefik 共享的 Docker 网络名', valid_network, settings.get('CLOUDSITE_INGRESS_NETWORK'))
    mode = ask('同步后  1. 手动审核新文件  2. 自动上架，所有访客可下载', lambda v: v in ('1', '2'),
               '2' if existing and settings.get('CLOUDSITE_AUTO_PUBLISH') == 'true' else '1')
    settings['CLOUDSITE_AUTO_PUBLISH'] = 'true' if mode == '2' else 'false'
    return site(host), network


def post(path, body, token=None):
    step = '读取目录失败，请检查账号根目录和读取权限' if token else '登录失败，请核对 OpenList 账号和密码'
    headers = {'Content-Type': 'application/json'}
    if token:
        headers['Authorization'] = token
    connection = HTTPSConnection('pan.netioi.com', timeout=20)
    try:
        connection.request('POST', '/api/' + path, json.dumps(body).encode(), headers)
        response = connection.getresponse()
        if response.status != 200:
            raise SystemExit(f'OpenList {step}（HTTP {response.status}）。')
        result = json.load(response)
        if not isinstance(result, dict) or result.get('code') != 200 or not isinstance(result.get('data'), dict):
            raise SystemExit(f'OpenList {step}。')
        return result['data']
    except (OSError, HTTPException, ValueError):
        raise SystemExit('无法连接 OpenList 或响应无效，请检查网络和服务状态。') from None
    finally:
        connection.close()


def legacy_login(settings, username):
    if settings.get('OPENLIST_URL') != 'https://pan.netioi.com':
        raise SystemExit('此登录方式只适用于 pan.netioi.com。')
    if settings.get('OPENLIST_ROOT') != software_root:
        raise SystemExit(f'请将 OPENLIST_ROOT 设为 {software_root}。')
    if not username.strip() or not username.isprintable():
        raise SystemExit('请填写有效的 OpenList 账号。')
    if settings.get('OPENLIST_ACCOUNT_BASE', '') not in ('', account_root):
        raise SystemExit(f'OPENLIST_ACCOUNT_BASE 应留空或设为 {account_root}。')
    with warnings.catch_warnings():
        warnings.simplefilter('error', GetPassWarning)
        try:
            password = getpass('OpenList 密码（输入时隐藏）：')
        except GetPassWarning:
            raise SystemExit('请在支持隐藏密码的交互式终端中运行。') from None
    if not password:
        raise SystemExit('密码不能为空。')
    # OpenList v4 StaticHash. This digest is itself a credential.
    digest = sha256((password + '-https://github.com/alist-org/alist').encode()).hexdigest()
    login = {'username':username, 'password':digest}
    print('正在验证 OpenList 登录和软件目录读取权限…')
    token = post('auth/login/hash', login).get('token')
    if not isinstance(token, str) or not token.strip() or not token.isprintable():
        raise SystemExit('OpenList 未返回有效令牌，请检查登录方式。')
    folder = '/软件' if settings.get('OPENLIST_ACCOUNT_BASE') else software_root
    listing = post('fs/list', {'path':folder, 'page':1, 'per_page':100, 'refresh':False}, token)
    total = listing.get('total')
    if type(total) is not int or total < 0 or (total and not isinstance(listing.get('content'), list)):
        raise SystemExit('OpenList 返回的目录数据不完整，请检查账号权限。')
    return login


def configure(origin=None, network=None, username=None):
    if not hasattr(os, 'geteuid') or os.geteuid() != 0:
        raise SystemExit('请以 root 身份运行，以设置凭据和状态目录的权限。')
    os.umask(0o077)
    base = Path(__file__).resolve().parent
    env = base / '.env'
    settings = {}
    source = env if env.exists() else base / '.env.example'
    lines = source.read_text(encoding='utf-8').splitlines()
    for line in lines:
        if not line.strip() or line.lstrip().startswith('#'):
            continue
        name, sep, value = line.partition('=')
        if not sep or not re.fullmatch('[A-Z][A-Z0-9_]*', name) or name in settings:
            raise SystemExit('配置中存在重复或无效的变量。')
        settings[name] = value
    if settings.get('ADMIN_PASSWORD') and len(settings['ADMIN_PASSWORD'].strip()) < 12:
        raise SystemExit('已有 ADMIN_PASSWORD 不足 12 个字符，请先修改。')
    if origin is None:
        origin, network = wizard(settings, env.exists())
    if not valid_site(origin) or not valid_network(network):
        raise SystemExit('请填写不带路径的 HTTPS 域名和已有的 Docker 网络名。')
    login = legacy_login(settings, username) if username is not None else None
    settings.update(PUBLIC_ORIGIN=origin, CLOUDSITE_INGRESS_NETWORK=network,
                    ADMIN_PASSWORD=settings.get('ADMIN_PASSWORD') or secrets.token_urlsafe(24),
                    CLOUDSITE_PROXY_SECRET='', OPENLIST_TOKEN='')
    image_option = '--no-build' if settings.get('CLOUDSITE_IMAGE') else '--build'
    # Preserve comments and custom keys on subsequent runs.
    for i, line in enumerate(lines):
        name = line.partition('=')[0]
        if name in settings:
            lines[i] = name + '=' + settings.pop(name)
    lines.extend(f'{k}={v}' for k, v in settings.items())
    private = base / 'private'
    private.mkdir(mode=0o700, exist_ok=True)
    # The read-only directory mount needs traversal by the container's GID.
    os.chown(private, 0, 1000)
    private.chmod(0o710)
    state = base / 'state'
    state.mkdir(mode=0o700, exist_ok=True)
    state.chmod(0o700)
    os.chown(state, 1000, 1000)
    writes = []
    if login is not None:
        writes.append((private / 'openlist-login.json', json.dumps(login), 1000))
    writes.append((env, '\n'.join(lines) + '\n', 0))
    for target, body, uid in writes:
        temp = private / (target.name + '.' + secrets.token_hex(8))
        with temp.open('x', encoding='utf-8') as out:
            out.write(body)
        os.chown(temp, uid, uid)
        temp.replace(target)
    print('站点配置已保存。')
    print('1. 在 deploy 目录启动服务：')
    print(f'   sudo docker compose -f compose.traefik.yml up -d {image_option} --force-recreate --wait')
    print(f'2. 配置 Traefik 路由后，打开 {origin}/admin。')
    print('3. 使用 deploy/.env 中的 ADMIN_PASSWORD 登录，检查 OpenList 连接后同步软件目录。'
          if login else '3. 使用 deploy/.env 中的 ADMIN_PASSWORD 登录，在后台配置 OpenList 地址、账号、密码和映射目录。')


if __name__ == '__main__':
    if len(sys.argv) not in (1, 4):
        raise SystemExit('用法：sudo python3 configure-traefik.py [https://站点域名 Traefik网络名 OpenList用户名]')
    try:
        configure(*sys.argv[1:])
    except (EOFError, KeyboardInterrupt):
        raise SystemExit('\n已取消配置。') from None
    except OSError:
        raise SystemExit('无法读写配置，请检查部署目录、文件权限和剩余空间。') from None
