"""Read-only validation and public projection regression checks."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from test_website_sync import git

import website_data
import json_store as store
import website_server
import reader_store


class ValidationPerformanceTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name)
        (self.root/'knowledge').mkdir()
        (self.root/'knowledge/index.meta.json').write_text('{"notes":[]}',encoding='utf-8')
        record={'body':{'schema_version':6,'nodes':[{'id':'h','type':'heading','level':1,'title':'样例'},
                    {'id':'e','type':'entry','key':'名称','show_key':True,'value':'正文'}]},
                'metadata':{'id':'sample','type':'other','title':'样例','path':'knowledge/other/样例.json',
                            'aliases':[],'history':[{'private':'private history'}]}}
        store.save(self.root,[record],partial=True)
        website_data.export(self.root)

    def test_validation_never_clones_all_history_or_private_projection(self):
        records=store.records;project=store.project
        def readonly_records(root,clone=True):
            self.assertFalse(clone,'validation deep-copies every historical record')
            return records(root,clone=clone)
        def public_projection(record,public=False):
            self.assertTrue(public,'validation copies private history into its projection')
            return project(record,public=public)
        before=store.records(self.root)
        with patch.object(store,'records',side_effect=readonly_records),patch.object(store,'project',side_effect=public_projection):
            self.assertEqual(website_data.validate(self.root)['notes'],1)
        self.assertEqual(store.records(self.root),before)

    def test_combined_sync_check_recovers_prepares_and_validates(self):
        self.assertEqual(website_data.sync_check(self.root),{'valid':True,'notes':1})
        self.assertTrue((self.root/'entities/heroes.json').exists())

    def commit_baseline(self):
        git(self.root,'init','-b','master')
        git(self.root,'config','user.name','Test');git(self.root,'config','user.email','test@example.invalid')
        git(self.root,'add','knowledge')
        if (self.root/'templates').exists():git(self.root,'add','templates')
        git(self.root,'commit','-m','before save')
        return git(self.root,'rev-parse','HEAD')

    def test_publication_checks_changes_and_removed_note_dependencies(self):
        record = store.load_record(self.root,'sample')
        record['metadata'].update(id='lineup',type='lineup',player_id='pending:player',path='knowledge/lineups/sample.json')
        record['body']['semantics'] = {'players':['pending:player'],'required_factions':[],'core_heroes':['retired-hero'],
            'compositions':{'early':[],'middle':[],'late':[]},'ban_conditions':[],
            'matchups':[{'target':'sample','text':'正文'}]}
        store.save(self.root,[record],partial=True)
        baseline = self.commit_baseline()
        record['body']['nodes'][-1]['value'] = '人工改写'
        store.save(self.root,[record],partial=True)
        with self.assertRaisesRegex(ValueError,'retired-hero'):
            website_data.sync_check(self.root)
        self.assertEqual(website_data.sync_check(self.root,baselines=[baseline])['notes'],2)
        record['body']['semantics']['core_heroes'].append('new-bad-hero')
        store.save(self.root,[record],partial=True)
        with self.assertRaisesRegex(ValueError,'new-bad-hero'):
            website_data.sync_check(self.root,baselines=[baseline])
        record['body']['semantics']['core_heroes'].pop()
        store.save(self.root,[record])
        with self.assertRaisesRegex(ValueError,'sample'):
            website_data.sync_check(self.root,baselines=[baseline])
        (self.root/'website-data/cards.json').write_text('corrupt',encoding='utf-8')
        with self.assertRaisesRegex(ValueError,'cards.json'):
            website_data.sync_check(self.root,baselines=[baseline])

    def test_publication_rejects_identity_collision_created_by_combining_branches(self):
        second = store.load_record(self.root,'sample')
        second['metadata'].update(id='second',title='乙',path='knowledge/other/乙.json',seasons=['S2'])
        second['body']['nodes'][0]['title'] = '乙'
        store.save(self.root,[second],partial=True)
        base = self.commit_baseline()
        first = store.load_record(self.root,'sample')
        store.edit(self.root,'sample',{'revision':first['metadata']['revision'],'seasons':['S1','S2']})
        self.assertTrue(website_data.sync_check(self.root,baselines=[base])['valid'])
        git(self.root,'commit','-am','extend season')
        left = git(self.root,'rev-parse','HEAD')
        extended = store.load_record(self.root,'sample')
        git(self.root,'checkout','-b','other',base)
        second = store.load_record(self.root,'second')
        store.edit(self.root,'second',{'revision':second['metadata']['revision'],'title':'样例'})
        self.assertTrue(website_data.sync_check(self.root,baselines=[base])['valid'])
        git(self.root,'add','knowledge')
        git(self.root,'commit','-m','rename second')
        right = git(self.root,'rev-parse','HEAD')
        store.save(self.root,[extended],partial=True)
        for parent in (left,right):
            with self.subTest(parent=parent), self.assertRaisesRegex(ValueError,'同名'):
                website_data.sync_check(self.root,baselines=[parent])

    def test_publication_preserves_legacy_duplicates_but_rejects_new_player_collision(self):
        first = store.load_record(self.root,'sample')
        first['metadata'].update(type='player',player_id='p',path='knowledge/players/first.json')
        store.save(self.root,[first],partial=True)
        second = store.load_record(self.root,'sample')
        second['metadata'].update(id='second',path='knowledge/players/second.json')
        store.save(self.root,[second],partial=True)
        baseline = self.commit_baseline()
        first['body']['nodes'][-1]['value'] = '改写正文'
        first['metadata']['seasons'] = ['S1','S2']
        store.save(self.root,[first],partial=True)
        self.assertTrue(website_data.sync_check(self.root,baselines=[baseline])['valid'])
        second['metadata'].update(title='另一篇',seasons=['S1','S2'])
        second['body']['nodes'][0]['title'] = '另一篇'
        store.save(self.root,[second],partial=True)
        with self.assertRaisesRegex(ValueError,'同一棋手'):
            website_data.sync_check(self.root,baselines=[baseline])

    def test_fast_validation_still_rejects_package_corruption(self):
        (self.root/'website-data/cards.json').write_text('corrupt',encoding='utf-8')
        with self.assertRaises(ValueError):website_data.validate(self.root)

    def test_merged_note_retirement_rechecks_existing_template_scope(self):
        lineup = store.load_record(self.root,'sample')
        lineup['metadata'].update(id='lineup',type='lineup',player_id='p',path='knowledge/lineups/l.json')
        lineup['body']['semantics'] = {'players':['p'],'required_factions':[],'core_heroes':[],
            'compositions':{'early':[],'middle':[],'late':[]},'ban_conditions':[],'matchups':[]}
        store.save(self.root,[lineup],partial=True)
        group = {'id':'g','name':'组','event_id':'auction_start','scope':{'player_id':'p','lineup_note_id':'lineup'},
                 'conditions':[],'utterances':[{'id':'u','text':'刷新'}]}
        store.write_file(self.root/'templates/groups/g.json',group)
        baseline = self.commit_baseline()
        store.save(self.root,[store.load_record(self.root,'sample')])
        with self.assertRaisesRegex(ValueError,'适用阵容笔记不存在'):
            website_data.sync_check(self.root,baselines=[baseline])

    def test_fast_validation_still_rejects_invalid_canonical_reference(self):
        path=self.root/'knowledge/other/样例.json'
        body=store.read(path);body['semantics']={'broken':{'$text':'missing'}}
        store.write_file(path,body)
        meta=store.read(path.with_suffix('.meta.json'));meta['body_sha256']=store.digest(body)
        store.write_file(path.with_suffix('.meta.json'),meta)
        with self.assertRaises(ValueError):website_data.validate(self.root)

    def test_warm_public_catalog_never_loads_whole_canonical_records(self):
        with patch.object(store,'load_record',side_effect=AssertionError('warm catalog loads history')):
            catalog,projections=website_server.public_catalog(self.root)
        self.assertEqual(catalog['notes'][0]['title'],'样例')
        self.assertNotIn('private history',json.dumps([catalog,projections]))

    def test_public_projection_miss_rebuilds_only_once(self):
        (self.root/reader_store.FOLDER/'notes/sample.json').unlink()
        with patch.object(store,'load_record',wraps=store.load_record) as load:
            website_server.public_catalog(self.root)
            website_server.public_catalog(self.root)
        self.assertEqual(load.call_count,1)


if __name__=='__main__':unittest.main()
