"""Authenticated read-only card APIs and version-pinned images."""
import http.client
import json
import unittest
from unittest.mock import patch
import test_website as fixtures
import json_store as store
import card_publication


class CardHttpTests(unittest.TestCase):
    setUp=fixtures.PublicHttpTests.setUp
    call=fixtures.PublicHttpTests.call
    login=fixtures.PublicHttpTests.login

    def test_snapshot_switch_during_detail_read_always_requests_refresh(self):
        self.login()
        for missing_file in (False,True):
            with self.subTest(missing_file=missing_file):
                version=self.package('旧卡'+str(missing_file));original=store.read;switched=False
                def read(path,default=None):
                    nonlocal switched
                    if not switched and path.name=='cards.json' and path.parent.name==version:
                        switched=True;self.package('新卡'+str(missing_file))
                        if missing_file:raise FileNotFoundError('snapshot removed during read')
                        return []
                    return original(path,default)
                with patch('website_server.store.read',side_effect=read):
                    code,data,_=self.call('/os-tutorial/api/cards/heroes:1?version='+version)
                self.assertEqual(code,409,data)
                self.assertEqual(data['reason'],'cards_version_changed')

    def package(self,name,image=None):
        def export(root,target):
            target.mkdir(parents=True,exist_ok=True)
            store.write_file(target/'cards.json',[{'id':'heroes:1','name':name,'sources':[]}])
            (target/'image.img').write_bytes(name.encode() if image is None else image)
            store.write_file(target/'images.json',{'entities':{'heroes:1':{'thumb':'asset'}},'assets':{'asset':{'path':'image.img'}}})
        with patch('website_data.export_cards',side_effect=export):
            return card_publication.publish(self.root,self.root/'state')

    def test_roles_guest_conditionals_and_version_pinning(self):
        first=self.package('旧英雄')
        for path in ('cards','cards/status','cards/heroes:1','cards/heroes:1/images/thumb'):
            self.assertEqual(self.call('/os-tutorial/api/'+path)[0],401)
        self.config.write_text(json.dumps({'schema_version':2,'sessionSecret':'s'*48,'accounts':[
            {'username':role,'password':'test','role':role} for role in ('admin','annotator','viewer')]}))
        for role in ('admin','annotator','viewer'):
            code,_,headers=self.call('/os-tutorial/api/auth/login','POST',{'username':role,'password':'test'})
            self.assertEqual(code,200)
            self.cookie=headers['Set-Cookie'].split(';')[0]
            code,rows,headers=self.call('/os-tutorial/api/cards')
            self.assertEqual(code,200)
            self.assertEqual(headers['X-Cards-Version'],first)
            self.assertIn(first,rows[0]['thumb_url'])
            self.assertEqual(self.call('/os-tutorial/api/cards/status')[1]['version'],first)
            self.assertEqual(self.call('/os-tutorial/api/official-sync/run','POST',{})[0],404)
        second=self.package('新英雄')
        self.assertNotEqual(first,second)
        code,data,_=self.call('/os-tutorial/api/cards/heroes:1?version='+first)
        self.assertEqual(code,409);self.assertEqual(data['reason'],'cards_version_changed')
        self.assertEqual(self.call('/os-tutorial/api/cards/heroes:1')[1]['name'],'新英雄')
        conn=http.client.HTTPConnection('127.0.0.1',self.http.server_port)
        conn.request('GET','/os-tutorial/api/cards/heroes:1/images/thumb?version='+first,headers={'Host':'klywa.xyz','Cookie':self.cookie})
        response=conn.getresponse();self.assertEqual(response.status,409);response.read();conn.close()
        conn=http.client.HTTPConnection('127.0.0.1',self.http.server_port)
        conn.request('GET','/os-tutorial/api/cards',headers={'Host':'klywa.xyz','If-None-Match':headers['ETag']})
        response=conn.getresponse();self.assertEqual(response.status,401);response.read();conn.close()

    def test_s2_uses_its_own_catalog_and_excludes_s1_cards(self):
        self.package('只在 S1 的英雄')
        self.login()
        base='/os-tutorial/api/cards'
        self.assertEqual(self.call(base+'?season=S2')[1],[])
        s2=[{'id':'card:5071','name':'李信','category':'heroes','tier':5}]
        store.write_file(self.root/'website-data/seasons/S2/cards.json',s2)
        self.assertEqual(self.call(base+'?season=S2')[1],s2)
        status=self.call(base+'/status?season=S2')[1]
        self.assertEqual(status,{'state':'ready','version':store.digest(s2)})
        code,card,_=self.call(base+'/card:5071?season=S2&version='+status['version'])
        self.assertEqual((code,card['name'],card['tier']),(200,'李信',5))

    def test_season_snapshot_preserves_renamed_hero_forms_and_ignores_daily_version(self):
        self.package('每日同步版本')
        self.login()
        base = '/os-tutorial/api/cards'
        s1 = [{'id':'card:5111','name':'猪八戒','category':'heroes','awakened':False,'sources':[]},
              {'id':'card:5113','name':'猪八戒','category':'heroes','awakened':True,'sources':[]}]
        s2 = [{'id':'card:1015113','name':'无忧猛士·猪八戒','category':'heroes','awakened':True,'sources':[]},
              {'id':'card:5081','name':'伽罗','category':'heroes','awakened':False,'sources':[]}]
        store.write_file(self.root/'website-data/seasons/S1/cards.json', s1)
        store.write_file(self.root/'website-data/seasons/S2/cards.json', s2)
        self.assertEqual(self.call(base+'?season=S1&snapshot=1')[1], s1)
        self.assertEqual(self.call(base+'/card:1015113/versions?season=S2&snapshot=1')[1],
                         [{'season':'S1','card':s1[1]}])
        self.assertEqual(self.call(base+'/card:5113/versions?season=S1&snapshot=1')[1],
                         [{'season':'S2','card':s2[0]}])
        self.assertEqual(self.call(base+'/card:5081/versions?season=S2&snapshot=1')[1], [])

    def test_public_snapshot_keeps_only_official_card_source_links(self):
        self.login()
        root = self.root/'website-data/seasons'
        official = 'https://game.gtimg.cn/images/cards.js'
        card = {'id':'card:5113','name':'猪八戒','category':'heroes','awakened':True}
        store.write_file(root/'S1/cards.json', [card])
        store.write_file(root/'S2/cards.json', [{**card,'id':'card:1015113',
            'sources':[official,'file:///C:/private.txt','https://example.com/private']}])
        base = '/os-tutorial/api/cards'
        self.assertEqual(self.call(base+'/card:1015113?season=S2&snapshot=1')[1].get('sources'), [official])
        self.assertEqual(self.call(base+'/card:5113/versions?season=S1&snapshot=1')[1][0]['card'].get('sources'), [official])
        self.assertEqual(self.call(base+'/card:5113?season=S1&snapshot=1')[1].get('sources'), [])

    def test_s2_image_routes_use_exact_shared_and_dedicated_assets(self):
        shared = b'\x89PNG\r\n\x1a\nshared'
        self.package('共用英雄', shared)
        self.login()
        folder = self.root/'website-data/seasons/S2'
        specific = b'\x89PNG\r\n\x1a\nspecific'
        store.write_file(folder/'cards.json', [
            {'id':'heroes:1','name':'共用英雄','category':'heroes'},
            {'id':'s2:specific','name':'专属英雄','category':'heroes'},
            {'id':'s2:unsafe','name':'非法路径','category':'heroes'},
        ])
        (folder/'specific.png').write_bytes(specific)
        store.write_file(folder/'images.json', {'entities':{
            's2:specific':{'thumb':'specific'}, 's2:unsafe':{'thumb':'unsafe'},
            's2:unknown':{'thumb':'specific'},
        }, 'assets':{'specific':{'path':'specific.png'},'unsafe':{'path':'../outside.png'}}})
        (folder.parent/'outside.png').write_bytes(specific)

        base = '/os-tutorial/api/cards'
        code, cards, _ = self.call(base+'?season=S2')
        self.assertEqual(code, 200)
        cards = {card['id']: card for card in cards}
        for identity, body in (('heroes:1', shared), ('s2:specific', specific)):
            url = '/os-tutorial' + cards[identity]['thumb_url']
            self.assertIn('season=S2', url)
            conn = http.client.HTTPConnection('127.0.0.1', self.http.server_port, timeout=5)
            try:
                conn.request('GET', url, headers={'Host':'klywa.xyz','Cookie':self.cookie})
                response = conn.getresponse()
                self.assertEqual((response.status, response.getheader('Content-Type'), response.read()), (200, 'image/png', body))
            finally:
                conn.close()
        for identity in ('s2:unknown', 's2:unsafe'):
            self.assertEqual(self.call(f'{base}/{identity}/images/thumb?season=S2')[0], 404)


if __name__=='__main__':unittest.main()
