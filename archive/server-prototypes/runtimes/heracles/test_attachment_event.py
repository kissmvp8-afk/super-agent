import copy
import json
import unittest
from attachment_event import Owner, InvalidAttachment, extract_attachment

class EventTests(unittest.TestCase):
    def setUp(self):
        self.owner=Owner('app','tenant','user','chat')
        self.event={'schema':'2.0','header':{'event_type':'im.message.receive_v1','app_id':'app','tenant_key':'tenant','event_id':'event'},'event':{'sender':{'tenant_key':'tenant','sender_type':'user','sender_id':{'open_id':'user'}},'message':{'chat_id':'chat','chat_type':'p2p','message_type':'image','message_id':'message','content':'{"image_key":"img_one"}'}}}
    def parse(self): return extract_attachment(self.event,owner=self.owner)
    def test_image(self): self.assertEqual(self.parse().resource_type,'image')
    def test_file(self):
        self.event['event']['message'].update(message_type='file',content=json.dumps({'file_key':'file_one','file_name':'photo.pdf'}))
        self.assertEqual(self.parse().display_name,'photo.pdf')
    def test_wrong_source(self):
        for section,key in [('header','app_id'),('header','tenant_key')]:
            event=copy.deepcopy(self.event);event[section][key]='other'
            with self.assertRaises(InvalidAttachment): extract_attachment(event,owner=self.owner)
        self.event['event']['sender']['sender_id']['open_id']='other'
        with self.assertRaises(InvalidAttachment):self.parse()
    def test_groups_and_text(self):
        for key,value in [('chat_type','group'),('message_type','text'),('message_type','merge_forward')]:
            event=copy.deepcopy(self.event);event['event']['message'][key]=value
            with self.assertRaises(InvalidAttachment): extract_attachment(event,owner=self.owner)
    def test_unsafe_names(self):
        for name in ['../secret','a\\b','\nname','..']:
            self.event['event']['message'].update(message_type='file',content=json.dumps({'file_key':'file_one','file_name':name}))
            with self.assertRaises(InvalidAttachment):self.parse()
    def test_ambiguous_keys(self):
        for content in ['{"image_key":"img_one","image_key":"img_two"}','{"image_key":"img_one","task_id":"other"}','[]']:
            self.event['event']['message']['content']=content
            with self.assertRaises(InvalidAttachment):self.parse()
    def test_no_task_inference(self): self.assertFalse(hasattr(self.parse(),'task_id'))
    def test_bad_shapes(self):
        for event in [{},None,{'header':[]}]:
            with self.assertRaises(InvalidAttachment):extract_attachment(event,owner=self.owner)
if __name__=='__main__':unittest.main()
