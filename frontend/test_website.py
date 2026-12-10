"""Public HTTP boundaries, signed sessions and offline dataset publishing."""
import http.client
from io import BytesIO
import json
import socket
from pathlib import Path
import sys
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'frontend'), str(ROOT/'.codex/skills/wanxiangqi-knowledge/scripts')]
import server
import workspace


class PublicHttpTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        (self.root/'knowledge').mkdir()
        (self.root/'knowledge/index.meta.json').write_text('{"notes":[]}', encoding='utf-8')
        self.config = self.root/'admins.json'
        self.config.write_text(json.dumps({'sessionSecret':'s'*48,'sessionTtlHours':168,
            'users':[{'username':'klywa','password':'aa2025'}]}), encoding='utf-8')
        with patch('crawler.Runtime', side_effect=AssertionError('public must not create crawler')):
            self.http = server.create_server(self.root, 0, public=True, base_path='/os-tutorial',
                origin='https://klywa.xyz', auth_config=self.config, state_dir=self.root/'state')
        self.addCleanup(self.http.server_close)
        self.thread = threading.Thread(target=self.http.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self.http.shutdown)
        self.cookie = ''

    def call(self, path, method='GET', data=None, origin='https://klywa.xyz', cookie=None, forwarded=None):
        conn = http.client.HTTPConnection('127.0.0.1', self.http.server_port, timeout=10)
        headers = {'Host':'klywa.xyz','Content-Type':'application/json','Origin':origin,
                   'Cookie':self.cookie if cookie is None else cookie}
        if forwarded:headers['X-Forwarded-For']=forwarded
        conn.request(method, path, body=None if data is None else json.dumps(data), headers=headers)
        res = conn.getresponse()
        body = res.read()
        value = body if res.getheader('Content-Type') == 'application/zip' else json.loads(body) if body else {}
        out = (res.status, value, dict(res.getheaders()))
        conn.close()
        return out

    def login(self):
        code, data, headers = self.call('/os-tutorial/api/auth/login', 'POST',
                                      {'username':'klywa','password':'aa2025'})
        self.assertEqual(code, 200, data)
        self.cookie = headers['Set-Cookie'].split(';')[0]
        return headers['Set-Cookie']

    def test_guest_cannot_read_or_write(self):
        code, data, _ = self.call('/os-tutorial/api/auth/me')
        self.assertEqual((code, data['mode'], data['role']), (200,'public','guest'))
        self.assertEqual(self.call('/os-tutorial/api/notes/catalog')[0], 401)
        self.assertEqual(self.call('/os-tutorial/api/dashboard')[0], 401)
        self.assertEqual(self.call('/os-tutorial/api/notes/n', 'PUT', {})[0], 401)
        self.assertEqual(self.call('/api/notes/catalog')[0], 404)

    def test_bundle_submit_accepts_large_private_trace_with_login(self):
        route = '/os-tutorial/api/proposals/note-bundle/submit'
        self.assertEqual(self.call(route, 'POST', {})[0], 403)
        self.login()
        node = {'id':'heading','type':'heading','level':1,'title':'待审笔记'}
        data = {'document':{'notes':[{'body':{'schema_version':6,'nodes':[node]},
                 'metadata':{'id':'new-note','title':node['title'],'type':'other'}}]},
                'detail':{'schema_version':1,'run_id':'run-1','notes':{'new-note':{'nodes':{
                    node['id']:{'stage_ids':['stage'], 'generated_value':None}}}},
                    'stages':{'stage':{'label':'字段生成','prompt':'a'*2_001_000}}}}
        status, result, _ = self.call(route, 'POST', data)
        self.assertEqual(status, 200, result)
        proposal_id, = result['ids']
        path = '/os-tutorial/api/proposals/'+proposal_id
        self.assertEqual(len(self.call(path)[1]['trace']['stages']['stage']['prompt']), 2_001_000)
        self.assertEqual(self.call(path,cookie='')[0], 401)

    def test_season_catalog_and_independent_empty_datasets(self):
        import json_store
        self.login()
        a=json_store.create(self.root, {'type':'other','title':'甲攻略','request_id':'season-aa'})
        b=json_store.create(self.root, {'type':'other','title':'乙攻略','request_id':'season-bb','seasons':['S2']})
        api='/os-tutorial/api/'
        for season, included, excluded in (('S1',a,b),('S2',b,a)):
            query='?season='+season
            code, catalog, _=self.call(api+'notes/catalog'+query)
            self.assertEqual(code,200)
            self.assertEqual([n['id'] for n in catalog['notes']],[included['id']])
            self.assertEqual(self.call(api+'notes/search'+query)[1]['ids'],[included['id']])
            self.assertEqual(self.call(api+'notes/'+included['id']+'/reading'+query)[0],200)
            self.assertEqual(self.call(api+'notes/'+excluded['id']+'/revision'+query)[0],404)
        self.assertEqual(self.call(api+'cards?season=S2')[1],[])
        self.assertEqual(self.call(api+'templates?season=S2')[1]['groups'],[])
        self.assertEqual(self.call(api+'templates/changes?season=S2','POST',{})[0],400)

    def test_note_zip_matches_formal_season_and_single_note_markdown(self):
        import json_store
        from note_export import note_markdown

        url = '/os-tutorial/api/notes/export.zip'
        self.assertEqual(self.call(url)[0], 401)
        self.login()
        self.assertEqual(self.call(url)[0], 400)
        self.assertEqual(self.call(url+'?season=unknown')[0], 400)
        notes = [
            json_store.create(self.root, {'type':'other','title':'甲/攻略','request_id':'export-1'}),
            json_store.create(self.root, {'type':'other','title':'甲?攻略','request_id':'export-2'}),
            json_store.create(self.root, {'type':'other','title':'共用攻略','request_id':'export-3','seasons':['S1','S2']}),
            json_store.create(self.root, {'type':'other','title':'第二赛季','request_id':'export-4','seasons':['S2']}),
        ]
        for season, expected in (('S1', notes[:3]), ('S2', notes[2:])):
            status, body, headers = self.call(url+'?season='+season)
            self.assertEqual(status, 200, body)
            self.assertEqual(headers['Cache-Control'], 'no-store')
            self.assertIn(season+'.zip', headers['Content-Disposition'])
            with ZipFile(BytesIO(body)) as archive:
                self.assertEqual(len(archive.namelist()), len(expected))
                self.assertTrue(all('/' not in name and '?' not in name and name.endswith('.md')
                                    for name in archive.namelist()))
                if season == 'S1':
                    self.assertEqual(sum(name.startswith('甲_攻略') for name in archive.namelist()), 2)
                originals = []
                for note in expected:
                    path = '/os-tutorial/api/notes/'+note['id']+'/reading?season='+season
                    reading = self.call(path)[1]
                    originals.append(note_markdown(note['title'], reading))
                self.assertCountEqual([archive.read(name).decode('utf-8') for name in archive.namelist()], originals)

    def test_note_zip_includes_each_legacy_player_branch(self):
        from note_export import build_archive

        note = {'title':'灵活变阵','revision':'revision-a','seasons':['S1']}
        readings = {
            None: {'player_options':[{'id':'p1','name':'棋手甲'},{'id':'p2','name':'棋手乙'}]},
            'p1': {'opening':'甲的开头','sections':[{'title':'打法要点','markdown':'甲的正文'}]},
            'p2': {'opening':'乙的开头','sections':[{'title':'打法要点','markdown':'乙的正文'}]},
        }
        with patch('note_export.seasons.members',return_value={'lineup-a':{'revision':'revision-a'}}), \
             patch('note_export.json_store.resolve_note',return_value=note), \
             patch('note_export.reading_document',side_effect=lambda note, player=None:readings[player]):
            body = build_archive(self.root,'S1')
        with ZipFile(BytesIO(body)) as archive:
            self.assertEqual(archive.namelist(),['灵活变阵 - 棋手甲.md','灵活变阵 - 棋手乙.md'])
            self.assertIn('甲的开头\n\n## 打法要点\n\n甲的正文',archive.read(archive.namelist()[0]).decode('utf-8'))
            self.assertIn('乙的正文',archive.read(archive.namelist()[1]).decode('utf-8'))

    def test_public_unix_listener_enables_address_reuse(self):
        with patch.object(server.sys,'platform','linux'):
            http=server.create_server(self.root,0,public=True,auth_config=self.config,
                                      state_dir=self.root/'state')
        try:
            self.assertEqual(http.socket.getsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR),1)
        finally:
            http.server_close()

    def test_public_windows_listener_keeps_exclusive_binding(self):
        with patch.object(server.sys,'platform','win32'):
            http=server.create_server(self.root,0,public=True,auth_config=self.config,
                                      state_dir=self.root/'state')
        try:
            self.assertEqual(http.socket.getsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR),0)
        finally:
            http.server_close()

    @unittest.skipIf(sys.platform=='win32','POSIX TIME_WAIT restart integration')
    def test_public_listener_rebinds_after_health_connection(self):
        port=self.http.server_port
        self.assertEqual(self.call('/os-tutorial/api/health')[0],200)
        self.http.shutdown(); self.thread.join(); self.http.server_close()
        restarted=server.create_server(self.root,port,public=True,auth_config=self.config,
                                       state_dir=self.root/'state')
        restarted.server_close()

    def test_login_cookie_tampering_origin_and_logout(self):
        self.assertEqual(self.call('/os-tutorial/api/auth/login','POST',{'username':'klywa','password':'bad'})[0],401)
        cookie = self.login()
        for attribute in ('HttpOnly','Secure','SameSite=Lax','Path=/os-tutorial'):
            self.assertIn(attribute,cookie)
        self.assertEqual(self.call('/os-tutorial/api/auth/me')[1]['role'],'admin')
        self.assertEqual(self.call('/os-tutorial/api/auth/me',cookie=self.cookie+'x')[1]['role'],'guest')
        self.assertEqual(self.call('/os-tutorial/api/notes/n','PUT',{},origin='https://evil.example')[0],403)
        self.assertEqual(self.call('/os-tutorial/api/auth/logout','POST',{})[0],200)

    def test_disabled_routes_stay_disabled_for_admin_all_methods(self):
        self.login()
        for path in ('crawler/activity','crawler/creators/resume','sources','topics/catalog',
                     'official-sync/run','dashboard/usage/refresh','annotations','notes/n/versions',
                     'local-service/status','local-service/stop'):
            for method in ('GET','POST','PUT','DELETE'):
                with self.subTest(path=path,method=method):
                    self.assertEqual(self.call('/os-tutorial/api/'+path,method,{} if method!='GET' else None)[0],404)

    def test_config_change_revokes_existing_session_and_fail_closed(self):
        self.login()
        self.config.write_text('{}',encoding='utf-8')
        self.assertEqual(self.call('/os-tutorial/api/auth/me')[1]['role'],'guest')
        self.assertEqual(self.call('/os-tutorial/api/auth/login','POST',{'username':'klywa','password':'aa2025'})[0],503)

    def test_login_rate_limit(self):
        codes=[self.call('/os-tutorial/api/auth/login','POST',{'username':'x','password':'x'})[0] for _ in range(12)]
        self.assertIn(429,codes)

    def test_proxy_client_rate_limit_does_not_lock_other_visitors(self):
        for _ in range(10):self.call('/os-tutorial/api/auth/login','POST',{'username':'x','password':'x'},forwarded='198.51.100.10')
        self.assertEqual(self.call('/os-tutorial/api/auth/login','POST',{'username':'klywa','password':'aa2025'},forwarded='203.0.113.20')[0],200)

    def test_admin_save_revision_and_pending_sync_keep_content(self):
        import json_store
        row={'id':'n','type':'other','title':'测试笔记','path':'knowledge/other/测试笔记.json','aliases':[]}
        body={'schema_version':6,'nodes':[{'id':'title','type':'heading','level':1,'title':'测试笔记'}]}
        with workspace.store_lock(self.root):
            json_store.save(self.root,[{'body':body,'metadata':row}],partial=True)
        state={'state':'synced'}
        def saved():state.update(state='pending');return state
        self.http.sync=SimpleNamespace(status=lambda **kwargs:dict(state),enqueue=saved)
        self.login()
        _,note,_=self.call('/os-tutorial/api/notes/n')
        revision=note['revision']
        code,_,_=self.call('/os-tutorial/api/notes/n','PUT',{'revision':'old','document':body})
        self.assertEqual(code,409)
        body['nodes'].append({'id':'detail','type':'entry','key':'说明','show_key':True,'value':'保留人工内容'})
        code,result,_=self.call('/os-tutorial/api/notes/n','PUT',{'revision':revision,'document':body})
        self.assertEqual(code,200,result)
        self.assertIn('保留人工内容',json.dumps(json_store.resolve_note(self.root,'n'),ensure_ascii=False))
        self.assertEqual(self.call('/os-tutorial/api/auth/me')[1]['sync']['state'],'pending')
        self.assertEqual(self.call('/os-tutorial/api/notes/n','PUT',{'revision':result['revision'],'document':body})[0],200)

    def test_reading_does_not_start_background_projection_threads(self):
        self.login()
        with patch('reader_store.schedule_rebuild',side_effect=AssertionError('public read spawned worker')):
            self.assertEqual(self.call('/os-tutorial/api/options')[0],200)

    def test_early_rejection_consumes_small_body_before_closing_socket(self):
        # Header/body packets may arrive separately. Closing with unread payload
        # can reset the connection on Windows before the client reads its404.
        with socket.create_connection(('127.0.0.1',self.http.server_port),timeout=3) as connection:
            connection.sendall(b'POST /os-tutorial/api/sources HTTP/1.0\r\nHost: klywa.xyz\r\nContent-Length: 2\r\n\r\n')
            connection.settimeout(.1)
            with self.assertRaises(TimeoutError):connection.recv(1)
            connection.sendall(b'{}');connection.settimeout(3)
            response=http.client.HTTPResponse(connection);response.begin()
            self.assertEqual(response.status,404);response.read();response.close()

    def test_clean_release_can_start_while_publisher_holds_activation_lock(self):
        from website_sync import sync_lock
        with sync_lock(self.root/'state'):
            http=server.create_server(self.root,0,public=True,state_dir=self.root/'state')
            http.server_close()


