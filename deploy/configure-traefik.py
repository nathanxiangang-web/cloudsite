#!/usr/bin/env python3
"""Prepare Traefik and the private state directory. OpenList is configured in the UI."""
import os
from pathlib import Path
import re
import secrets
import sys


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


def configure(origin=None, network=None):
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
    if settings.get('CLOUDSITE_PROXY_SECRET') or settings.get('OPENLIST_TOKEN'):
        raise SystemExit('检测到代理密钥或手工令牌。请在独立的部署目录配置 Traefik，避免覆盖原配置。')
    if origin is None:
        def site(value):
            host = value.lower().removesuffix('/')
            return host if host.startswith('https://') else 'https://' + host

        host = ask('站点域名（HTTPS，不含路径）', lambda v: valid_site(site(v)), settings.get('PUBLIC_ORIGIN'))
        origin = site(host)
        network = ask('与 Traefik 共享的 Docker 网络名', valid_network, settings.get('CLOUDSITE_INGRESS_NETWORK'))
    if not valid_site(origin) or not valid_network(network):
        raise SystemExit('请填写不带路径的 HTTPS 域名和已有的 Docker 网络名。')
    settings.update(PUBLIC_ORIGIN=origin, CLOUDSITE_INGRESS_NETWORK=network,
                    ADMIN_PASSWORD=settings.get('ADMIN_PASSWORD') or secrets.token_urlsafe(24))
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
    temp = base / ('.env.' + secrets.token_hex(8))
    try:
        with temp.open('x', encoding='utf-8') as out:
            out.write('\n'.join(lines) + '\n')
        temp.replace(env)
    finally:
        temp.unlink(missing_ok=True)
    print(f'启动服务：sudo docker compose -f compose.traefik.yml up -d {image_option} --wait')
    print(f'接入 Traefik 后打开 {origin}/admin，用 deploy/.env 中的 ADMIN_PASSWORD 登录。')
    print('在网页中连接 OpenList、选择目录和上架方式。')


if __name__ == '__main__':
    if len(sys.argv) not in (1, 3):
        raise SystemExit('用法：sudo python3 configure-traefik.py [https://站点域名 Traefik网络名]。OpenList 账号改在网页中设置。')
    try:
        configure(*sys.argv[1:])
    except (EOFError, KeyboardInterrupt):
        raise SystemExit('\n已取消配置。') from None
    except OSError:
        raise SystemExit('无法读写配置，请检查部署目录、文件权限和剩余空间。') from None
