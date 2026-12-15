#!/usr/bin/env python3
"""Generate private Nginx settings from a trusted LAN address and CIDR."""
import ipaddress
import re
import secrets
import sys
from pathlib import Path

folder=Path(__file__).resolve().parent
if len(sys.argv)!=3:
    raise SystemExit('用法：python3 configure-lan.py <服务器 IPv4> <允许访问的内网 CIDR>')
try:
    ip=ipaddress.IPv4Address(sys.argv[1])
    net=ipaddress.IPv4Network(sys.argv[2],strict=True)
except ValueError as e:
    raise SystemExit(str(e))
rfc1918=[ipaddress.IPv4Network(n) for n in ('10.0.0.0/8','172.16.0.0/12','192.168.0.0/16')]
if not any(net.subnet_of(block) for block in rfc1918) or ip not in net or ip in (net.network_address,net.broadcast_address):
    raise SystemExit('仅允许包含服务器 IPv4 的 RFC1918 私网，不接受公网或默认路由。')
env=folder/'.env'
conf=folder/'lan-proxy.conf'
if not env.is_file() or conf.exists():
    raise SystemExit('先创建 .env；已有 lan-proxy.conf 时不会覆盖，请先备份并处理旧配置。')
lines=env.read_text(encoding='utf-8').splitlines()
vals={}
for line in lines:
    if re.match(r'^[A-Z][A-Z0-9_]*=',line):
        key,value=line.split('=',1)
        if key in vals: raise SystemExit('配置变量重复：'+key)
        vals[key]=value
if not vals.get('OPENLIST_TOKEN','').strip():
    raise SystemExit('请先填入站点专用 OPENLIST_TOKEN。')
password=vals.get('ADMIN_PASSWORD','') or secrets.token_urlsafe(24)
if len(password.strip())<12:
    raise SystemExit('ADMIN_PASSWORD 不得少于 12 个字符。')
key=secrets.token_hex(32)
changes={'ADMIN_PASSWORD':password,'CLOUDSITE_PROXY_SECRET':key}
new_lines=[line.split('=',1)[0]+'='+changes.get(line.split('=',1)[0],line.split('=',1)[1])
           if re.match(r'^[A-Z][A-Z0-9_]*=',line) else line for line in lines]
new_lines += [name+'='+value for name,value in changes.items() if name not in vals]
template=(folder/'lan-proxy.conf.example').read_text(encoding='utf-8')
rendered=template.replace('__LAN_IP__',str(ip)).replace('__LAN_CIDR__',str(net)).replace('__PROXY_SECRET__',key)
tmp=folder/'.env.lan-stage'
with tmp.open('x',encoding='utf-8') as f:
    tmp.chmod(0o600)
    f.write('\n'.join(new_lines)+'\n')
with conf.open('x',encoding='utf-8') as f:
    conf.chmod(0o600)
    f.write(rendered)
tmp.replace(env)
print(f'已生成配置，站点入口：http://{ip}:3000')