class DatasetTests(unittest.TestCase):
    def test_export_preserves_archived_card_images_absent_from_current_cards(self):
        import hashlib, website_data, json_store
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            json_store.write_file(root/'knowledge/index.meta.json', {'notes':[]})
            site = root/'website-data'
            body = b'archived image'
            digest = hashlib.sha256(body).hexdigest()
            relative = f'images/{digest}.img'
            (site/'images').mkdir(parents=True)
            (site/relative).write_bytes(body)
            json_store.write_file(site/'manifest.json', {'files':{relative:digest}})
            json_store.write_file(site/'seasons/S1/shared-images.json',
                                  {'assets':{digest:{'path':relative}},'entities':{}})
            website_data.export(root)
            self.assertEqual((site/relative).read_bytes(), body)
            self.assertEqual(website_data.verify_package(root)['files'][relative], digest)

    def test_durable_journal_is_recovered_before_validation_and_public_start(self):
        import website_data,json_store
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);(root/'knowledge').mkdir()
            (root/'knowledge/index.meta.json').write_text('{"notes":[]}',encoding='utf-8')
            website_data.export(root)
            record={'body':{'schema_version':6,'nodes':[{'id':'h','type':'heading','level':1,'title':'已保存内容'}]},
                'metadata':{'id':'durable','type':'other','title':'已保存内容','path':'knowledge/other/已保存内容.json','aliases':[]}}
            journal=json_store.save(root,[record],prepare_only=True)
            json_store.write_file(root/json_store.JOURNAL,journal)
            self.assertFalse((root/record['metadata']['path']).exists())
            with self.assertRaises(ValueError):website_data.validate(root)
            http=server.create_server(root,0,public=True,state_dir=root/'state')
            http.server_close()
            self.assertTrue((root/record['metadata']['path']).exists())
            self.assertFalse((root/json_store.JOURNAL).exists())
            website_data.validate(root)

    def test_export_sanitizes_and_validates_hashes_without_runtime_secrets(self):
        import website_data
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder)
            (root/'knowledge').mkdir()
            (root/'knowledge/index.meta.json').write_text('{"notes":[]}',encoding='utf-8')
            (root/'entities').mkdir()
            (root/'entities/heroes.json').write_text(json.dumps([{'id':'hero:1','name':'英雄','category':'heroes',
                'properties':{'type':1},'local_path':'C:/secret','cookies':'SECRET'}]),encoding='utf-8')
            website_data.export(root)
            text=(root/'website-data/entities/heroes.json').read_text('utf-8')
            self.assertNotIn('SECRET',text)
            self.assertNotIn('C:/secret',text)
            website_data.validate(root)
            (root/'website-data/entities/heroes.json').write_text('[]',encoding='utf-8')
            with self.assertRaises(ValueError):website_data.validate(root)

    def test_export_never_overwrites_existing_published_matches(self):
        import website_data
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);(root/'knowledge').mkdir()
            (root/'knowledge/index.meta.json').write_text('{"notes":[]}',encoding='utf-8')
            (root/'website-data').mkdir()
            path=root/'website-data/usage-matches.json'
            path.write_text('{"schema_version":1,"assignments":{}}',encoding='utf-8')
            before=path.read_bytes();website_data.export(root)
            self.assertEqual(path.read_bytes(),before)


if __name__=='__main__':unittest.main()
