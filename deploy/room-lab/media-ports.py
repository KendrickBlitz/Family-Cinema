"""Manage only the three SyncStageLab mappings on our home gateway."""
import ipaddress
from lab_network import addresses
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import urllib.request
import urllib.error
import xml.etree.ElementTree as E

if len(sys.argv)!=2 or sys.argv[1] not in ('check','add','remove','refresh'):
 raise SystemExit("usage: media-ports.py check|add|remove|refresh")
try:
 lan_ip,gateway_ip=addresses()
except ValueError as error:
 raise SystemExit(str(error)) from None
service="urn:schemas-upnp-org:service:WANIPConnection:1"
def call(op,**args):
 parts=''.join(f'<New{k}>{v}</New{k}>' for k,v in args.items())
 xml=f'<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:{op} xmlns:u="{service}">{parts}</u:{op}></s:Body></s:Envelope>'
 req=urllib.request.Request(f"http://{gateway_ip}:1900/ipc",data=xml.encode(),headers={"SOAPAction":f'"{service}#{op}"','Content-Type':'text/xml; charset="utf-8"'})
 try: resp=urllib.request.urlopen(req,timeout=5).read()
 except urllib.error.HTTPError as ex: resp=ex.read()
 return {e.tag.split('}')[-1]:e.text for e in E.fromstring(resp).iter() if e.text and e.text.strip()}
ip=call("GetExternalIPAddress")['NewExternalIPAddress']
if sys.argv[1]!='remove':
 if not (ipaddress.ip_address(ip).is_global and socket.gethostbyname('cinema.superbingbing.cn')==ip):
  raise SystemExit('WAN/DDNS mismatch')
 print('WAN matches DNS')
for port,proto in [(17882,'UDP'),(17881,'TCP'),(13478,'UDP')]:
 key=dict(RemoteHost='',ExternalPort=port,Protocol=proto)
 def read(): return call('GetSpecificPortMappingEntry',**key)
 def ours(x): return x.get('NewInternalClient')==lan_ip and x.get('NewInternalPort')==str(port) and x.get('NewPortMappingDescription')=='SyncStageLab'
 data=read()
 free=data.get('errorCode')=='714' or data.get('errorDescription')=='Entry not found !'
 print(port,proto,'free' if free else 'lab' if ours(data) else 'reserved',data.get('errorCode',''))
 if sys.argv[1] in ('add','refresh'):
  if free: print('result',call('AddPortMapping',**key,InternalPort=port,InternalClient=lan_ip,Enabled=1,PortMappingDescription='SyncStageLab',LeaseDuration=0).get('errorCode','ok'))
  if not ours(read()): raise SystemExit('unavailable')
 if sys.argv[1]=='remove' and ours(data):
  call("DeletePortMapping",**key)
  if ours(read()): raise SystemExit('could not remove mapping')

# Run only on an explicit refresh, never on a read-only check.
if sys.argv[1]=='refresh':
 directory=Path(__file__).resolve().parent
 env=directory/'media.env'
 lines=env.read_text().splitlines()
 old=[line for line in lines if line.startswith('NODE_IP=')]
 if len(old)!=1: raise SystemExit('missing or duplicate NODE_IP')
 if old[0]!='NODE_IP='+ip:
  lines[lines.index(old[0])]='NODE_IP='+ip
  temp=None
  try:
   with tempfile.NamedTemporaryFile(mode='w',dir=directory,prefix=env.name+'.',suffix='.tmp',delete=False) as out:
    temp=Path(out.name)
    temp.chmod(0o600)
    out.write('\n'.join(lines)+'\n')
    out.flush()
    os.fsync(out.fileno())
   os.replace(temp,env)
  except BaseException:
   if temp is not None:
    temp.unlink(missing_ok=True)
   raise
  subprocess.run(['docker','compose','--profile','media','up','-d','--force-recreate','livekit'],cwd=directory,check=True)
