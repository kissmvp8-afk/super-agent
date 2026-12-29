"""Local HTTP integration against an in-process fake, never a real hub."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import threading
import unittest
from super_agent.autoloop_http import EventsHTTPTransport

class Handler(BaseHTTPRequestHandler):
    received=[]
    def log_message(self,*args):pass
    def do_POST(self):
        data=self.rfile.read(int(self.headers['Content-Length']))
        self.__class__.received.append((self.path,self.headers.get('Authorization'),json.loads(data)))
        payload=json.dumps({'event':42,'duplicate':False,'routed':['sample']}).encode()
        self.send_response(200);self.send_header('Content-Length',str(len(payload)));self.end_headers();self.wfile.write(payload)

class LocalHTTPTests(unittest.TestCase):
    def test_socket_round_trip_fake_source(self):
        Handler.received=[]
        try: server=ThreadingHTTPServer(('127.0.0.1',0),Handler)
        except PermissionError as exc:self.skipTest('sandbox denied local sockets: '+str(exc))
        t=threading.Thread(target=server.serve_forever,daemon=True);t.start()
        try:
            client=EventsHTTPTransport('http://127.0.0.1:'+str(server.server_port),token='fake-test-token',enabled=True)
            ack=client.submit_event({'id':'test-1','type':'test.start','hops':0,'summary':'模拟'})
            self.assertEqual(ack.disposition,'accepted');self.assertFalse(ack.execution_verified)
            self.assertEqual(Handler.received[0][0],'/v1/events');self.assertEqual(Handler.received[0][1],'Bearer fake-test-token')
            self.assertEqual(Handler.received[0][2]['summary'],'模拟')
        finally:server.shutdown();server.server_close();t.join(2)
