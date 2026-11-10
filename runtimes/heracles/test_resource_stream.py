import unittest
from resource_stream import bounded_response, resource_request
from attachment_event import AttachmentReference, Owner, InvalidAttachment
class Response:
    status_code=200; url='https://fixed'; history=()
    def __init__(self,chunks=(b'abc',),headers=None):self.chunks=chunks;self.headers=headers or {};self.closed=False
    def iter_content(self,chunk_size):yield from self.chunks
    def close(self):self.closed=True
class StreamTests(unittest.TestCase):
    def consume(self,r,cap=5):return b''.join(bounded_response(r,expected_url='https://fixed',max_bytes=cap))
    def test_success(self):
        r=Response(headers={'Content-Length':'3'});self.assertEqual(self.consume(r),b'abc');self.assertTrue(r.closed)
    def test_actual_limit(self):
        r=Response((b'abc',b'def'))
        with self.assertRaises(InvalidAttachment):self.consume(r)
        self.assertTrue(r.closed)
    def test_headers(self):
        for headers in [{'Content-Length':'6'},{'Content-Length':'4'},{'Content-Length':'-1'},{'Content-Encoding':'gzip'}]:
            r=Response(headers=headers)
            with self.assertRaises(InvalidAttachment):self.consume(r)
            self.assertTrue(r.closed)
    def test_no_redirect_or_error(self):
        for key,value in [('status_code',302),('url','https://evil'),('history',[1])]:
            r=Response();setattr(r,key,value)
            with self.assertRaises(InvalidAttachment):self.consume(r)
            self.assertTrue(r.closed)
    def test_close_when_cancelled(self):
        r=Response((b'a',b'b'));it=bounded_response(r,expected_url='https://fixed',max_bytes=5)
        next(it);it.close();self.assertTrue(r.closed)
    def test_fixed_request(self):
        ref=AttachmentReference(Owner('a','t','u','c'),'event','om_one','img_one','image','image')
        url,params=resource_request(ref);self.assertEqual(params,{'type':'image'});self.assertIn('/om_one/resources/img_one',url)
if __name__=='__main__':unittest.main()
