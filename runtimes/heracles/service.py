"""Heracles owner-only SDK receiver. Requires trusted selected task before fetch."""
import fcntl,json,logging,os,queue,signal,socket,stat,threading,time
from pathlib import Path
import lark_oapi as lark
import requests
from attachment_event import Owner
from resource_stream import resource_request,bounded_response
from task_receiver import TaskReceiver
from receipt_ingress import admit_authenticated_event,reject_at_ingress,unavailable_line
ROOT=Path('/root/workspace/heracles-runtime')
def private(name):
    fd=os.open(ROOT/name,os.O_RDONLY|os.O_NOFOLLOW);m=os.fstat(fd)
    assert stat.S_ISREG(m.st_mode) and m.st_uid==0 and stat.S_IMODE(m.st_mode)==0o600
    with os.fdopen(fd) as f:return f.read()
def download(ref,*,max_bytes):
    url,params=resource_request(ref)
    with requests.Session() as s:
        s.trust_env=False
        with s.post('https://open.larksuite.com/open-apis/auth/v3/tenant_access_token/internal',json={'app_id':ref.owner.app_id,'app_secret':private('app-secret')},timeout=20,allow_redirects=False) as auth:
            if auth.status_code!=200:raise ValueError('authentication failed')
            data=auth.json()
            if data.get('code')!=0 or not data.get('tenant_access_token'):raise ValueError('authentication failed')
        response=s.get(url,params=params,headers={'Authorization':'Bearer '+data['tenant_access_token'],'Accept-Encoding':'identity'},stream=True,timeout=(10,30),allow_redirects=False)
        yield from bounded_response(response,expected_url=url+'?type='+ref.resource_type,max_bytes=max_bytes)
def main():
    assert os.geteuid()==0 and socket.gethostname()=='iZ0xi2ajzkmzaiftigbvuxZ'
    os.umask(0o077);logging.disable(logging.CRITICAL)
    lock=os.open(ROOT/'listener.lock',os.O_CREAT|os.O_RDWR|os.O_NOFOLLOW,0o600)
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    pairing=json.loads(private('owner-pairing.json'))
    assert pairing['kind']=='user_confirmed_installation' and pairing['app_id']=='cli_aa677fba65785e26'
    owner=Owner(pairing['app_id'],pairing['tenant_key'],pairing['user_open_id'],pairing['chat_id'])
    root=ROOT/'quarantine';root.mkdir(mode=0o700,exist_ok=True)
    # Initialize private tables, never register/select real requests automatically.
    receiver=TaskReceiver(root,owner,download,clock=time.time);receiver.close()
    work=queue.Queue(maxsize=8);stop=threading.Event()
    def sink(line):print(line,flush=True)
    def receiver_factory():
        return TaskReceiver(root,owner,download,clock=time.time,audit_sink=sink)
    def worker():
        while not stop.is_set():
            try:event,received_at=work.get(timeout=1)
            except queue.Empty:continue
            r=None
            try:
                r=receiver_factory()
                r.receive_authenticated_sdk(event,enabled=True,received_at=received_at)
            except Exception:
                # The receiver wrote a correlated structured receipt before
                # re-raising. Do not log raw exceptions or duplicate rejections.
                # An audit/storage failure is reported separately, not success.
                if r is None or r.last_receipt is None:
                    sink(unavailable_line(time.time,'worker'))
            finally:
                if r:r.close()
                work.task_done()
    thread=threading.Thread(target=worker,daemon=True);thread.start()
    def receive(data):
        try:
            # Reject text before serialization: never persist/log private text.
            if data.event.message.message_type not in ('image','file'):return
            event=json.loads(lark.JSON.marshal(data))
        except Exception:
            reject_at_ingress(None,'malformed_event',receiver_factory=receiver_factory,clock=time.time,sink=sink)
            return
        admit_authenticated_event(event,owner=owner,work=work,receiver_factory=receiver_factory,clock=time.time,sink=sink)
    dispatcher=lark.EventDispatcherHandler.builder('','').register_p2_im_message_receive_v1(receive).build()
    class Client(lark.ws.Client):
        async def _connect(self):
            await super()._connect();print('HERACLES_TASK_RECEIVER_CONNECTED',flush=True)
    client=Client(owner.app_id,private('app-secret'),event_handler=dispatcher,domain=lark.LARK_DOMAIN,log_level=lark.LogLevel.ERROR)
    def terminate(*_):stop.set();raise SystemExit(0)
    signal.signal(signal.SIGTERM,terminate);signal.signal(signal.SIGINT,terminate)
    client.start()
if __name__=='__main__':
    try:main()
    except SystemExit:raise
    except BaseException as exc:print('HERACLES_SERVICE_FAILED_'+type(exc).__name__,flush=True);raise SystemExit(1)
